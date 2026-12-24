// Bounded resource lanes + privacy-safe rolling measurements.
const INDEPENDENT = new Set(['list_pages','web_fetch','research_batch_fetch','research_efficient_read','research_multi_search','research_media_inspect','research_status','research_connection','research_mcp_status','research_mhtml_public']);
const GLOBAL = new Set(['set_remote','new_page','switch_to_page','take_screenshot','frame_disconnect','resize_page','close_page']);
const LIMITS = {fetch:4,batchFetch:2,snapshot:2,global:1,metadata:4,tab:4};
export function failureKind(name,error){
 const t=String(error?.message??error?.content?.find?.(x=>x.type==='text')?.text??'').slice(0,500);
 if(/capture session (?:detached|removed|no longer current)/i.test(t))return 'capture_session_lost';
 if(/surface cleanup unconfirmed/i.test(t))return 'cleanup_unconfirmed';
 if(/Only ready, background, AI-created|background guard|not owned|not an AI-created|capture document identity unavailable/i.test(t))return 'ownership_or_readiness';
 if(/tab operation already running|capture already pending|busy/i.test(t))return 'busy';
 if(/document (?:or visibility )?changed|tab changed|frame changed|navigation|tab navigated/i.test(t))return 'document_changed';
 if(/timed out|timeout|deadline/i.test(t))return 'timeout';
 if(/GPU_RESOURCE_PRESSURE|resource pressure|insufficient RAM/i.test(t))return 'resource_pressure';
 if(/invalid|unsupported|explicit tabId|required|conflicting|limit/i.test(t))return 'validation';
 return 'other';
}
function summary(a){if(!a.length)return {count:0};const s=[...a].sort((x,y)=>x-y);const q=p=>Math.round(s[Math.ceil(p*s.length)-1]);return {count:s.length,p50Ms:q(.5),p95Ms:q(.95),maxMs:q(1)};}
export class TabScheduler {
 constructor({maxQueue=64,maxWait=20000,maxActive=8,limits=LIMITS}={}){this.maxQueue=maxQueue;this.maxWait=maxWait;this.maxActive=maxActive;this.limits={...LIMITS,...limits};this.completed=0;this.failed=0;this.timedOut=0;this.rejected=0;this.active=new Map();this.queue=[];this.seq=0;this.paused=false;this.metrics=new Map();}
 keys(name,args={}){
  if(name==='research_batch_fetch'&&args.mode==='rendered')return ['*'];
  if(INDEPENDENT.has(name))return [];
  if(GLOBAL.has(name))return ['*'];
  const raw=Array.isArray(args.tabIds)?args.tabIds:[args.tabId??args.pageId??args.tab_id??args.page_id];
  if(raw.length===0||raw.some(x=>!Number.isSafeInteger(x)||x<0))return ['*'];
  return [...new Set(raw.map(String))].sort();
 }
 lane(name,keys){if(keys.includes('*'))return 'global';if(name==='web_fetch')return 'fetch';if(name==='research_batch_fetch'||name==='research_efficient_read'||name==='research_multi_search'||name==='research_media_inspect')return 'batchFetch';if(INDEPENDENT.has(name))return 'metadata';if(keys.includes('*'))return 'global';if(['take_snapshot','research_batch_snapshot','frame_snapshot','frame_search'].includes(name))return 'snapshot';return 'tab';}
 conflict(a,b){return a.length>0&&b.length>0&&(a.includes('*')||b.includes('*')||a.some(x=>b.includes(x)));}
 record(name,wait,run,failed,kind,preflight){const k=this.metrics.has(name)||this.metrics.size<80?name:'other';const m=this.metrics.get(k)??{count:0,failed:0,queue:[],duration:[],failureKinds:{},guardFailed:0,actionFailed:0};m.count++;m.failed+=Number(failed);if(failed){const k=kind??'other';m.failureKinds[k]=(m.failureKinds[k]??0)+1;if(preflight)m.guardFailed++;else if(name==='virtual_input')m.actionFailed++;}m.queue.push(wait);m.duration.push(run);if(m.queue.length>128){m.queue.shift();m.duration.shift();}this.metrics.set(k,m);}
 pause(){this.paused=true;for(const e of this.queue.splice(0)){clearTimeout(e.timer);e.cleanup?.();this.rejected++;e.reject(Error("Browser maintenance cancelled queued operation; action not started"));}}
 resume(){this.paused=false;this.drain();}
 run(name,args,work,{signal,deadlineAt=Infinity}={}){
  if(signal?.aborted||Date.now()>=deadlineAt)return Promise.reject(Error('Browser operation cancelled or deadline reached; action not started'));
  if(this.paused)return Promise.reject(Error("Browser maintenance in progress; request not started"));
  const keys=this.keys(name,args),lane=this.lane(name,keys);
  if(this.queue.length>=this.maxQueue){this.rejected++;return Promise.reject(Error('Browser operation queue full'));}
  return new Promise((resolve,reject)=>{const entry={id:++this.seq,name,keys,lane,preflight:name==="virtual_input"&&Array.isArray(args.steps)&&args.steps.length>0&&args.steps.every(x=>x?.action==="wait"),work,resolve,reject,enqueued:performance.now()};const cancel=(reason,timeout=false)=>{const i=this.queue.indexOf(entry);if(i<0)return;this.queue.splice(i,1);clearTimeout(entry.timer);entry.cleanup?.();if(timeout)this.timedOut++;else this.rejected++;reject(Error(reason));this.drain()};const abort=()=>cancel('Browser operation cancelled; action not started');entry.signal=signal;entry.deadlineAt=deadlineAt;entry.cleanup=()=>signal?.removeEventListener('abort',abort);entry.timer=setTimeout(()=>cancel('Browser operation queue timeout; action not started',true),Math.max(1,Math.min(this.maxWait,deadlineAt-Date.now())));this.queue.push(entry);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();else this.drain();});
 }
 drain(){if(this.paused)return;for(let i=0;i<this.queue.length&&this.active.size<this.maxActive;){const e=this.queue[i];if(e.signal?.aborted||Date.now()>=e.deadlineAt){this.queue.splice(i,1);clearTimeout(e.timer);e.cleanup?.();this.rejected++;e.reject(Error('Browser operation cancelled or deadline reached; action not started'));continue}const a=[...this.active.values()];if(a.filter(x=>x.lane===e.lane).length>=this.limits[e.lane]||a.some(x=>this.conflict(x.keys,e.keys))||this.queue.slice(0,i).some(x=>this.conflict(x.keys,e.keys))){i++;continue;}this.queue.splice(i,1);clearTimeout(e.timer);e.cleanup?.();this.active.set(e.id,e);const start=performance.now();let failed=false,kind;Promise.resolve().then(e.work).then(r=>{failed=!!r?.isError;if(failed)kind=failureKind(e.name,r);e.resolve(r);},err=>{failed=true;kind=failureKind(e.name,err);e.reject(err);}).finally(()=>{this.record(e.name,start-e.enqueued,performance.now()-start,failed,kind,e.preflight);this.active.delete(e.id);this.completed++;this.failed+=Number(failed);this.drain();});}}
 status(){return {paused:this.paused,active:this.active.size,queued:this.queue.length,maxQueue:this.maxQueue,maxWaitMs:this.maxWait,maxActive:this.maxActive,limits:this.limits,completed:this.completed,failed:this.failed,timedOut:this.timedOut,rejected:this.rejected,methods:Object.fromEntries([...this.metrics].map(([k,m])=>[k,{count:m.count,failed:m.failed,failureKinds:{...m.failureKinds},guardFailed:m.guardFailed,actionFailed:m.actionFailed,queue:summary(m.queue),duration:summary(m.duration)}]))};}
}
export const tabScheduler=new TabScheduler();
