import {spawn} from 'node:child_process';
import os from 'node:os';
import {gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {cloudAllowed} from './cloud-policy.mjs';
const unzip=promisify(gunzip),remoteCommand='cd ~/.local/share/vibe-research-r12 && exec node --max-old-space-size=192 cloud-worker.mjs';
const MAX_LINE=720000,MAX_BODY=4194304,IDLE=20000;
const count={created:0,reused:0,completed:0,failed:0,disposed:0,fallbacks:0,wireBytes:0,originWireBytes:0,remoteCpuMs:0,remoteMs:0,connectMs:0};
let session=null,busy=false,seq=0,idle=null,cooldown=0,observations=new Map();
// Seed from measured 3-source batches. Expire observations, and do not
// interpret an error-only response as a fast successful retrieval.
export function createCloudCosts(clock=Date.now,ttlMs=120000){
 const seed={cold:{ms:7747,wire:201236},warm:{ms:2537,wire:201248}},live=new Map();
 const current=(warm,count=3)=>{
  const route=warm?'warm':'cold',key=route+':'+count,old=live.get(key);
  if(old&&clock()-old.at<=ttlMs)return {...old,ageMs:Math.max(0,clock()-old.at)};
  if(old)live.delete(key);
  return {...seed[route],n:0,ageMs:null};
 };
 return {current,observe(metrics,count,allOk){
  if(allOk!==true||!Number.isInteger(count)||count<1||count>4||!Number.isFinite(metrics.ms)||metrics.ms<=0||!Number.isFinite(metrics.wireBytes)||metrics.wireBytes<=0)return false;
  const old=current(!metrics.cold,count),key=(metrics.cold?'cold':'warm')+':'+count;
  live.set(key,{ms:Math.round(old.ms*.75+metrics.ms*.25),wire:Math.round(old.wire*.75+metrics.wireBytes*.25),n:old.n+1,at:clock()});
  return true;
 },status(){return {cold:current(false),warm:current(true),byBatch:Object.fromEntries([false,true].flatMap(w=>[1,2,3,4].map(n=>[(w?'warm':'cold')+':'+n,current(w,n)])))} }};
}
const costs=createCloudCosts();
const hash=s=>createHash('sha256').update(s).digest('hex');
const isInfra=e=>/^(?:CLOUD_(?:BUSY|OFFLINE|TIMEOUT|PROTOCOL|RESOURCE_PRESSURE|OUTPUT_BUDGET|DEADLINE|INTERNAL)|NETWORK_ERROR|DNS_TIMEOUT|FETCH_TIMEOUT|READ_DEADLINE|READ_QUEUE_FULL)$/.test(String(e));
export function cloudStatus(){return {...count,connected:!!session?.ready,busy,idleMs:IDLE,cooldownMs:Math.max(0,cooldown-Date.now()),observations:[...observations.values()].map(({host,...v})=>({host,...v})),costEstimates:costs.status(),policy:'anonymous allowlisted documentation; no query, auth, browser content or anchors'}}
export function retireCloudSession(s,stop=true){
 if(!s||s.dead)return false;
 s.dead=true;s.ready=false;s.line='';
 const reject=s.reject;s.resolve=null;s.reject=null;
 reject?.(Error('CLOUD_OFFLINE'));
 if(stop){try{s.proc.stdin.end('{"action":"stop"}\n')}catch{};try{s.proc.kill()}catch{}}
 return true;
}
function close(s=session,stop=true){
 if(!s)return;
 if(session===s){session=null;clearTimeout(idle);idle=null;}
 if(retireCloudSession(s,stop))count.disposed++;
}
export function closeCloud(){close()}
process.once('exit',()=>{if(session)try{session.proc.kill()}catch{}});
function start(){
 const sshHost=process.env.VIBE_CLOUD_SSH_HOST||'';if(!sshHost)throw Error('CLOUD_OFFLINE');const proc=spawn('ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=5','-o','ServerAliveInterval=5','-o','ServerAliveCountMax=2','-o','ClearAllForwardings=yes','-o','ForwardAgent=no',sshHost,remoteCommand],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 const s={proc,ready:false,dead:false,line:'',resolve:null,reject:null,t0:performance.now()};session=s;count.created++;
 proc.stderr.resume();proc.stdin.on('error',()=>{});
 proc.stdout.setEncoding('utf8');proc.stdout.on('data',chunk=>{
  if(s.dead)return;s.line+=chunk;
  if(s.line.length>MAX_LINE){close(s);return}
  let i;while((i=s.line.indexOf('\n'))>=0){
   const raw=s.line.slice(0,i);s.line=s.line.slice(i+1);if(raw.length>MAX_LINE){close(s);return}
   let q;try{q=JSON.parse(raw)}catch{close(s);return}
   if(!s.resolve){close(s);return}
   const r=s.resolve;s.resolve=null;s.reject=null;r({q,bytes:Buffer.byteLength(raw)+1})
  }
 });
 const gone=()=>close(s,false);
 proc.once('error',gone);proc.once('exit',gone);return s
}
function receive(s,deadline,send){
 return new Promise((resolve,reject)=>{
  if(s.dead||s.resolve){reject(Error('CLOUD_OFFLINE'));return}
  const timer=setTimeout(()=>{s.resolve=null;s.reject=null;close(s);reject(Error('CLOUD_TIMEOUT'))},Math.max(1,deadline-Date.now()));
  s.resolve=x=>{clearTimeout(timer);resolve(x)};s.reject=e=>{clearTimeout(timer);reject(e)};
  if(send!==undefined){try{s.proc.stdin.write(send+'\n')}catch{clearTimeout(timer);s.resolve=null;s.reject=null;reject(Error('CLOUD_OFFLINE'))}}
 })
}
export function estimateCloudChoice({count,limits,remainingMs,localReadMs,warm=false,freeMiB=Infinity,remoteMs=costs.current(warm,count).ms}){
 const pressure=['network_activity','cpu_or_ram_pressure','immediate_ram_pressure'].includes(limits?.reason);
 if(!pressure||count<(warm?2:3)||remainingMs<(warm?9000:14000))return false;
 if(limits.reason==='immediate_ram_pressure'||limits.reason==='cpu_or_ram_pressure'&&freeMiB<2200)return true;
 // Without recent local measurements retain the original conservative severe-pressure behavior.
 if(!Number.isFinite(localReadMs)||localReadMs<=0)return limits.reason==='cpu_or_ram_pressure';
 const parallel=Math.max(1,Math.min(4,limits.public??1)),predictedLocal=Math.ceil(count/parallel)*localReadMs;
 return predictedLocal>remoteMs*1.2&&remainingMs>remoteMs+5000;
}
export function chooseCloud({urls,limits,remainingMs,force=false,localReadMs}){
 if(!urls.length||urls.length>4||urls.some(u=>!cloudAllowed(u))||busy||Date.now()<cooldown||remainingMs<(session?.ready?9000:14000))return false;
 if(force)return true;
 return estimateCloudChoice({count:urls.length,limits,remainingMs,localReadMs,warm:!!session?.ready,freeMiB:os.freemem()/1048576});
}
export async function cloudReadBatch(urls,deadline=Date.now()+18000){
 if(!Array.isArray(urls)||urls.length<1||urls.length>4||urls.some(u=>!cloudAllowed(u)))throw Error('CLOUD_POLICY_DENIED');
 if(busy)throw Error('CLOUD_BUSY');if(Date.now()<cooldown)throw Error('CLOUD_OFFLINE');busy=true;clearTimeout(idle);const t=performance.now();
 try{
  let s=session;const cold=!s||s.dead||!s.ready;
  if(!s||s.dead||!s.ready){s=start();const {q,bytes}=await receive(s,Math.min(deadline,Date.now()+7000));count.wireBytes+=bytes;if(q.ready!==true||q.version!=='r12-docs-v1')throw Error('CLOUD_PROTOCOL');s.ready=true;count.connectMs+=Math.round(performance.now()-s.t0)}else count.reused++;
  const timeoutMs=Math.min(12000,Math.floor(deadline-Date.now()-150));if(timeoutMs<500)throw Error('CLOUD_DEADLINE');
  const id=++seq,req=JSON.stringify({id,urls,timeoutMs});const {q,bytes}=await receive(s,deadline,req);count.wireBytes+=bytes+Buffer.byteLength(req)+1;
  if(q.id!==id)throw Error('CLOUD_PROTOCOL');if(q.error)throw Error(q.error);
  if(typeof q.data!=='string'||q.data.length>699052||!Number.isSafeInteger(q.uncompressedBytes)||q.uncompressedBytes>MAX_BODY||q.uncompressedBytes<0)throw Error('CLOUD_PROTOCOL');
  const b=await unzip(Buffer.from(q.data,'base64'),{maxOutputLength:MAX_BODY});if(b.length!==q.uncompressedBytes)throw Error('CLOUD_PROTOCOL');
  const rows=JSON.parse(b.toString('utf8'));if(!Array.isArray(rows)||rows.length!==urls.length)throw Error('CLOUD_PROTOCOL');
  for(let i=0;i<rows.length;i++){
   const p=rows[i];if(p.requested_url!==urls[i]||typeof p.ok!=='boolean')throw Error('CLOUD_PROTOCOL');
   if(p.ok&&(!cloudAllowed(p.final_url)||typeof p.text!=='string'||hash(p.text)!==p.sha256||!['usable','short'].includes(p.quality)))throw Error('CLOUD_PROTOCOL');
   p.executionTarget='ovh';p.cloudTransferBytes=Math.round((bytes+Buffer.byteLength(req)+1)/rows.length);
  }
  count.completed++;count.originWireBytes+=Number(q.originWireBytes)||0;count.remoteCpuMs+=Number(q.cpuMs)||0;count.remoteMs+=Number(q.remoteMs)||0;
  const metrics={ms:Math.round(performance.now()-t),remoteMs:q.remoteMs,cpuMs:q.cpuMs,rssMiB:q.rssMiB,wireBytes:bytes+Buffer.byteLength(req)+1,originWireBytes:q.originWireBytes,cold};
  costs.observe(metrics,urls.length,rows.every(p=>p.ok===true));
  for(const u of rows.filter(p=>p.ok).map(p=>p.requested_url)){const host=new URL(u).hostname;const old=observations.get(host);observations.set(host,{host,count:(old?.count??0)+1,lastMs:metrics.ms,lastWireBytes:metrics.wireBytes})}
  return {rows,metrics}
 }catch(e){count.failed++;close();if(isInfra(e.message))cooldown=Date.now()+30000;throw e}finally{busy=false;if(session){const s=session;idle=setTimeout(()=>{if(session===s&&!busy)close(s)},IDLE);idle.unref?.()}}
}
export function recordCloudFallback(){count.fallbacks++}
export function cloudFallbackAllowed(p){return isInfra(p?.errorCode??p?.message??p)}
