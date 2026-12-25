// Anonymous public HTML only. Never serve a cached body without a fresh 304.
const ALLOWED_VARY=new Set(['accept','accept-encoding','user-agent','origin']);
const SAFE_MEDIA_CACHE_PARAMS=new Set(['name','format','fm','w','h','width','height','q','quality','fit','auto','dpr','crop','size']);
function cacheableMediaSearch(u){
 if(!u.search)return true;
 const es=[...u.searchParams.entries()];
 if(!es.length||es.length>4)return false;
 const seen=new Set();
 for(const [k,v] of es){const lk=k.toLowerCase();if(!SAFE_MEDIA_CACHE_PARAMS.has(lk)||seen.has(lk)||!/^[a-z0-9_.,:-]{1,32}$/i.test(v))return false;seen.add(lk);}
 return true;
}
const header=(h,k)=>typeof h?.[k]==='string'?h[k].trim():'';
function allowed(h,media=false){
 if(['cache-control','vary','content-type','etag','last-modified'].some(k=>h[k]!==undefined&&typeof h[k]!=='string'))return false; const cc=header(h,'cache-control');
 if(/(?:^|,)\s*(?:no-store|private)\b/i.test(cc)||h['set-cookie']!==undefined)return false;
 // RFC 9111: HTML without explicit Cache-Control or with bare no-cache is safe strictly for conditional 304 revalidation (never served without a fresh 304).
 if(!media&&cc&&!/(?:^|,)\s*(?:public(?:\s*,|$)|(?:s-)?max-age\s*=|no-cache(?:\s*,|$)|must-revalidate(?:\s*,|$))/i.test(cc))return false;
 if(media&&!/(?:^|,)\s*(?:public(?:\s*,|$)|(?:s-)?max-age\s*=)/i.test(cc))return false;
 const vary=header(h,'vary').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean);
 return vary.every(x=>ALLOWED_VARY.has(x))&&(media?/^(?:image\/(?:png|jpeg|webp|gif)|video\/(?:mp4|webm)|audio\/(?:mpeg|wav|x-wav|ogg|mp4|webm)|text\/vtt|application\/(?:pdf|x-subrip))(?:\s*;|$)/i:/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i).test(header(h,'content-type'));
}
const validTag=tag=>typeof tag==='string'&&tag.length<=512&&/^(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/.test(tag);
const sameTag=(a,b)=>validTag(a)&&validTag(b)&&a.replace(/^W\//,'')===b.replace(/^W\//,'');
function validators(h){
 const tag=header(h,'etag'),modified=header(h,'last-modified');
 if(validTag(tag))return {'If-None-Match':tag};
 if(modified.length<=80&&modified&&Number.isFinite(Date.parse(modified)))return {'If-Modified-Since':modified};
 return null;
}
const safeHeaders=h=>Object.fromEntries(['cache-control','vary','content-type','content-encoding','etag','last-modified','date','expires','content-location'].filter(k=>typeof h[k]==='string').map(k=>[k,h[k]]));
export class RevalidationCache{
 constructor({maxEntries=128,maxBytes=32*1024*1024,ttlMs=600000,media=false}={}){this.media=media;this.maxEntries=maxEntries;this.maxBytes=maxBytes;this.ttlMs=ttlMs;this.entries=new Map();this.bytes=0;this.requests=0;this.conditional=0;this.notModified=0;this.savedWireEstimate=0;this.misses=0;this.evicted=0;this.invalid304=0;this.bypasses=0;this.expiry=null;}
 remove(k){const e=this.entries.get(k);if(e){this.bytes-=e.bytes.length;this.entries.delete(k);}}
 schedule(){clearTimeout(this.expiry);this.expiry=null;if(this.entries.size){const due=Math.min(...[...this.entries.values()].map(x=>x.time+this.ttlMs));this.expiry=setTimeout(()=>{this.prune();this.schedule();},Math.max(1,due-Date.now()));this.expiry.unref?.();}}
 close(){clearTimeout(this.expiry);this.expiry=null;this.entries.clear();this.bytes=0;}
 prune(now=Date.now()){for(const [k,e] of this.entries)if(now-e.time>=this.ttlMs){this.remove(k);this.evicted++;}}
 status(){this.prune();return {entries:this.entries.size,bytes:this.bytes,maxEntries:this.maxEntries,maxBytes:this.maxBytes,ttlMs:this.ttlMs,requests:this.requests,conditional:this.conditional,notModified:this.notModified,savedWireEstimate:this.savedWireEstimate,misses:this.misses,evicted:this.evicted,invalid304:this.invalid304,bypasses:this.bypasses};}
 store(k,r){this.remove(k);const isImg=/^image\//i.test(header(r.headers,'content-type'));if(r.status!==200||!allowed(r.headers,this.media)||!validators(r.headers)||this.media&&!isImg&&!/^"[^"]+"$/.test(header(r.headers,'etag'))||!Buffer.isBuffer(r.bytes)||!r.bytes.length||r.bytes.length>this.maxBytes)return;
 while(this.entries.size&&(this.entries.size>=this.maxEntries||this.bytes+r.bytes.length>this.maxBytes)){this.remove(this.entries.keys().next().value);this.evicted++;}
 this.entries.set(k,{headers:safeHeaders(r.headers),bytes:Buffer.from(r.bytes),wire:r.wireBytes??r.bytes.length,time:Date.now()});this.bytes+=r.bytes.length;this.schedule();}
 async run(url,deadline,transport,{bypass=false}={}){
  this.requests++;this.prune();const keyUrl=new URL(url);keyUrl.hash='';const k=keyUrl.href;
  // Avoid persisting arbitrary URL query variants and non-HTTPS documents (allow safe 14-param CDN image queries on mediaCache).
  const parsedK=new URL(k);
  const queryBlocked=this.media?!cacheableMediaSearch(parsedK):!!parsedK.search;
  if(bypass||queryBlocked||!k.startsWith('https:')){this.bypasses++;if(bypass){this.remove(k);return transport(url,deadline,{'Cache-Control':'no-cache'});}return transport(url,deadline,{});}
  const old=this.entries.get(k),v=old&&validators(old.headers);if(v)this.conditional++;else this.misses++;
  let r=await transport(url,deadline,v?{...v,'Cache-Control':'no-cache'}:{});
  if(r.status===304){
   const h={...old?.headers,...safeHeaders(r.headers)};
   const tag=header(r.headers,'etag'),lm=header(r.headers,'last-modified');
   const conflict=!old||!v||(this.media&&tag&&(!validTag(tag)||tag.startsWith('W/')||tag!==v['If-None-Match']))||!allowed({...h,...(r.headers['set-cookie']!==undefined?{'set-cookie':r.headers['set-cookie']}:{})},this.media)||(v['If-None-Match']&&tag&&!sameTag(tag,v['If-None-Match']))||(v['If-Modified-Since']&&lm&&lm!==v['If-Modified-Since'])||header(h,'content-type')!==header(old?.headers,'content-type')||header(h,'content-encoding')!==header(old?.headers,'content-encoding');
   if(conflict){this.invalid304++;this.remove(k);if(Date.now()>=deadline)throw Error('FETCH_TIMEOUT');r=await transport(url,deadline,{'Cache-Control':'no-cache'});if(r.status===304)throw Error('UNEXPECTED_304');}
   else{
    // Weak comparison is valid for If-None-Match, not a proof of byte identity with a new 200 response.
    if(v['If-None-Match']){if(v['If-None-Match'].startsWith('W/')||tag.startsWith('W/'))h.etag='W/'+v['If-None-Match'].replace(/^W\//,'');else h.etag=v['If-None-Match'];}else delete h.etag;
    this.notModified++;this.savedWireEstimate+=old.wire;
    const out={status:200,headers:h,bytes:Buffer.from(old.bytes),wireBytes:0,contentEncoding:header(h,'content-encoding')||'identity',cacheStatus:'revalidated',originalWireBytes:old.wire};
    // Do not overwrite a newer representation installed by a concurrent request.
    if(this.entries.get(k)===old){this.remove(k);this.entries.set(k,{...old,headers:h,time:Date.now()});this.bytes+=old.bytes.length;this.schedule();}
    return out;
   }
  }
  // A failed or non-cacheable response is never replaced with old content.
  this.store(k,r);return {...r,cacheStatus:'network'};
 }
}
export const publicCache=new RevalidationCache();
export const mediaCache=new RevalidationCache({media:true,maxEntries:8,maxBytes:8*1024*1024,ttlMs:120000});
function allowedRange(h,u){
 // This cache is reachable only through the fixed anonymous pinned GET transport.
 // Authorization is never sent; its absent variant is constant. No cookie variation.
 if(typeof h.vary==='string')h={...h,vary:h.vary.split(',').filter(x=>x.trim().toLowerCase()!=='authorization').join(',')};
 const mime=header(h,'content-type').split(';')[0].trim().toLowerCase();
 if(/\.mp3$/i.test(u.pathname)&&mime==='application/octet-stream')return allowed({...h,'content-type':'audio/mpeg'},true);
  if(/\.(wav|mp4|m4a)$/i.test(u.pathname)&&['application/octet-stream','audio/wave','audio/vnd.wave'].includes(mime))
  return allowed({...h,'content-type':'audio/wav'},true);
 return allowed(h,true);
}
export class RangeRevalidationCache {
 constructor({maxEntries=12,maxBytes=4194304,ttlMs=120000}={}){this.maxEntries=maxEntries;this.maxBytes=maxBytes;this.ttlMs=ttlMs;this.entries=new Map();this.bytes=0;this.requests=0;this.conditional=0;this.notModified=0;this.savedWireEstimate=0;this.invalid304=0;this.expiry=null;}
 remove(k){const e=this.entries.get(k);if(e){this.bytes-=e.bytes.length;this.entries.delete(k)}}
 prune(){for(const [k,e] of this.entries)if(Date.now()-e.time>=this.ttlMs)this.remove(k)}
 schedule(){clearTimeout(this.expiry);if(this.entries.size){this.expiry=setTimeout(()=>{this.prune();this.schedule()},Math.max(1,Math.min(...[...this.entries.values()].map(e=>e.time+this.ttlMs-Date.now()))));this.expiry.unref?.()}}
 close(){clearTimeout(this.expiry);this.entries.clear();this.bytes=0}
 status(){this.prune();return {entries:this.entries.size,bytes:this.bytes,maxBytes:this.maxBytes,ttlMs:this.ttlMs,requests:this.requests,conditional:this.conditional,notModified:this.notModified,savedWireEstimate:this.savedWireEstimate,invalid304:this.invalid304}}
 async run(url,deadline,s,transport,{bypass=false}={}){
  this.requests++;this.prune();
  const u=new URL(url),key=JSON.stringify([u.href,s.start,s.end]);
  const headers={'Range':'bytes='+s.start+'-'+s.end,'Accept-Encoding':'identity',...(s.etag?{'If-Match':s.etag}:{})};
  if(u.protocol!=='https:'||u.search||u.hash||bypass){if(bypass)this.remove(key);return transport(headers)}
  const old=this.entries.get(key),v=old&&(!s.etag||old.headers.etag===s.etag)?old:null;
  if(v)this.conditional++;
  let r=await transport(v?{...headers,'If-None-Match':v.headers.etag,'Cache-Control':'no-cache'}:headers);
  if(r.status===304){
   const h={...v?.headers,...safeHeaders(r.headers)};
   if(!v||header(r.headers,'etag')!==v.headers.etag||!allowedRange({...h,...(r.headers['set-cookie']!==undefined?{'set-cookie':r.headers['set-cookie']}:{})},u)||header(h,'content-type')!==header(v.headers,'content-type')||header(h,'content-encoding')!==header(v.headers,'content-encoding')||r.headers['content-range']!==undefined&&r.headers['content-range']!==v.headers['content-range']){
    this.invalid304++;if(this.entries.get(key)===old)this.remove(key);
    if(Date.now()>=deadline)throw Error('FETCH_TIMEOUT');
    r=await transport({...headers,'Cache-Control':'no-cache'});if(r.status===304)throw Error('UNEXPECTED_304');
   }else{
    this.notModified++;this.savedWireEstimate+=v.bytes.length;
    if(this.entries.get(key)===v){v.time=Date.now();this.schedule()}
    return {status:206,headers:h,bytes:Buffer.from(v.bytes),wireBytes:0,rangeStart:v.rangeStart,totalBytes:v.totalBytes,prefixOnly:v.prefixOnly,cacheStatus:'range_revalidated'};
   }
  }
  if(this.entries.get(key)===old)this.remove(key);
  const tag=header(r.headers,'etag');
  // Never cache a truncated 200 or a private representation. Transport validates Content-Range.
  if(r.status===206&&allowedRange(r.headers,u)&&validTag(tag)&&!tag.startsWith('W/')&&(!s.etag||tag===s.etag)&&Buffer.isBuffer(r.bytes)&&r.bytes.length>0&&r.bytes.length<=this.maxBytes&&r.rangeStart===s.start&&Number.isSafeInteger(r.totalBytes)&&r.bytes.length===Math.min(s.end+1,r.totalBytes)-s.start){
   while(this.entries.size&&(this.entries.size>=this.maxEntries||this.bytes+r.bytes.length>this.maxBytes))this.remove(this.entries.keys().next().value);
   // Another concurrent request may have installed a newer entry; do not replace it.
   if(!this.entries.has(key)){this.entries.set(key,{headers:{...safeHeaders(r.headers),'content-range':r.headers['content-range']},bytes:Buffer.from(r.bytes),rangeStart:r.rangeStart,totalBytes:r.totalBytes,prefixOnly:r.prefixOnly,time:Date.now()});this.bytes+=r.bytes.length;this.schedule()}
  }
  return {...r,cacheStatus:'range_network'};
 }
}
export const rangeCache=new RangeRevalidationCache();
