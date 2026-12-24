import http from 'node:http';
import {spawn} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {ReadGate} from './transfer-efficiency.mjs';
import {acquire,publicUrl} from './research-public.bundle.mjs';
import {decodeInterval} from './media-interval.mjs';
const ffmpeg=process.env.VIBE_FFMPEG_PATH||'ffmpeg',budget=4194304,block=131072,gate=new ReadGate(1,3);
const stats={calls:0,completed:0,failed:0,cacheHits:0,containedHits:0,assembledHits:0,assembledSamples:0,overlapConflicts:0,prefixHits:0,prefixReuseBytes:0,prefixSkippedRequests:0,wireBytes:0,rangeRequests:0};let cachedBytes=0,timer;
const cache=new Map(),ttl=120000;
const entryBytes=e=>e.kind==='prefix'?e.bytes.length:e.pcm.length;
function drop(k){const e=cache.get(k);if(e){cachedBytes-=entryBytes(e);cache.delete(k)}}
function putCache(k,e){const size=entryBytes(e);if(size>budget)return false;drop(k);while(cache.size&&(cache.size>=8||cachedBytes+size>budget))drop(cache.keys().next().value);cache.set(k,e);cachedBytes+=size;arm();return true}
function cacheRepresentation(h,mp3=false){
 const cc=String(h['cache-control']??''),vary=String(h.vary??'').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean).sort();
 const mime=String(h['content-type']??'').toLowerCase(),encoding=String(h['content-encoding']??'identity').toLowerCase();
 if(!/(?:^|,)\s*(?:public(?:\s*,|$)|(?:s-)?max-age\s*=)/i.test(cc)||/(?:^|,)\s*(?:no-store|private)\b/i.test(cc)||h['set-cookie']!==undefined||!vary.every(x=>['accept','accept-encoding','user-agent','authorization'].includes(x))||mp3&&(!/^\s*(?:audio\/mpeg|application\/octet-stream)(?:\s*;|\s*$)/.test(mime)||encoding!=='identity'))return null;
 return JSON.stringify([mime,encoding,vary]);
}
function prune(){for(const [k,e] of cache)if(Date.now()-e.at>=ttl)drop(k)}
function arm(){clearTimeout(timer);if(cache.size){timer=setTimeout(()=>{prune();arm()},Math.max(1,Math.min(...[...cache.values()].map(e=>e.at+ttl-Date.now()))));timer.unref?.()}}
export function seekStatus(){prune();return {...stats,entries:cache.size,bytes:cachedBytes,prefixEntries:[...cache.values()].filter(e=>e.kind==='prefix').length,prefixBytes:[...cache.values()].reduce((n,e)=>n+(e.kind==='prefix'?e.bytes.length:0),0),maxBytes:budget,gate:gate.status()}}
function pcmWav(pcm){const h=Buffer.alloc(44);h.write('RIFF');h.writeUInt32LE(36+pcm.length,4);h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(16000,24);h.writeUInt32LE(32000,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(pcm.length,40);return Buffer.concat([h,pcm])}
// Exact-only, integer 16 kHz sample coordinates. No concatenation of
// container bytes, approximate seeks, gaps, conflicting overlaps or sources
// with different validators, representations or initial range witnesses.
function assembleIntervals(entries,lo,hi){
 if(entries.length<2||hi<=lo||hi-lo>30*16000)return null;
 const spans=entries.filter(e=>e.startSample<hi&&e.endSample>lo&&e.pcm.length===44+(e.endSample-e.startSample)*2)
  .sort((a,b)=>a.startSample-b.startSample||b.endSample-a.endSample);
 if(spans.length<2||spans[0].startSample>lo)return null;
 const pcm=Buffer.alloc((hi-lo)*2);
 let cursor=lo,parts=0;
 for(const e of spans){
  const left=Math.max(lo,e.startSample),right=Math.min(hi,e.endSample);
  if(left>cursor)return null;
  const source=e.pcm.subarray(44+(left-e.startSample)*2,44+(right-e.startSample)*2);
  const overlap=Math.max(0,Math.min(cursor,right)-left);
  if(overlap&&!source.subarray(0,overlap*2).equals(pcm.subarray((left-lo)*2,(left-lo+overlap)*2))){
   stats.overlapConflicts++;
   for(const [k,v] of cache)if(v.sourceKey===e.sourceKey)drop(k);
   return null;
  }
  if(right>cursor){source.copy(pcm,(cursor-lo)*2,(cursor-left)*2);cursor=right;parts++}
 }
 return cursor===hi&&parts>=2?{pcm:pcmWav(pcm),parts,first:spans[0]}:null;
}
const strong=t=>typeof t==='string'&&/^"[^"\r\n]{1,510}"$/.test(t);
export function mp3InfoHeader(b){
 let off=0;if(b.subarray(0,3).toString()==='ID3'){
  if(b.length<10||[...b.subarray(6,10)].some(x=>x&128))return false;
  off=10+[...b.subarray(6,10)].reduce((n,x)=>n*128+x,0)+(b[3]===4&&(b[5]&16)?10:0);
 }
 if(off+40>b.length)return false;
 const h=b.readUInt32BE(off);if((h>>>21)!==2047||((h>>>17)&3)!==1||((h>>>19)&3)===1||((h>>>12)&15)===0||((h>>>12)&15)===15||((h>>>10)&3)===3)return false;
 const v=(h>>>19)&3,mono=((h>>>6)&3)===3,crc=((h>>>16)&1)===0;
 const pos=off+4+(crc?2:0)+(v===3?(mono?17:32):(mono?9:17));
 return b.toString('ascii',pos,pos+4)==='Info';
}
// Validate contiguous Layer III frames from byte zero. Xing/VBRI tables are
// descriptive hints only; their offsets are not sample-exact seek positions.
// Parse only complete, contiguous MPEG Layer III frames. base is the
// absolute offset of b[0]; continuation starts exactly at the prior end.
function scanMp3Frames(b,off,base,prior){
 const first=prior?.first??base+off;
 let frames=prior?.frames??0,samples=prior?.samples??0,rate=prior?.rate,tag=prior?.tag??null,declaredFrames=prior?.declaredFrames??null;
 const rates1=[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320],rates2=[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
 while(off+4<=b.length){
  const h=b.readUInt32BE(off),v=(h>>>19)&3,layer=(h>>>17)&3,bi=(h>>>12)&15,si=(h>>>10)&3;
  if((h>>>21)!==2047||v===1||layer!==1||bi===0||bi===15||si===3)return null;
  const sr=[44100,48000,32000][si]/(v===3?1:v===2?2:4),kbps=(v===3?rates1:rates2)[bi],len=Math.floor((v===3?144000:72000)*kbps/sr)+((h>>>9)&1);
  if(rate!==undefined&&rate!==sr||len<24)return null;
  if(off+len>b.length)break;
  if(!frames){
   const side=off+4+(((h>>>16)&1)===0?2:0)+(v===3?(((h>>>6)&3)===3?17:32):(((h>>>6)&3)===3?9:17));
   const marker=b.toString('ascii',side,side+4);
   if(marker==='Xing'||marker==='Info'){tag=marker;if(side+12<=off+len&&(b.readUInt32BE(side+4)&1))declaredFrames=b.readUInt32BE(side+8)}
   else if(b.toString('ascii',off+36,off+40)==='VBRI'){tag='VBRI';if(off+54<=off+len)declaredFrames=b.readUInt32BE(off+50)}
  }
  rate=sr;frames++;samples+=v===3?1152:576;off+=len;
 }
 return frames>2?{first,frames,samples,rate,end:base+off,seconds:samples/rate,tag,declaredFrames}:null;
}
export function mp3FrameIndex(b){
 let off=0;if(b.subarray(0,3).toString()==='ID3'){
  if(b.length<10||[...b.subarray(6,10)].some(x=>x&128))return null;
  off=10+[...b.subarray(6,10)].reduce((n,x)=>n*128+x,0)+(b[3]===4&&(b[5]&16)?10:0)
 }
 return scanMp3Frames(b,off,0,null);
}
// A partial frame is never counted. Reparse its <= one-frame suffix together
// with the next range, while reusing only index state from the current
// validated response/ETag. No cross-source or speculative index reuse.
export function appendMp3FrameIndex(prior,tail,chunk){
 if(!prior||!Number.isSafeInteger(prior.end)||!Buffer.isBuffer(tail)||tail.length>4096||!Buffer.isBuffer(chunk)||!chunk.length)throw Error('MEDIA_MP3_FRAME_SEQUENCE_INVALID');
 const b=tail.length?Buffer.concat([tail,chunk]):chunk;
 const ix=scanMp3Frames(b,0,prior.end,prior);
 if(!ix)return null;
 const rest=b.subarray(ix.end-prior.end);
 if(rest.length>4096)return null;
 return {index:ix,tail:rest};
}
function decodeSequentialMp3(bytes,start,duration,deadline){
 return new Promise((resolve,reject)=>{
  const lo=Math.round(start*16000),hi=Math.round((start+duration)*16000),expected=(hi-lo)*2;
  const p=spawn(ffmpeg,['-nostdin','-hide_banner','-v','error','-xerror','-protocol_whitelist','pipe','-f','mp3','-threads','1','-i','pipe:0','-af','aresample=16000,atrim=start_sample='+lo+':end_sample='+hi+',asetpts=PTS-STARTPTS','-ac','1','-ar','16000','-c:a','pcm_s16le','-f','s16le','pipe:1'],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  let len=0,parts=[],done=false;const finish=(e,v)=>{if(done)return;done=true;clearTimeout(timer);e?reject(e):resolve(v)};
  const timer=setTimeout(()=>{p.kill();finish(Error('MEDIA_SEEK_TIMEOUT'))},Math.max(1,deadline-Date.now()));
  p.stderr.resume();p.stdin.on('error',()=>{});p.on('error',()=>finish(Error('MEDIA_SEEK_DECODER_UNAVAILABLE')));
  p.stdout.on('data',x=>{len+=x.length;if(len>expected){p.kill();finish(Error('MEDIA_SEEK_OUTPUT_BUDGET'))}else parts.push(x)});
  p.on('close',code=>code||len!==expected?finish(Error('MEDIA_SEQUENTIAL_DECODE_FAILED')):finish(null,Buffer.concat(parts)));p.stdin.end(bytes)
 })
}
function decodeSeek(url,start,duration,deadline,ext,approximate){
 return new Promise((resolve,reject)=>{
  // Only a private, ephemeral loopback capability URL is passed to the forced MOV demuxer.
  // External data references and absolute aliases are disabled.
  const p=spawn(ffmpeg,['-nostdin','-hide_banner','-v','error','-protocol_whitelist','http,tcp,pipe','-rw_timeout','3000000','-seekable','1','-request_size',String(block),'-initial_request_size',String(block),'-multiple_requests','1','-f',ext==='mp3'?'mp3':'mov',...(ext==='mp3'?(approximate?['-fflags','+fastseek','-usetoc','0']:[]):['-enable_drefs','0','-use_absolute_path','0']),'-probesize','524288','-analyzeduration','1000000','-threads','1','-ss',String(start),'-i',url,'-t',String(duration),'-map','0:a:0','-vn','-sn','-dn','-ac','1','-ar','16000','-c:a','pcm_s16le','-f','s16le','pipe:1'],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,HTTP_PROXY:'',HTTPS_PROXY:'',ALL_PROXY:'',http_proxy:'',https_proxy:'',all_proxy:'',NO_PROXY:'127.0.0.1',no_proxy:'127.0.0.1'}});
  let len=0,parts=[],done=false,err='';const finish=(e,v)=>{if(done)return;done=true;clearTimeout(t);e?reject(e):resolve(v)};const t=setTimeout(()=>{p.kill();finish(Error('MEDIA_SEEK_TIMEOUT'))},Math.max(1,deadline-Date.now()));
  p.stderr.on('data',x=>{err=(err+x.toString()).slice(-1000)});p.on('error',()=>finish(Error('MEDIA_SEEK_DECODER_UNAVAILABLE')));
  p.stdout.on('data',x=>{len+=x.length;if(len>Math.ceil(duration*16000)*2+4096){p.kill();finish(Error('MEDIA_SEEK_OUTPUT_BUDGET'))}else parts.push(x)});
  p.on('close',code=>code||!len||len%2?finish(Error('MEDIA_SEEK_DECODE_FAILED')):finish(null,Buffer.concat(parts)));
 })
}
export async function decodeRemoteMp4(a,{get=acquire,deadline=Date.now()+20000,decodeSequential=decodeSequentialMp3}={}){
 const u=new URL(a.url);
 if(!publicUrl(a.url)||u.protocol!=='https:'||u.search||u.hash||!/\.(mp4|m4a|mp3)$/i.test(u.pathname)||a.mode!=='transcript'||!Number.isFinite(a.startSeconds)||a.startSeconds<0||a.startSeconds>86400||!Number.isFinite(a.durationSeconds)||a.durationSeconds<.25||a.durationSeconds>30)throw Error('INVALID_MEDIA_SEEK');
 const ext=u.pathname.split('.').at(-1).toLowerCase(),mime=ext==='mp3'?'audio/mpeg':'video/mp4';
 stats.calls++;
 return gate.run(deadline,async()=>{
  const begin=performance.now();let wire=0,logical=0,requests=0,revalidatedRanges=0,finalUrl,etag,total,first,server,proxyRequests=0,prefixRep,prefixSafe=true,cacheRep,cacheSafe=true,prefixRecord=null,prefixReuseBytes=0,prefixSkippedRequests=0;const blocks=new Map(),pending=new Map();
  const read=async(lo,hi)=>{
   if(Date.now()>=deadline||++requests>40||hi-lo+1>budget-logical)throw Error('MEDIA_SEEK_BUDGET');
   logical+=hi-lo+1;stats.rangeRequests++;
   const r=await get(finalUrl??a.url,{timeoutMs:Math.max(1,Math.min(5000,deadline-Date.now())),rangeSpec:{start:lo,end:hi,...(etag?{etag}:{})}});
   if(r.status>=400)throw Error('HTTP_'+r.status);
   const wholeMp3=!first&&ext==='mp3'&&lo===0&&r.status===200&&r.prefixOnly===false&&r.bytes.length===r.totalBytes&&r.totalBytes<=budget;
   if(![200,206].includes(r.status)||!Number.isSafeInteger(r.totalBytes)||r.totalBytes<=0||r.totalBytes>1099511627776||r.rangeStart!==lo||!wholeMp3&&r.bytes.length!==Math.min(hi+1,r.totalBytes)-lo||finalUrl&&r.finalUrl!==finalUrl||total!==undefined&&r.totalBytes!==total||etag&&r.headers.etag!==etag)throw Error('MEDIA_RANGE_MISMATCH');
   wire+=r.wireBytes??r.bytes.length;stats.wireBytes+=r.wireBytes??r.bytes.length;if(wire>budget)throw Error('MEDIA_SEEK_BUDGET');
   if(r.cacheStatus==='range_revalidated')revalidatedRanges++;
   if(!first){first=r;total=r.totalBytes;finalUrl=r.finalUrl;etag=strong(r.headers.etag)?r.headers.etag:null;logical-=hi-lo+1-r.bytes.length;prefixRep=cacheRepresentation(r.headers,true);prefixSafe=!!prefixRep&&!!etag&&r.status===206;cacheRep=cacheRepresentation(r.headers);cacheSafe=!!cacheRep&&!!etag;}
   else if(r.status!==206)throw Error('MEDIA_RANGE_MISMATCH');
   else {if(prefixSafe&&cacheRepresentation(r.headers,true)!==prefixRep)prefixSafe=false;if(cacheSafe&&cacheRepresentation(r.headers)!==cacheRep)cacheSafe=false;}
   return r.bytes
  };
  try{
   const prefix=await read(0,block-1);
   if(ext==='mp3'?(prefix.toString('ascii',0,3)!=='ID3'&&!(prefix[0]===255&&(prefix[1]&224)===224)):prefix.toString('ascii',4,8)!=='ftyp')throw Error('MEDIA_RANGE_UNSUPPORTED');
   const approximate=ext==='mp3'&&a.allowApproximateSeek===true&&mp3InfoHeader(prefix);
   const reusable=cacheSafe;
   const key=reusable?createHash('sha256').update(JSON.stringify([finalUrl,etag,total,cacheRep,a.startSeconds,a.durationSeconds,'seek-pcm16k-v1',ext,approximate])).digest('hex'):null;
   const sourceKey=reusable?createHash('sha256').update(JSON.stringify([finalUrl,etag,total,cacheRep,'sequential-pcm16k-v1'])).digest('hex'):null;
   const prefixKey=sourceKey&&prefixSafe&&ext==='mp3'&&!approximate&&total>budget?'prefix:'+createHash('sha256').update(JSON.stringify([sourceKey,prefixRep])).digest('hex'):null;
   prune();
   if(ext==='mp3')for(const [k,e] of cache)if(e.kind==='prefix'&&e.finalUrl===finalUrl&&k!==prefixKey)drop(k);
   const prior=prefixKey&&cache.get(prefixKey);
   if(prior&&!prior.bytes.subarray(0,prefix.length).equals(prefix)){
    drop(prefixKey);for(const [k,e] of cache)if(e.sourceKey===sourceKey)drop(k);
    throw Error('MEDIA_RANGE_VERSION')
   }
   const lo=Math.round(a.startSeconds*16000),hi=Math.round((a.startSeconds+a.durationSeconds)*16000);
   const witness=sourceKey&&ext==='mp3'&&!approximate?createHash('sha256').update(prefix).digest('hex'):null;
   if(witness&&[...cache.values()].some(e=>e.sourceKey===sourceKey&&e.witness!==witness)){
    if(prefixKey)drop(prefixKey);
    for(const [k,e] of cache)if(e.sourceKey===sourceKey)drop(k);
    throw Error('MEDIA_RANGE_VERSION');
   }
   if(Date.now()>=deadline)throw Error('MEDIA_SEEK_DEADLINE');
   const old=key&&cache.get(key);
   const output=(entry,pcm,contained=false)=>{const {sourceKey,startSample,endSample,witness,...v}=entry;return {...v,pcm,cacheHit:true,decodeMs:0,receivedBytes:wire,requests,revalidatedRanges,logicalBytes:logical,finalUrl,totalBytes:total,proxyRequests:0,...(contained?{containedIntervalReuse:true,duration:(hi-lo)/16000}:{})}};
   if(old){stats.cacheHits++;stats.completed++;return output(old,Buffer.from(old.pcm))}
   if(sourceKey&&ext==='mp3'&&!approximate){
    const exact=[...cache.values()].filter(e=>e.sourceKey===sourceKey&&e.route==='pinned_mp3_sequential_prefix_interval'&&e.witness===witness);
    const parent=exact.find(e=>e.startSample<=lo&&e.endSample>=hi);
    if(parent){stats.cacheHits++;stats.containedHits++;stats.completed++;return output(parent,pcmWav(parent.pcm.subarray(44+(lo-parent.startSample)*2,44+(hi-parent.startSample)*2)),true)}
    const joined=assembleIntervals(exact,lo,hi);
    if(joined){
     stats.cacheHits++;stats.assembledHits++;stats.assembledSamples+=hi-lo;stats.completed++;
     return {...output(joined.first,joined.pcm),duration:(hi-lo)/16000,assembledIntervalReuse:true,assembledParts:joined.parts};
    }
   }
   const initialMp3Index=ext==='mp3'&&!approximate&&total>budget&&first.status===206&&etag?mp3FrameIndex(prefix):null;
   let decoded,route;
   if(total<=budget){
    let b=prefix;
    if(b.length<total){
     if(first.status===206&&etag)b=Buffer.concat([prefix,await read(prefix.length,total-1)]);
     else if(ext==='mp3'&&total<=budget-wire&&total<=budget-logical&&Date.now()<deadline){
      const whole=await get(finalUrl,{timeoutMs:Math.max(1,Math.min(6000,deadline-Date.now())),fullMedia:true});
      if(whole.status>=400)throw Error('HTTP_'+whole.status);
      if(whole.status!==200||whole.finalUrl!==finalUrl||whole.bytes.length!==total||etag&&whole.headers.etag!==etag||!whole.bytes.subarray(0,prefix.length).equals(prefix))throw Error('MEDIA_RANGE_MISMATCH');
      if(cacheSafe&&cacheRepresentation(whole.headers)!==cacheRep)cacheSafe=false;
      wire+=whole.wireBytes??whole.bytes.length;logical+=whole.bytes.length;requests++;if(wire>budget)throw Error('MEDIA_SEEK_BUDGET');b=whole.bytes;
     }else throw Error('MEDIA_RANGE_UNSUPPORTED')
    }
    decoded=await decodeInterval(b,ext,a.startSeconds,a.durationSeconds,deadline,{cacheable:cacheSafe});route='bounded_local_decode_interval';
   }else if(ext==='mp3'&&!approximate&&first.status===206&&etag&&initialMp3Index){
    // Decode from the verified beginning; never infer an exact timestamp from
    // an approximate TOC entry. One second of lookahead covers codec delay.
    let parts=[prefix],len=prefix.length,ix=initialMp3Index,tail=prefix.subarray(ix.end);
    const goal=a.startSeconds+a.durationSeconds+1;
    let points=[{len,index:ix}];
    if(prior){
     const chosen=prior.points.find(p=>p.index.seconds>=goal)??prior.points.at(-1);
     if(chosen.len>len&&chosen.len<=budget){
      prefixReuseBytes=chosen.len-len;prefixSkippedRequests=Math.ceil(prefixReuseBytes/block);
      logical+=prefixReuseBytes;if(logical>budget)throw Error('MEDIA_SEEK_BUDGET');
      len=chosen.len;ix=chosen.index;const bytes=prior.bytes.subarray(0,len);parts=[bytes];tail=bytes.subarray(ix.end);
      points=prior.points.filter(p=>p.len<=len);
      stats.prefixHits++;stats.prefixReuseBytes+=prefixReuseBytes;stats.prefixSkippedRequests+=prefixSkippedRequests;
     }
    }
    while(ix.seconds<goal){
     if(len>=total||len>=budget)throw Error('MEDIA_SEEK_BUDGET');
     const b=await read(len,Math.min(len+block-1,total-1,budget-1));parts.push(b);len+=b.length;
     const next=appendMp3FrameIndex(ix,tail,b);if(!next)throw Error('MEDIA_MP3_FRAME_SEQUENCE_INVALID');
     ix=next.index;tail=next.tail;points.push({len,index:ix});
    }
    const merged=parts.length===1?parts[0]:Buffer.concat(parts,len);
    const t=performance.now(),pcm=await decodeSequential(merged.subarray(0,ix.end),a.startSeconds,a.durationSeconds,deadline);
    if(prefixKey&&prefixSafe&&len>prefix.length&&len+pcm.length+44<=budget){
     // Never keep a short subarray that pins a much larger backing buffer.
     const old=cache.get(prefixKey);
     if(!old||old.bytes.length<len)prefixRecord={key:prefixKey,kind:'prefix',bytes:merged,points,finalUrl,at:Date.now()};
    }
    decoded={pcm:pcmWav(pcm),duration:pcm.length/32000,decodeMs:Math.round(performance.now()-t),cacheHit:false};route='pinned_mp3_sequential_prefix_interval';
   }else{
    if(first.status!==206||!etag)throw Error('MEDIA_RANGE_UNSUPPORTED');
    blocks.set(0,prefix);
    const getBlock=async n=>{
     if(blocks.has(n))return blocks.get(n);
     if(pending.has(n))return pending.get(n);
     const p=read(n,Math.min(n+block-1,total-1)).then(b=>{blocks.set(n,b);return b});pending.set(n,p);
     try{return await p}finally{pending.delete(n)}
    };
    const token='/'+randomBytes(24).toString('hex');let port,active=0,problem=null;
    server=http.createServer(async(q,res)=>{
     const reject=(code)=>{res.writeHead(code,{'Connection':'close','Content-Length':'0'});res.end()};
     if(q.socket.remoteAddress!=='127.0.0.1'||q.headers.host!=='127.0.0.1:'+port||q.url!==token||!['GET','HEAD'].includes(q.method)||q.headers.authorization||q.headers.cookie)return reject(403);
     if(Date.now()>=deadline||++proxyRequests>80||active>=2)return reject(503);
     const m=/^bytes=(\d+)-(\d*)$/.exec(q.headers.range??'');
     if(!m&&q.method!=='HEAD')return reject(416);
     const lo=m?Number(m[1]):0,hi=m&&m[2]?Math.min(Number(m[2]),total-1):Math.min(lo+block-1,total-1);
     if(!Number.isSafeInteger(lo)||!Number.isSafeInteger(hi)||lo<0||lo>=total||hi<lo||hi-lo+1>4*block)return reject(416);
     if(q.method==='HEAD'){res.writeHead(200,{'Content-Length':total,'Accept-Ranges':'bytes','Content-Type':mime,'Cache-Control':'no-store'});return res.end()}
     active++;
     try{
      const parts=[];for(let n=Math.floor(lo/block)*block;n<=hi;n+=block){const b=await getBlock(n);if(res.destroyed)return;parts.push(b.subarray(Math.max(0,lo-n),Math.min(b.length,hi-n+1)))}
      const b=Buffer.concat(parts);if(b.length!==hi-lo+1)throw Error('MEDIA_RANGE_INCOMPLETE');
      res.writeHead(206,{'Content-Length':b.length,'Content-Range':'bytes '+lo+'-'+hi+'/'+total,'Accept-Ranges':'bytes','Content-Type':mime,'Cache-Control':'no-store'});res.end(b)
     }catch(e){problem=e;if(!res.headersSent&&!res.destroyed)reject(502);else res.destroy()}finally{active--}
    });
    server.requestTimeout=5000;server.headersTimeout=3000;server.keepAliveTimeout=1000;
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});port=server.address().port;
    const t=performance.now();let pcm;
    try{pcm=await decodeSeek('http://127.0.0.1:'+port+token,a.startSeconds,a.durationSeconds,deadline,ext,approximate)}catch(e){throw problem??e}
    if(problem)throw problem;
    decoded={pcm:pcmWav(pcm),duration:pcm.length/32000,decodeMs:Math.round(performance.now()-t),cacheHit:false};route=ext==='mp3'?(approximate?'pinned_mp3_approximate_seek_interval':'pinned_mp3_seek_interval'):'pinned_mp4_seek_interval';
   }
   const value={pcm:decoded.pcm,duration:decoded.duration,route,approximate:route==='pinned_mp3_approximate_seek_interval',decodeMs:decoded.decodeMs,cacheHit:decoded.cacheHit,at:Date.now()};
   if(prefixKey&&!prefixSafe)drop(prefixKey);
   if(prefixRecord&&prefixSafe){const {key:k,...entry}=prefixRecord;putCache(k,entry)}
   if(key&&cacheSafe){
    const stored={...value,pcm:Buffer.from(value.pcm)};
    if(route==='pinned_mp3_sequential_prefix_interval'){
     if(value.pcm.length!==44+(hi-lo)*2)throw Error('MEDIA_SEEK_SAMPLE_MISMATCH');
     Object.assign(stored,{sourceKey,witness,startSample:lo,endSample:hi});
    }
    putCache(key,stored);
   }
   stats.completed++;
   return {...value,receivedBytes:wire,requests,revalidatedRanges,logicalBytes:logical,prefixReuseBytes,prefixSkippedRequests,finalUrl,totalBytes:total,proxyRequests,elapsedMs:Math.round(performance.now()-begin)};
  }catch(e){stats.failed++;throw e}finally{if(server){server.closeAllConnections?.();await new Promise(r=>server.close(r))}await Promise.allSettled([...pending.values()])}
 })
}
