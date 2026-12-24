import {acquire,publicUrl} from './research-public.bundle.mjs';
const strong=s=>typeof s==='string'&&/^"[^"\r\n]{1,510}"$/.test(s);
const stats={calls:0,mp4:0,wav:0,wireBytes:0,fallbacks:0};
export const rangeStatus=()=>({...stats});
const u32=(b,p)=>b.readUInt32BE(p);
function box(b,p,total){
 if(p+8>b.length)return null;
 let size=u32(b,p),head=8;const type=b.toString('ascii',p+4,p+8);
 if(size===1){if(p+16>b.length)return null;size=Number(b.readBigUInt64BE(p+8));head=16}
 if(size===0)size=total-p;
 if(!Number.isSafeInteger(size)||size<head||p+size>total||!/^[\x20-\x7e]{4}$/.test(type))return null;
 return {type,size,head,start:p,end:p+size};
}
function children(b,lo,hi){
 const a=[];let p=lo;while(p<hi&&a.length<4096){const x=box(b,p,hi);if(!x||x.end>hi)throw Error('MP4_INVALID_BOX');a.push(x);p=x.end}
 if(p!==hi)throw Error('MP4_INVALID_BOX');return a;
}
function inner(b,x,type){return children(b,x.start+x.head,x.end).find(y=>y.type===type)}
function duration(b,x){
 const p=x.start+x.head,v=b[p],off=v===0?12:v===1?20:-1;
 if(off<0||p+off+(v===1?12:8)>x.end)throw Error('MP4_INVALID_DURATION');
 const scale=u32(b,p+off),d=v===0?u32(b,p+off+4):Number(b.readBigUInt64BE(p+off+4));
 if(!scale||!Number.isSafeInteger(d)||d===4294967295)throw Error('MP4_INVALID_DURATION');return d/scale;
}
export function parseMoov(b){
 const moov=box(b,0,b.length);if(moov?.type!=='moov'||moov.end!==b.length)throw Error('MP4_INVALID_MOOV');
 if(inner(b,moov,'mvex'))throw Error('MP4_FRAGMENTED');
 const mvhd=inner(b,moov,'mvhd');if(!mvhd)throw Error('MP4_NO_MVHD');
 const streams=[];
 for(const tr of children(b,moov.head,moov.end).filter(x=>x.type==='trak').slice(0,16)){
  const md=inner(b,tr,'mdia'),tk=inner(b,tr,'tkhd');if(!md||!tk)continue;
  const hd=inner(b,md,'hdlr'),mh=inner(b,md,'mdhd'),mi=inner(b,md,'minf'),st=mi&&inner(b,mi,'stbl'),sd=st&&inner(b,st,'stsd');
  if(!hd||!mh||!sd||hd.start+hd.head+12>hd.end||sd.start+sd.head+16>sd.end)continue;
  const handler=b.toString('ascii',hd.start+hd.head+8,hd.start+hd.head+12);
  const e=box(b,sd.start+sd.head+8,sd.end);if(!e)continue;
  const kind=handler==='vide'?'video':handler==='soun'?'audio':handler==='text'||handler==='sbtl'||handler==='subt'?'subtitle':null;if(!kind)continue;
  let codec=({avc1:'h264',avc3:'h264',hvc1:'hevc',hev1:'hevc',av01:'av1',vp09:'vp9',mp4a:'mp4a',Opus:'opus'})[e.type]??e.type;
  if(e.type==='mp4a'&&e.start+e.head+28<=e.end&&b.readUInt16BE(e.start+e.head+8)===0){
   // Parse ES_Descriptor -> DecoderConfigDescriptor -> DecoderSpecificInfo.
   try{
    const es=children(b,e.start+e.head+28,e.end).find(q=>q.type==='esds');
    const desc=(pos,end)=>{if(pos+2>end)throw Error('esds');const tag=b[pos++];let n=0,k=0,v;do{if(pos>=end||k++>=4)throw Error('esds');v=b[pos++];n=n*128+(v&127)}while(v&128);if(pos+n>end)throw Error('esds');return {tag,start:pos,end:pos+n}};
    if(es){const root=desc(es.start+es.head+4,es.end);if(root.tag===3&&root.end-root.start>=3){const f=b[root.start+2];let pos=root.start+3;if(f&128)pos+=2;if(f&64)pos+=1+b[pos];if(f&32)pos+=2;const dc=desc(pos,root.end);if(dc.tag===4&&dc.end-dc.start>=13){const ot=b[dc.start];if([0x66,0x67,0x68].includes(ot))codec='aac';else if(ot===0x40){const si=desc(dc.start+13,dc.end);if(si.tag===5&&si.end>si.start&&[1,2,3,4,5,6,17,19,20,23,29].includes(b[si.start]>>3))codec='aac'}}}}
   }catch{}
  }
  const s={index:streams.length,codec_type:kind,codec_name:codec,sampleEntry:e.type,duration:duration(b,mh)};
  if(kind==='video'&&e.start+e.head+28<=e.end){s.width=b.readUInt16BE(e.start+e.head+24);s.height=b.readUInt16BE(e.start+e.head+26);
   const ts=inner(b,st,'stts'),p=ts&&ts.start+ts.head; if(ts&&p+8<=ts.end){const n=u32(b,p+4);if(n>0&&n<=65536&&p+8+n*8<=ts.end){let count=0,ticks=0;for(let i=0;i<n;i++){const c=u32(b,p+8+i*8),d=u32(b,p+12+i*8);count+=c;ticks+=c*d}const m=mh.start+mh.head,scale=u32(b,m+(b[m]===0?12:20));if(Number.isSafeInteger(count)&&Number.isSafeInteger(ticks)&&ticks>0&&scale>0)s.avg_frame_rate=count*scale/ticks;}}
  }
  if(kind==='audio'&&e.start+e.head+28<=e.end){s.channels=b.readUInt16BE(e.start+e.head+16);s.sample_rate=b.readUInt32BE(e.start+e.head+24)/65536}
  streams.push(s);
 }
 if(!streams.length)throw Error('MP4_NO_STREAMS');
 return {kind:streams.some(x=>x.codec_type==='video')?'video':'audio',media:{format:'iso-bmff',duration_seconds:duration(b,mvhd),streams},coverage:{metadataOnly:true,containerHeadersOnly:true,limitations:'Sample-entry codec/dimensions; no decoded samples, rotation or edit-list adjustment'}};
}
export function wavLayout(b,total){
 if(b.length<44||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE')return null;
 let fmt,dat;for(let p=12;p+8<=b.length;){const id=b.toString('ascii',p,p+4),n=b.readUInt32LE(p+4),o=p+8;
 if(id==='fmt '&&n>=16&&n<=128&&o+n<=b.length){let code=b.readUInt16LE(o);if(code===65534&&n>=40&&b.subarray(o+28,o+40).toString('hex')==='00001000800000aa00389b71')code=b.readUInt32LE(o+24);
 fmt={code,channels:b.readUInt16LE(o+2),rate:b.readUInt32LE(o+4),byteRate:b.readUInt32LE(o+8),align:b.readUInt16LE(o+12),bits:b.readUInt16LE(o+14),raw:b.subarray(o,o+n)};}
 if(id==='data'){dat={offset:o,size:n};break}p=o+n+(n&1)}
 if(!fmt||!dat||fmt.code!==1||![8,16,24,32].includes(fmt.bits)||fmt.channels<1||fmt.channels>8||fmt.rate<8000||fmt.rate>192000||fmt.align!==fmt.channels*fmt.bits/8||fmt.byteRate!==fmt.align*fmt.rate||dat.size%fmt.align||dat.offset+dat.size>total)return null;
 return {...fmt,...dat};
}
function makeWav(f,data){const h=Buffer.alloc(44);h.write('RIFF');h.writeUInt32LE(36+data.length+(data.length&1),4);h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(f.channels,22);h.writeUInt32LE(f.rate,24);h.writeUInt32LE(f.byteRate,28);h.writeUInt16LE(f.align,32);h.writeUInt16LE(f.bits,34);h.write('data',36);h.writeUInt32LE(data.length,40);return Buffer.concat([h,data,...(data.length&1?[Buffer.alloc(1)]:[])])}
export async function inspectRange(a,{get=acquire}={}){
 const url=new URL(a.url);if(!publicUrl(a.url)||url.protocol!=='https:'||url.search||url.hash)return null;
 const isMp4=/\.(mp4|m4a)$/i.test(url.pathname),isWav=/\.wav$/i.test(url.pathname);
 if(!(isMp4&&a.mode==='metadata'||isWav&&a.mode==='transcript'&&a.startSeconds!==undefined))return null;
 stats.calls++;let wire=0,requests=0,revalidatedRanges=0,first,etag,finalUrl,total;
 const deadline=Date.now()+12000;
 async function read(start,end){
  if(++requests>8||end-start+1>4194304-wire)throw Error('MEDIA_RANGE_BUDGET');
  const r=await get(finalUrl??a.url,{timeoutMs:Math.max(1,deadline-Date.now()),rangeSpec:{start,end,...(etag?{etag}:{})}});
  if(r.status>=400)throw Error('HTTP_'+r.status);
  if(![200,206].includes(r.status)||!Number.isSafeInteger(r.totalBytes)||r.rangeStart!==start||r.finalUrl!== (finalUrl??r.finalUrl)||total!==undefined&&total!==r.totalBytes)throw Error('MEDIA_RANGE_MISMATCH');
  if(r.cacheStatus==="range_revalidated")revalidatedRanges++;wire+=r.wireBytes??r.bytes.length;stats.wireBytes+=r.wireBytes??r.bytes.length;
  if(wire>4194304)throw Error('MEDIA_RANGE_BUDGET');
  if(!first){first=r;total=r.totalBytes;finalUrl=r.finalUrl;etag=strong(r.headers.etag)?r.headers.etag:undefined}
  else if(!etag||r.headers.etag!==etag)throw Error('MEDIA_RANGE_VERSION');
  return r.bytes;
 }
 try{
  const b=await read(0,65535);
  if(isWav){
   const f=wavLayout(b,total);if(!f)throw Error('WAV_RANGE_UNSUPPORTED');
   const start=Math.floor(a.startSeconds*f.rate),end=Math.min(f.size/f.align,Math.ceil((a.startSeconds+a.durationSeconds)*f.rate));
   if(start>=end)throw Error('MEDIA_INTERVAL_EMPTY');
   const lo=f.offset+start*f.align,hi=f.offset+end*f.align;
   if(hi-lo>4194304-65536-44)throw Error('MEDIA_RANGE_BUDGET');
   const data=hi<=b.length?b.subarray(lo,hi):lo<b.length?Buffer.concat([b.subarray(lo),await read(b.length,hi-1)]):await read(lo,hi-1);
   if(data.length!==hi-lo)throw Error('MEDIA_RANGE_INCOMPLETE');
   stats.wav++;return {bytes:makeWav(f,data),mime:'audio/wav',route:'pinned_wav_interval',startSeconds:start/f.rate,endSeconds:end/f.rate,totalBytes:total,receivedBytes:wire,requests,revalidatedRanges,finalUrl};
  }
  if(b.toString('ascii',4,8)!=='ftyp')throw Error('MP4_RANGE_UNSUPPORTED');
  let pos=0;
  for(let i=0;i<32&&pos<total;i++){
   const h=pos+16<=b.length?b.subarray(pos):await read(pos,Math.min(total-1,pos+15));
   const x=box(h,0,total-pos);if(!x)throw Error('MP4_INVALID_BOX');
   if(x.type==='moov'){
    if(x.size>1048576)throw Error('MP4_MOOV_LIMIT');
    const m=pos+x.size<=b.length?b.subarray(pos,pos+x.size):await read(pos,pos+x.size-1);
    const meta=parseMoov(m);stats.mp4++;
    return {...meta,route:'pinned_mp4_moov',fileBytes:total,receivedBytes:wire,requests,revalidatedRanges,finalUrl,bodyDownloaded:!first.prefixOnly};
   }
   pos+=x.size;
  }
  throw Error('MP4_NO_MOOV');
 }catch(e){stats.fallbacks++;if(/^HTTP_(401|403|404|412|429)$|(?:POLICY_DENIED|REDIRECT_DOWNGRADE)|MEDIA_TRANSFER_BUDGET|MEDIA_RANGE_VERSION|MEDIA_RANGE_MISMATCH|MEDIA_INTERVAL_EMPTY/.test(e.message)||a.startSeconds!==undefined||total>4194304)throw e;return null;}
}
