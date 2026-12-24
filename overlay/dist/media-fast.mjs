import os from 'node:os';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ReadGate} from './transfer-efficiency.mjs';
import {inspectImage} from './image-pipeline.mjs';
import {extractPdf} from './efficient-media.mjs';
const gate=new ReadGate(1,4),cache=new Map(),ttl=120000;
let timer;const stats={hits:0,misses:0,probes:0,rangeProbes:0,failed:0};
const root=process.env.VIBE_TRANSIENT_DIR||path.join(os.tmpdir(),'vibe-mcp-transient');
const ffprobe=process.env.VIBE_FFPROBE_PATH||'ffprobe';
const format={mp4:'mov,mp4,m4a,3gp,3g2,mj2',m4a:'mov,mp4,m4a,3gp,3g2,mj2',webm:'matroska,webm',mp3:'mp3',wav:'wav',ogg:'ogg'};
const hash=b=>createHash('sha256').update(b).digest('hex');
function prune(){for(const [k,e] of cache)if(Date.now()-e.at>=ttl)cache.delete(k)}
function arm(){clearTimeout(timer);if(cache.size){timer=setTimeout(()=>{prune();arm()},ttl);timer.unref?.()}}
export function fastMediaStatus(){prune();return {...stats,cacheEntries:cache.size,gate:gate.status()}}
function ffprobeFile(file,ext,timeout){
 return new Promise((resolve,reject)=>{
 const p=spawn(ffprobe,['-hide_banner','-v','error','-protocol_whitelist','file,pipe','-format_whitelist',format[ext],'-probesize','524288','-analyzeduration','1000000','-show_entries','format=format_name,duration,size,bit_rate:stream=index,codec_type,codec_name,width,height,sample_rate,channels,channel_layout,avg_frame_rate,bit_rate,duration:stream_disposition=attached_pic','-of','json',file],{windowsHide:true,stdio:['ignore','pipe','pipe']});
 let done=false,len=0,chunks=[];const finish=(e,v)=>{if(done)return;done=true;clearTimeout(t);e?reject(e):resolve(v)};const t=setTimeout(()=>{p.kill();finish(Error('MEDIA_PROBE_TIMEOUT'))},timeout);
 p.stderr.resume();p.on('error',()=>finish(Error('MEDIA_PROBE_UNAVAILABLE')));p.stdout.on('data',b=>{len+=b.length;if(len>131072){p.kill();finish(Error('MEDIA_PROBE_OUTPUT_LIMIT'))}else chunks.push(b)});p.on('close',code=>{if(code)return finish(Error('MEDIA_PROBE_FAILED'));try{finish(null,JSON.parse(Buffer.concat(chunks).toString('utf8')))}catch{finish(Error('MEDIA_PROBE_FAILED'))}});
 })
}
const num=x=>Number.isFinite(Number(x))?Number(x):null;
function cueTime(x){const s=x.replace(',','.').split(':').map(Number);return s.every(Number.isFinite)?s.reduce((a,b)=>a*60+b,0):null}
function subtitles(bytes){
 const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
 const cues=[];for(const block of text.split(/\n\s*\n/)){
  const lines=block.split('\n'),i=lines.findIndex(x=>/^\s*(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s+-->/.test(x));
  if(i<0)continue;const m=lines[i].match(/((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})/);if(!m)continue;const start=cueTime(m[1]),end=cueTime(m[2]);
  if(start!==null&&end!==null&&end>=start&&cues.length<100)cues.push({start_seconds:start,end_seconds:end,text:lines.slice(i+1).join('\n').slice(0,1000)});
 }
 return {kind:'text',cues,coverage:{sampledCues:cues.length,bounded:cues.length>=100},warnings:[]}
}
export function wavPrefix(b,total){
 if(!Buffer.isBuffer(b)||b.length<44||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE')return null;
 let pos=12,fmt=null,data=null;while(pos+8<=b.length&&pos<65536){
  const id=b.toString('ascii',pos,pos+4),size=b.readUInt32LE(pos+4),off=pos+8;
  if(id==='fmt '&&size>=16&&off+16<=b.length){
   let code=b.readUInt16LE(off);
   if(code===65534&&size>=40&&off+40<=b.length&&b.readUInt16LE(off+16)>=22&&b.subarray(off+28,off+40).toString('hex')==='00001000800000aa00389b71'){
    const sub=b.readUInt32LE(off+24),valid=b.readUInt16LE(off+18);if([1,3].includes(sub)&&valid>0&&valid<=b.readUInt16LE(off+14))code=sub;
   }
   fmt={format:code,channels:b.readUInt16LE(off+2),sampleRate:b.readUInt32LE(off+4),byteRate:b.readUInt32LE(off+8),align:b.readUInt16LE(off+12),bits:b.readUInt16LE(off+14)}
  }
  if(id==='data'){data={size,off};break}
  pos=off+size+(size&1)
 }
 if(!fmt||!data||![1,3].includes(fmt.format)||!fmt.channels||!fmt.sampleRate||!fmt.byteRate||!fmt.bits||fmt.align!==fmt.channels*fmt.bits/8||fmt.byteRate!==fmt.align*fmt.sampleRate||data.size%fmt.align!==0||Number.isFinite(total)&&data.off+data.size>total)return null;
 return {kind:'audio',media:{format:'wav',duration_seconds:data.size/fmt.byteRate,streams:[{index:0,codec_type:'audio',codec_name:fmt.format===1?'pcm':'ieee_float',sample_rate:fmt.sampleRate,channels:fmt.channels,bits_per_sample:fmt.bits}]},coverage:{metadataOnly:true,headerBytes:b.length},warnings:[]}
}
export async function probeMetadata(bytes,ext,deadline=Date.now()+8000){
 const sha=hash(bytes),key=sha+':'+ext;prune();const old=cache.get(key);if(old){stats.hits++;return {...old.value,cache_hit:true}}stats.misses++;
 const started=performance.now();let result;
 try{
  if(['png','jpg','gif','webp'].includes(ext)){const v=inspectImage(bytes);result={kind:'image',image:{format:ext,width:v.width,height:v.height},coverage:{metadataOnly:true},warnings:[]}}
  else if(['vtt','srt'].includes(ext))result=subtitles(bytes);
  else if(ext==='pdf'){const p=await extractPdf(bytes,Math.min(6000,Math.max(1,deadline-Date.now())));if(!p.pages)throw Error(p.errorCode??'PDF_METADATA_FAILED');result={kind:'pdf',coverage:{pages_inspected:p.pages.scanned,total_pages:p.pages.total,metadataOnly:true},warnings:[]}}
  else if(ext==='wav'&&(result=wavPrefix(bytes,bytes.length))){stats.rangeProbes++}
  else if(format[ext]){
   result=await gate.run(deadline,async left=>{
    await fs.mkdir(root,{recursive:true});const dir=await fs.mkdtemp(path.join(root,'probe-')),file=path.join(dir,'input.'+ext);
    try{await fs.writeFile(file,bytes,{flag:'wx'});const q=await ffprobeFile(file,ext,Math.max(1,Math.min(8000,left)));const streams=(q.streams??[]).slice(0,16),video=streams.some(s=>s.codec_type==='video'&&!s.disposition?.attached_pic),audio=streams.some(s=>s.codec_type==='audio');if(!video&&!audio)throw Error('MEDIA_NO_TRACKS');stats.probes++;return {kind:video?'video':'audio',media:{format:q.format?.format_name,duration_seconds:num(q.format?.duration),streams},coverage:{metadataOnly:true},warnings:[]}}
    finally{await fs.rm(file,{force:true}).catch(()=>{});await fs.rmdir(dir).catch(()=>{})}
   })
  }else throw Error('MEDIA_METADATA_UNSUPPORTED');
  const value={...result,sha256:sha,bytes:bytes.length,cache_hit:false,elapsed_seconds:Math.round(performance.now()-started)/1000};
  if(Buffer.byteLength(JSON.stringify(value))<=131072){if(cache.size>=16)cache.delete(cache.keys().next().value);cache.set(key,{value,at:Date.now()});arm()}return value
 }catch(e){stats.failed++;throw e}
}
