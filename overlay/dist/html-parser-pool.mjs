import {Worker} from 'node:worker_threads';
import os from 'node:os';
// A fixed two-worker parser pool. HTML is not retained once a task completes.
export class HtmlParserPool{
 constructor({size=2,maxQueue=8,idleMs=8000,maxQueuedBytes=8388608,workerUrl=new URL('./html-parser-worker.mjs',import.meta.url)}={}){this.size=size;this.maxQueue=maxQueue;this.idleMs=idleMs;this.maxQueuedBytes=maxQueuedBytes;this.queuedBytes=0;this.retiring=new Set();this.retired=0;this.peakQueuedBytes=0;this.lastWorkerMemory=null;this.workerUrl=workerUrl;this.slots=new Set();this.queue=[];this.id=0;this.completed=0;this.failed=0;this.rejected=0;this.peak=0;this.closed=false;this.durations=[];}
 status(){return {workers:this.slots.size,retiring:this.retiring.size,retired:this.retired,idleMs:this.idleMs,queuedBytes:this.queuedBytes,maxQueuedBytes:this.maxQueuedBytes,peakQueuedBytes:this.peakQueuedBytes,lastWorkerMemory:this.lastWorkerMemory,busy:[...this.slots].filter(s=>s.job).length,queued:this.queue.length,peakBusy:this.peak,completed:this.completed,failed:this.failed,rejected:this.rejected,maxWorkers:this.size,maxQueue:this.maxQueue,recentMedianMs:this.durations.length?[...this.durations].sort((a,b)=>a-b)[Math.floor((this.durations.length-1)/2)]:null};}
 parse(html,url,timeout=5000,options={}){
  const bytes=typeof html==="string"?Buffer.byteLength(html,"utf16le"):0;
  if(this.closed||typeof html!=='string'||html.length>4*1024*1024||!Number.isFinite(timeout)||timeout<=0||this.queue.length>=this.maxQueue||bytes>this.maxQueuedBytes-this.queuedBytes){this.rejected++;return Promise.reject(Error('HTML_PARSE_ADMISSION'));}
  return new Promise((resolve,reject)=>{const j={id:++this.id,html,url,options,bytes,resolve,reject,start:performance.now(),slot:null};j.timer=setTimeout(()=>{if(j.slot)this.drop(j.slot,Error('HTML_PARSE_TIMEOUT'));else{const i=this.queue.indexOf(j);if(i>=0){this.queue.splice(i,1);this.queuedBytes-=j.bytes;j.html=null;this.failed++;reject(Error('HTML_PARSE_TIMEOUT'));}}},Math.min(timeout,10000));this.queue.push(j);this.queuedBytes+=bytes;this.peakQueuedBytes=Math.max(this.peakQueuedBytes,this.queuedBytes);this.drain();});
 }
 spawn(){
  const worker=new Worker(this.workerUrl,{execArgv:[],resourceLimits:{maxOldGenerationSizeMb:192,maxYoungGenerationSizeMb:32,stackSizeMb:4}});
  const s={worker,job:null,idle:null};this.slots.add(s);
  worker.on('message',r=>{if(!this.slots.has(s)||!s.job)return;if(r.id!==s.job.id){this.drop(s,Error('HTML_PARSE_PROTOCOL'));return;}if(r.memory)this.lastWorkerMemory=r.memory;this.finish(s,r.ok?null:Error('HTML_PARSE_FAILED'),r.value);});
  worker.on('error',()=>this.drop(s,Error('HTML_PARSE_WORKER_FAILED')));
  worker.on('exit',()=>this.drop(s,Error('HTML_PARSE_WORKER_EXIT')));
  worker.unref();return s;
 }
 finish(s,e,value){const j=s.job;if(!j)return;s.job=null;clearTimeout(j.timer);j.slot=null;j.html=null;
  if(e){this.failed++;j.reject(e);}else{this.completed++;this.durations.push(Math.round(performance.now()-j.start));if(this.durations.length>128)this.durations.shift();j.resolve(value);}
  s.worker.unref();s.idle=setTimeout(()=>this.drop(s),Math.min(this.idleMs,os.freemem()<2500*1048576?1500:this.idleMs));s.idle.unref();this.drain();
 }
 drop(s,e){if(!this.slots.delete(s))return;clearTimeout(s.idle);if(s.job){const j=s.job;s.job=null;clearTimeout(j.timer);j.html=null;j.slot=null;this.failed++;j.reject(e??Error('HTML_PARSE_WORKER_CLOSED'));}this.retiring.add(s);s.worker.terminate().catch(()=>{}).finally(()=>{this.retiring.delete(s);this.retired++;this.drain()});this.drain();}
 drain(){
  if(this.closed)return;
  while(this.queue.length){let s=[...this.slots].find(x=>!x.job);if(!s){if(this.slots.size+this.retiring.size>=this.size)return;try{s=this.spawn();}catch{const j=this.queue.shift();this.queuedBytes-=j.bytes;j.html=null;clearTimeout(j.timer);this.failed++;j.reject(Error('HTML_PARSE_WORKER_FAILED'));continue;}}
   clearTimeout(s.idle);const j=this.queue.shift();this.queuedBytes-=j.bytes;s.job=j;j.slot=s;s.worker.ref();this.peak=Math.max(this.peak,[...this.slots].filter(x=>x.job).length);
   try{s.worker.postMessage({id:j.id,html:j.html,url:j.url,options:j.options});j.html=null;}catch{this.drop(s,Error('HTML_PARSE_WORKER_FAILED'));}
  }
 }
 close(){this.closed=true;for(const j of this.queue.splice(0)){this.queuedBytes-=j.bytes;j.html=null;clearTimeout(j.timer);j.reject(Error('HTML_PARSE_POOL_CLOSED'));}for(const s of [...this.slots])this.drop(s);}
}
export const htmlParsePool=new HtmlParserPool();
