import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
export const REV='2026-12-14-audio-r2';
const exe=process.env.VIBE_FFMPEG_PATH||'ffmpeg';
const profiles={ultralow:[12,16000,1],voice:[24,24000,1],balanced:[48,48000,0],music:[96,48000,2],high:[160,48000,2],premium:[256,48000,2],lossless:[96,48000,2]};
const formats={opus:['audio/ogg','ogg','libopus'],aac:['audio/aac','adts','aac'],mp3:['audio/mpeg','mp3','libmp3lame'],flac:['audio/flac','flac','flac'],wav:['audio/wav','wav','pcm_s16le']};
const schema=(type,more={})=>({type,...more});
const err=m=>{throw Error(m)};
export function audioSchema(t){if(t.name!=='virtual_audio')return t;
 const p={...t.inputSchema.properties,codec:schema('string',{enum:Object.keys(formats),description:'Opus (default), AAC-LC, MP3, FLAC or PCM WAV.'}),profile:schema('string',{enum:Object.keys(profiles),description:'Quality preset, default balanced.'}),targetBytes:schema('integer',{minimum:4000,maximum:700000,description:'Optional maximum encoded bytes for offline extraction; reduces lossy bitrate as needed.'}),bitrate:schema('integer',{minimum:12,maximum:256,description:'Target kbps, overrides preset.'}),bitrateMode:schema('string',{enum:['variable','constant']}),sampleRate:schema('integer',{enum:[16000,24000,48000]}),channels:schema('integer',{enum:[0,1,2],description:'0 preserves mono/stereo from the source.'}),delivery:schema('string',{enum:['analysis','base64','audio'],default:'analysis'})};
 return {...t,description:'Silent audio extraction from explicit AI-created background tabs. Opus default, AAC/MP3/FLAC/WAV available. Quality presets, bitrate, sample rate, channels, offset and duration. Native audio or base64 opt-in; analysis default. Live record/stream actions use browser Opus only; source already playing and muted; read ordered chunks and concatenate. Play/pause local experimental.',inputSchema:{...t.inputSchema,properties:p}};
}
export function normalize(a){
 const {codec=a.profile==='lossless'?'flac':'opus',profile='balanced',bitrateMode='variable',delivery='analysis'}=a;
 if(!Object.hasOwn(formats,codec)||!Object.hasOwn(profiles,profile)||!['variable','constant'].includes(bitrateMode)||!['analysis','base64','audio'].includes(delivery))err('Invalid audio configuration');
 const [b,s,c]=profiles[profile],bitrate=a.bitrate??b,sampleRate=a.sampleRate??s,channels=a.channels??c;
 if(!Number.isInteger(bitrate)||bitrate<12||bitrate>256||![16000,24000,48000].includes(sampleRate)||![0,1,2].includes(channels))err('Invalid audio quality values');
 if(codec==='opus'&&bitrate<12||codec==='mp3'&&bitrate<16||codec==='aac'&&bitrate<16)err('Bitrate unsupported by requested codec');
 const targetBytes=a.targetBytes;if(targetBytes!==undefined&&(!Number.isInteger(targetBytes)||targetBytes<4000||targetBytes>700000))err('Invalid targetBytes');return {codec,profile,bitrate,bitrateMode,delivery,sampleRate,channels,targetBytes};
}
export function validatePCM(b,m){
 if(b.length<46||b.length>1920044||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,16)!=='WAVEfmt '||b.toString('ascii',36,40)!=='data'||b.readUInt32LE(4)!==b.length-8||b.readUInt32LE(16)!==16||b.readUInt16LE(20)!==1||b.readUInt16LE(34)!==16||b.readUInt32LE(40)!==b.length-44||b.length!==m.bytes)err('Invalid internal PCM');
 const channels=b.readUInt16LE(22),sampleRate=b.readUInt32LE(24);
 if(![1,2].includes(channels)||![16000,24000,48000].includes(sampleRate)||channels!==m.channels||sampleRate!==m.sampleRate||b.readUInt32LE(28)!==sampleRate*channels*2||b.readUInt16LE(32)!==channels*2||(b.length-44)%(channels*2)!==0||(b.length-44)/(sampleRate*channels*2)>10.001)err('Invalid PCM dimensions');
}
let active=0;
export async function encodePCM(input,opt){
 if(opt.codec==='wav')return input;
 if(!existsSync(exe))err('Local FFmpeg unavailable; request WAV or analysis');
 if(active>=2)err('Audio encoder busy; retry later');
 active++;
 try{
  const [,mux,encoder]=formats[opt.codec],args=['-hide_banner','-loglevel','error','-nostdin','-threads','1','-f','wav','-i','pipe:0','-map','0:a:0','-map_metadata','-1','-vn','-c:a',encoder];
  if(opt.codec==='opus')args.push('-b:a',opt.bitrate+'k','-vbr',opt.bitrateMode==='constant'?'off':'on','-application','audio','-compression_level','5','-frame_duration','20');
  if(opt.codec==='aac')args.push('-profile:a','aac_low','-b:a',opt.bitrate+'k');
  if(opt.codec==='mp3')args.push('-b:a',opt.bitrate+'k',...(opt.bitrateMode==='variable'?['-abr','1']:[]));
  if(opt.codec==='flac')args.push('-compression_level','4');
  args.push('-f',mux,'pipe:1');
  return await new Promise((resolve,reject)=>{
   const p=spawn(exe,args,{windowsHide:true,stdio:['pipe','pipe','pipe'],shell:false});let parts=[],n=0,stderr='',settled=false;
   const finish=(e,v)=>{if(settled)return;settled=true;clearTimeout(timer);e?reject(e):resolve(v)};
   const timer=setTimeout(()=>{p.kill();finish(Error('Audio encode timeout'))},8000);
   p.on('error',e=>finish(e));p.stdin.on('error',()=>{});p.stderr.on('data',b=>{stderr=(stderr+b.toString()).slice(-300)});
   p.stdout.on('data',b=>{n+=b.length;if(n>2100000){p.kill();finish(Error('Encoded audio exceeds size limit'))}else parts.push(b)});
   p.on('close',code=>code===0&&n?finish(null,Buffer.concat(parts,n)):finish(Error('Audio encode failed: '+stderr)));
   p.stdin.end(input);
  });
 }finally{active--}
}
export async function runAudio(a,call){
 const {codec,profile,bitrate,bitrateMode,delivery,sampleRate,channels,targetBytes}=normalize(a);
 const {codec:_c,profile:_p,targetBytes:_b,...forward}=a;
 if(a.action!=='extract'){
  const live=a.action==='record'||String(a.action).startsWith('stream_');if(targetBytes!==undefined)err('targetBytes applies only to offline extract');
  if(live&&codec!=='opus')err('Live capture supports Opus only; use extract for other codecs');
  if(String(a.action).startsWith('stream_')&&delivery==='audio')err('Live chunks must be read as ordered base64, not standalone audio');
  const res=await call({...forward,delivery:delivery==='audio'?'base64':delivery,bitrate,bitrateMode,sampleRate,channels});
  if(a.action!=='record'||res?.isError)return res;
  const m=JSON.parse(res?.content?.find(c=>c.type==='text')?.text??'{}');
  if(m.source!=='live-media'||m.codec!=='opus'||!['audio/webm','audio/ogg'].includes(m.mimeType))err('Unexpected live recording result');
  const {data,encoding,...meta}=m;
  const detail={...meta,profile,targetBitrateKbps:bitrate,actualKbps:m.bytes*8/1000/(m.seconds||1),note:'Live sample rate and channels are determined by the browser capture track'};
  if(delivery==='analysis')return {content:[{type:'text',text:JSON.stringify(detail)}]};
  if(typeof data!=='string'||encoding!=='base64'||data.length>933336||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))err('Invalid live audio bytes');
  const b=Buffer.from(data,'base64');if(b.length!==m.bytes||b.length>700000||(m.mimeType==='audio/webm'?b.readUInt32BE(0)!==0x1a45dfa3:b.toString('ascii',0,4)!=='OggS'))err('Invalid live audio container');
  if(delivery==='audio')return {content:[{type:'text',text:JSON.stringify(detail)},{type:'audio',mimeType:m.mimeType,data}]};
  return {content:[{type:'text',text:JSON.stringify({...detail,encoding,data})}]};
 }
 const res=await call({...forward,delivery:delivery==='analysis'?'analysis':'base64',sampleRate,channels,bitrate,bitrateMode});
 if(res?.isError)return res;
 const text=res?.content?.find(c=>c.type==='text')?.text;let m;try{m=JSON.parse(text)}catch{err('Invalid audio result')};
 if(m.source!=='direct-offline'||m.mimeType!=='audio/wav')err('Unexpected audio extraction result');
 const {data,encoding,...meta}=m;
 const details={...meta,codec:delivery==='analysis'?'none':codec,profile,targetBitrateKbps:['opus','aac','mp3'].includes(codec)?bitrate:null,bitrateMode:codec==='opus'?bitrateMode:codec==='mp3'?(bitrateMode==='variable'?'average':'constant'):codec==='aac'?'target-average':null};
 if(delivery==='analysis')return {content:[{type:'text',text:JSON.stringify({...details,requestedCodec:codec,delivery:'analysis'})}]};
 if(encoding!=='base64'||typeof data!=='string'||data.length>2560100||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))err('Invalid internal audio bytes');
 const input=Buffer.from(data,'base64');validatePCM(input,m);
 const t=performance.now(),limit=targetBytes??700000,lossy=['opus','aac','mp3'].includes(codec),min=codec==='opus'?12:16;
 let chosen=bitrate,mode=bitrateMode,retries=0;
 if(targetBytes!==undefined&&lossy)chosen=Math.max(min,Math.min(bitrate,Math.floor((limit-1000)*8/1000/m.seconds)));
 let output=await encodePCM(input,{codec,bitrate:chosen,bitrateMode:mode});
 if(output.length>limit&&lossy&&targetBytes!==undefined){chosen=Math.max(min,Math.min(chosen-1,Math.floor(chosen*limit/output.length*.90)));if(codec==='opus')mode='constant';output=await encodePCM(input,{codec,bitrate:chosen,bitrateMode:mode});retries++}
 const mimeType=formats[codec][0];if(output.length>limit)err('Encoded audio exceeds requested size limit; request a shorter interval or lower quality');
 const out={...details,mimeType,bytes:output.length,pcmBytes:input.length,compressionRatio:input.length/output.length,actualKbps:output.length*8/1000/m.seconds,encodeMs:Math.round(performance.now()-t),encoder:codec==='wav'?'pcm':formats[codec][2],...(lossy?{effectiveTargetKbps:chosen}:{}),...(codec==='opus'?{bitrateMode:mode}:{}),...(targetBytes!==undefined?{targetBytes,adaptationRetries:retries}:{})};
 const b64=output.toString('base64');
 if(delivery==='audio')return {content:[{type:'text',text:JSON.stringify(out)},{type:'audio',mimeType,data:b64}]};
 return {content:[{type:'text',text:JSON.stringify({...out,encoding:'base64',data:b64})}]};
}
