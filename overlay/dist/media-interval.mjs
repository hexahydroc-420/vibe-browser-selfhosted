import os from 'node:os';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ReadGate} from './transfer-efficiency.mjs';
const exe=process.env.VIBE_FFMPEG_PATH||'ffmpeg',root=process.env.VIBE_TRANSIENT_DIR||path.join(os.tmpdir(),'vibe-mcp-transient');
const formats={mp4:'mov',m4a:'mov',webm:'matroska',mp3:'mp3',ogg:'ogg',wav:'wav'};
const gate=new ReadGate(1,4),inflight=new Map(),cache=new Map(),ttl=120000,maxCache=4*1048576;let bytes=0,timer;
const stats={hits:0,decoded:0,coalesced:0,failures:0,subtitleHits:0,pcmBytes:0};
function remove(k){const e=cache.get(k);if(e){bytes-=e.pcm.length;cache.delete(k)}}
function prune(){for(const [k,e] of cache)if(Date.now()-e.time>=ttl)remove(k)}
function arm(){clearTimeout(timer);if(cache.size){timer=setTimeout(()=>{prune();arm()},Math.max(1,Math.min(...[...cache.values()].map(x=>x.time+ttl-Date.now()))));timer.unref?.()}}
export function intervalStatus(){prune();return {...stats,entries:cache.size,bytes,maxBytes:maxCache,inflight:inflight.size,gate:gate.status()}}
function wav(pcm){const h=Buffer.alloc(44);h.write('RIFF');h.writeUInt32LE(36+pcm.length,4);h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(16000,24);h.writeUInt32LE(32000,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(pcm.length,40);return Buffer.concat([h,pcm])}
// No borrowed Buffer aliases the private cache, including the leader and
// waiters. A short caller deadline must not cancel another reader's decode.
async function waitInterval(task,deadline){
 let timer;
 try{
  const left=deadline-Date.now();
  const expired=new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(Error('INTERVAL_DEADLINE')),Math.max(1,Math.min(2147483647,left)));
  });
  const value=await Promise.race([task,expired]);
  if(Date.now()>=deadline)throw Error('INTERVAL_DEADLINE');
  return {...value,pcm:Buffer.from(value.pcm)};
 }finally{clearTimeout(timer)}
}
export async function decodeInterval(b,ext,start,duration,deadline=Date.now()+15000,{cacheable=true}={}){
 if(!Number.isFinite(deadline)||Date.now()>=deadline)throw Error('INTERVAL_DEADLINE');
 if(!Buffer.isBuffer(b)||!b.length||b.length>4194304||!Object.hasOwn(formats,ext)||!Number.isFinite(start)||start<0||start>86400||!Number.isFinite(duration)||duration<.25||duration>30)throw Error('INVALID_MEDIA_INTERVAL');
 const k=cacheable?createHash('sha256').update(b).digest('hex')+':'+ext+':'+start+':'+duration+':pcm16k-v1':Symbol('private interval');prune();
 const old=cache.get(k);if(old){stats.hits++;return {...old,pcm:Buffer.from(old.pcm),cacheHit:true}}
 if(inflight.has(k)){stats.coalesced++;return waitInterval(inflight.get(k),deadline)}
 const input=Buffer.from(b);
 const work=gate.run(deadline,async left=>{
  await fs.mkdir(root,{recursive:true});const dir=await fs.mkdtemp(path.join(root,'interval-')),file=path.join(dir,'input.'+ext);
  try{
   await fs.writeFile(file,input,{flag:'wx'});
   if(Date.now()>=deadline)throw Error('INTERVAL_DEADLINE');
   const began=performance.now(),max=Math.ceil(duration*16000)*2+4096;
   const pcm=await new Promise((resolve,reject)=>{
    const args=['-nostdin','-hide_banner','-v','error','-protocol_whitelist','file,pipe','-f',formats[ext],...(ext==='mp4'||ext==='m4a'?['-enable_drefs','0']:[]),'-threads','1','-ss',String(start),'-i',file,'-t',String(duration),'-map','0:a:0','-vn','-sn','-dn','-ac','1','-ar','16000','-c:a','pcm_s16le','-f','s16le','pipe:1'];
    const p=spawn(exe,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});let len=0,chunks=[],done=false;
    const finish=(e,v)=>{if(done)return;done=true;clearTimeout(t);e?reject(e):resolve(v)};
    const t=setTimeout(()=>{p.kill();finish(Error('INTERVAL_DECODE_TIMEOUT'))},Math.max(1,Math.min(left,deadline-Date.now(),12000)));
    p.stderr.resume();p.on('error',()=>finish(Error('INTERVAL_DECODER_UNAVAILABLE')));
    p.stdout.on('data',x=>{len+=x.length;if(len>max){p.kill();finish(Error('INTERVAL_DECODE_BUDGET'))}else chunks.push(x)});
    p.on('close',code=>code||!len||len%2?finish(Error('INTERVAL_EMPTY_OR_INVALID')):finish(null,Buffer.concat(chunks)));
   });
   const value={pcm:wav(pcm),duration:pcm.length/32000,decodeMs:Math.round(performance.now()-began),time:Date.now(),cacheHit:false};
   if(Date.now()>=deadline)throw Error('INTERVAL_DEADLINE');
   stats.decoded++;stats.pcmBytes+=value.pcm.length;
   if(!cacheable)return value;
   while(cache.size&&(cache.size>=8||bytes+value.pcm.length>maxCache))remove(cache.keys().next().value);
   if(value.pcm.length<=maxCache){cache.set(k,value);bytes+=value.pcm.length;arm()}return value;
  }finally{await fs.rm(file,{force:true}).catch(()=>{});await fs.rmdir(dir).catch(()=>{})}
 });
 const tracked=work.catch(e=>{stats.failures++;throw e}).finally(()=>{if(inflight.get(k)===tracked)inflight.delete(k)});
 inflight.set(k,tracked);
 return waitInterval(tracked,deadline);
}
const seconds=s=>s.replace(',','.').split(':').reduce((a,b)=>a*60+Number(b),0);
export function intervalCues(b,start,duration,cap=4000){
 if(!Buffer.isBuffer(b)||b.length>4194304)throw Error('INVALID_SUBTITLES');
 const text=new TextDecoder('utf-8',{fatal:true}).decode(b).replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
 const cues=[];let left=cap;
 for(const block of text.split(/\n\s*\n/)){
  const lines=block.split('\n'),i=lines.findIndex(x=>/^\s*(?:\d{1,3}:)?\d{2}:\d{2}[.,]\d{3}\s+-->/.test(x));if(i<0)continue;
  const m=lines[i].match(/((?:\d{1,3}:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d{1,3}:)?\d{2}:\d{2}[.,]\d{3})/);if(!m)continue;
  const lo=seconds(m[1]),hi=seconds(m[2]);if(hi<=start||lo>=start+duration||hi<lo)continue;
  const s=lines.slice(i+1).join('\n').slice(0,Math.min(1000,left));if(!s)continue;
  cues.push({startSeconds:lo,endSeconds:hi,text:s});left-=s.length;if(cues.length>=100||left<=0)break;
 }
 if(cues.length)stats.subtitleHits++;
 // Union of returned cue spans clipped to requested interval (not speech coverage).
 const spans=cues.map(x=>[Math.max(start,x.startSeconds),Math.min(start+duration,x.endSeconds)]).sort((a,b)=>a[0]-b[0]);
 let covered=0,end=start;for(const [lo,hi] of spans){if(hi>end){covered+=Math.max(0,hi-Math.max(lo,end));end=hi}}
 return {cues,textBudget:cap,textBudgetUsed:cap-left,textBudgetExhausted:left<=0,coverage:{requestedStartSeconds:start,requestedEndSeconds:start+duration,timestampBasis:'source absolute',bounded:cues.length>=100||left<=0,returnedCueCoverageSeconds:Math.round(covered*1000)/1000,returnedCueCoverageRatio:Math.min(1,covered/duration),coverageBasis:'union of returned cue time spans, not speech completeness'}};
}
