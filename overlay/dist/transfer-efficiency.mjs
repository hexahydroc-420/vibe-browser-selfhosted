import {gunzip,inflate,brotliDecompress,zstdDecompress} from 'node:zlib';
import {promisify} from 'node:util';
export const BODY_LIMIT=4*1024*1024;
const decoders={gzip:promisify(gunzip),deflate:promisify(inflate),br:promisify(brotliDecompress),zstd:promisify(zstdDecompress)};
export async function decodePublicBody(b,encoding,limit=BODY_LIMIT){
 if(!Buffer.isBuffer(b)||b.length>limit)throw Error('BODY_LIMIT_EXCEEDED');
 const enc=String(encoding??'').trim().toLowerCase();
 if(!enc||enc==='identity')return b;
 if(!Object.hasOwn(decoders,enc))throw Error('UNSUPPORTED_CONTENT_ENCODING');
 const out=await decoders[enc](b,{maxOutputLength:limit});
 if(out.length>limit)throw Error('BODY_LIMIT_EXCEEDED');return out;
}
// Shared admission limit, FIFO, no unbounded waiting; never retries a request.
export class ReadGate{
 constructor(limit=4,maxQueue=32){this.limit=limit;this.maxQueue=maxQueue;this.active=0;this.peak=0;this.queue=[];this.completed=0;this.rejected=0;}
 status(){return {limit:this.limit,active:this.active,peak:this.peak,queued:this.queue.length,completed:this.completed,rejected:this.rejected};}
 setLimit(n){if(!Number.isInteger(n)||n<1||n>16)throw Error('Invalid admission limit');this.limit=n;this.drain();}
 drain(){while(this.active<this.limit&&this.queue.length){const e=this.queue.shift();clearTimeout(e.timer);if(e.deadline<=Date.now()){this.rejected++;e.reject(Error('READ_DEADLINE'));continue;}this.active++;this.peak=Math.max(this.peak,this.active);e.resolve();}}
 async run(deadline,work){
  if(!Number.isFinite(deadline)||deadline<=Date.now()){this.rejected++;throw Error('READ_DEADLINE');}
  if(this.active>=this.limit||this.queue.length){
   if(this.queue.length>=this.maxQueue){this.rejected++;throw Error('READ_QUEUE_FULL');}
   await new Promise((resolve,reject)=>{const e={resolve,reject,deadline};e.timer=setTimeout(()=>{const i=this.queue.indexOf(e);if(i>=0){this.queue.splice(i,1);this.rejected++;reject(Error('READ_DEADLINE'));}},Math.max(1,deadline-Date.now()));this.queue.push(e);this.drain();});
  }else{this.active++;this.peak=Math.max(this.peak,this.active);}
  try{if(Date.now()>=deadline)throw Error('READ_DEADLINE');return await work(Math.max(1,deadline-Date.now()));}
  finally{this.completed++;this.active--;this.drain();}
 }
}
export const publicGate=new ReadGate(4,32),browserFetchGate=new ReadGate(4,32);
const totals={responses:0,wireBytes:0,decodedBytes:0,encodings:{identity:0,gzip:0,br:0,deflate:0,zstd:0}};
export function recordTransfer(wire,decoded,encoding){totals.responses++;totals.wireBytes+=wire;totals.decodedBytes+=decoded;const k=encoding||'identity';if(Object.hasOwn(totals.encodings,k))totals.encodings[k]++;}
export function transferStatus(){return {...totals,encodings:{...totals.encodings},publicGate:publicGate.status(),browserFetchGate:browserFetchGate.status()};}
import {getHeapStatistics,getHeapSpaceStatistics} from 'node:v8';
import {PerformanceObserver,performance,constants} from 'node:perf_hooks';
// Passive aggregate metrics only. Never retain entries, stacks, URLs or object references.
const gcKinds=new Map([[constants.NODE_PERFORMANCE_GC_MAJOR,'major'],[constants.NODE_PERFORMANCE_GC_MINOR,'minor'],[constants.NODE_PERFORMANCE_GC_INCREMENTAL,'incremental'],[constants.NODE_PERFORMANCE_GC_WEAKCB,'weakcb']]);
const gcTotals=Object.fromEntries(['major','minor','incremental','weakcb','other'].map(k=>[k,{count:0,totalMs:0,maxMs:0}]));
const gcObserver=new PerformanceObserver(list=>{for(const e of list.getEntries()){const x=gcTotals[gcKinds.get(e.detail?.kind)??'other'];x.count++;x.totalMs+=e.duration;x.maxMs=Math.max(x.maxMs,e.duration)}});
gcObserver.observe({entryTypes:['gc']});
export function runtimeStatus(){
 const h=getHeapStatistics(),r=process.resourceUsage(),resources={};
 for(const t of process.getActiveResourcesInfo())resources[t]=(resources[t]??0)+1;
 return {uptimeSeconds:process.uptime(),cpuUserUs:r.userCPUTime,cpuSystemUs:r.systemCPUTime,peakRssKiB:r.maxRSS,eventLoop:performance.eventLoopUtilization(),gc:Object.fromEntries(Object.entries(gcTotals).map(([k,v])=>[k,{...v}])),heap:{total:h.total_heap_size,physical:h.total_physical_size,used:h.used_heap_size,limit:h.heap_size_limit,malloced:h.malloced_memory,peakMalloced:h.peak_malloced_memory,external:h.external_memory,contexts:h.number_of_native_contexts,detachedContexts:h.number_of_detached_contexts},spaces:getHeapSpaceStatistics().map(s=>({name:s.space_name,size:s.space_size,used:s.space_used_size,physical:s.physical_space_size})),resources};
}
