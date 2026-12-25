import {evidenceExcerpt,queryTerms} from './evidence-excerpt.mjs';
import {createHash} from 'node:crypto';
import {cloudAllowed} from './cloud-policy.mjs';
import {chooseCloud,cloudReadBatch,cloudFallbackAllowed,recordCloudFallback,cloudStatus} from './cloud-dispatch.mjs';
import {publicCache} from './public-revalidation.mjs';
import {publicUrl,publicResearch} from './research-public.bundle.mjs';
import {youtubeVideoId,fetchYouTubePublic} from './youtube-comments.mjs';
import {refreshAdaptive,observeRead,adaptiveStatus} from './adaptive-concurrency.mjs';
import {tryArchiveFallback} from './web-archive-server.mjs';
const sha=s=>createHash('sha256').update(s).digest('hex');
const norm=s=>String(s??'').normalize('NFKC').toLowerCase();
const match=(s,a)=>norm(s).includes(norm(a));
const props={entries:{type:'array',minItems:1,maxItems:12,items:{type:'object',additionalProperties:false,required:['url'],properties:{url:{type:'string',maxLength:4096},anchor:{type:'string',minLength:1,maxLength:200},anchors:{type:'array',minItems:1,maxItems:6,items:{type:'string',minLength:1,maxLength:200}},question:{type:'string',minLength:1,maxLength:500,description:'Local lexical evidence prioritization; never sent to a cloud executor.'},knownHash:{type:'string',pattern:'^[0-9a-f]{64}$'},offset:{type:'integer',minimum:0,maximum:500000,description:'Char offset for verbatim pagination of long docs (pass nextOffset from prior response).'},matchMode:{type:'string',enum:['excerpt','section','slice'],description:'excerpt=BM25 snippets (default), section=contiguous block around first anchor/query match filling maxChars, slice=verbatim chunk starting at offset.'}}}},maxChars:{type:'integer',minimum:256,maximum:24000,default:3000},totalChars:{type:'integer',minimum:1024,maximum:48000,default:12000},timeoutMs:{type:'integer',minimum:1000,maximum:45000,default:25000},focus:{type:'boolean',default:true},bypassCache:{type:'boolean',default:false},archiveFallback:{type:'boolean',default:false,description:'When true, automatically recover dead/404/410/unreachable public URLs from public web archives (Arquivo.pt / Wayback).'},outputMode:{type:'string',enum:['full','compact'],default:'full',description:'Compact omits repeated internal timing and token-estimate diagnostics while preserving source text, checks, source URLs, hashes, missing facts and all provenance. Full is the legacy response.'}};
export const efficientSchema={name:'research_efficient_read',description:'Read 1-12 explicit public URLs anonymously in one call (HTML text, bounded PDF text, image/audio/video MIME metadata, and YouTube watch/youtu.be full bundle: metadata, description, chapters, storyboard URL, timestamped captions/transcript and top comments — no tab needed). Supports offset & matchMode (excerpt|section|slice) to read/paginate long docs losslessly, plus anchorPositions when truncated. Deduplicates, caches, checks literal anchors. No login/rendered browsing.',inputSchema:{type:'object',additionalProperties:false,required:['entries'],properties:props}};
export function validateEfficient(a){
 if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!Object.hasOwn(props,k)))throw Error('Invalid options');
 if(!Array.isArray(a.entries)||a.entries.length<1||a.entries.length>12)throw Error('1-12 entries required');
 for(const e of a.entries){
  if(!e||typeof e!=='object'||Array.isArray(e)||Object.keys(e).some(k=>!['url','anchor','anchors','question','knownHash','offset','matchMode'].includes(k))||!publicUrl(e.url))throw Error('Invalid public URL or entry');
  if(e.anchor!==undefined&&(typeof e.anchor!=='string'||!e.anchor.trim()||e.anchor.length>200))throw Error('Invalid anchor');
  if(e.anchors!==undefined&&(!Array.isArray(e.anchors)||e.anchors.length<1||e.anchors.length>6||e.anchors.some(x=>typeof x!=='string'||!x.trim()||x.length>200)))throw Error('Invalid anchors');
  if(e.question!==undefined&&(typeof e.question!=='string'||!e.question.trim()||e.question.length>500))throw Error('Invalid question');
  if(e.knownHash!==undefined&&(typeof e.knownHash!=='string'||!/^[0-9a-f]{64}$/.test(e.knownHash)))throw Error('Invalid knownHash');
  if(e.offset!==undefined&&(!Number.isInteger(e.offset)||e.offset<0||e.offset>500000))throw Error('Invalid offset');
  if(e.matchMode!==undefined&&!['excerpt','section','slice'].includes(e.matchMode))throw Error('Invalid matchMode');
 }
 for(const k of ['maxChars','totalChars','timeoutMs'])if(a[k]!==undefined&&(!Number.isInteger(a[k])||a[k]<props[k].minimum||a[k]>props[k].maximum))throw Error('Invalid '+k);
 for(const k of ['focus','bypassCache','archiveFallback'])if(a[k]!==undefined&&typeof a[k]!=='boolean')throw Error('Invalid '+k);
 if(a.outputMode!==undefined&&!['full','compact'].includes(a.outputMode))throw Error('Invalid outputMode');
 return a;
}
const inflight=new Map();
const stats={calls:0,entries:0,unique:0,coalesced:0,sourceChars:0,returnedChars:0,unchanged:0,wideFallback:0,failed:0,cloudRows:0,cloudFallbacks:0};
export function efficientStatus(){return {...stats,inflight:inflight.size,adaptive:adaptiveStatus(),cloud:cloudStatus()};}
async function shared(url,anchors,timeout,bypass,get){
 // Anonymous no-query URLs only. No credentialed or cross-mode reuse.
 const key=!bypass&&!new URL(url).search?JSON.stringify([url,[...anchors].sort()]):null;
 if(key&&inflight.has(key)){
  const entry=inflight.get(key);
  if(entry.timeout>=timeout){
   stats.coalesced++;
   if(entry.timeout===timeout)return entry.job;
   let t;
   return Promise.race([entry.job,new Promise((_,rej)=>{t=setTimeout(()=>rej(Error('READ_DEADLINE')),Math.max(1,timeout))})]).finally(()=>clearTimeout(t));
  }
 }
 const job=Promise.resolve().then(()=>get({url},{timeoutMs:timeout,bypassCache:bypass,anchors,media:true}));
 if(key&&inflight.size<32&&!inflight.has(key)){
  const entry={job,timeout};
  inflight.set(key,entry);
  try{return await job}finally{if(inflight.get(key)===entry)inflight.delete(key)}
 }
 return job;
}
function intactSlice(s,start,end){
 let a=Math.max(0,Math.min(s.length,Math.floor(start))),b=Math.max(a,Math.min(s.length,Math.floor(end)));
 if(a>0&&/[\uDC00-\uDFFF]/.test(s[a]))a++;
 if(b<s.length&&/[\uD800-\uDBFF]/.test(s[b-1]))b--;
 return {text:s.slice(a,b),start:a,end:b};
}
function findAnchorPositions(source,anchors){
 const low=String(source??'').toLowerCase(),out={};
 for(const a of anchors){
  const q=String(a??'').toLowerCase();if(!q)continue;
  const pos=[];let at=0;
  while(pos.length<6&&(at=low.indexOf(q,at))>=0){pos.push(at);at+=Math.max(1,q.length);}
  if(pos.length)out[a]=pos;
 }
 return Object.keys(out).length?out:null;
}
function contiguousSection(source,anchors,question,cap,offset=0){
 const s=String(source??''),low=s.toLowerCase(),from=Math.max(0,Math.min(s.length,offset));
 let hit=-1;
 for(const a of anchors){const at=low.indexOf(String(a).toLowerCase(),from);if(at>=0&&(hit<0||at<hit))hit=at;}
 if(hit<0&&question){
  for(const t of queryTerms(question)){const at=low.indexOf(t.toLowerCase(),from);if(at>=0&&(hit<0||at<hit))hit=at;}
 }
 if(hit<0){
  const sl=intactSlice(s,from,from+cap);
  return {...sl,matched:false,hasMore:sl.end<s.length,nextOffset:sl.end<s.length?sl.end:null};
 }
 const lead=Math.min(500,Math.floor(cap*0.18));
 const searchFrom=Math.max(from,hit-lead);
 let start=searchFrom;
 const windowHead=s.slice(searchFrom,hit);
 const headingBreak=windowHead.lastIndexOf('\n#');
 const paraBreak=windowHead.lastIndexOf('\n\n');
 const lineBreak=windowHead.lastIndexOf('\n');
 if(headingBreak>=0)start=searchFrom+headingBreak+1;
 else if(paraBreak>=0)start=searchFrom+paraBreak+2;
 else if(lineBreak>=0)start=searchFrom+lineBreak+1;
 const sl=intactSlice(s,start,start+cap);
 return {...sl,matched:true,hasMore:sl.end<s.length,nextOffset:sl.end<s.length?sl.end:null};
}
function snippet(s,anchors,n,focus){
 if(focus&&anchors.length&&s.length>n&&n>=1024){
  // maxChars is a ceiling; keep a coherent focused excerpt and reserve output for other sources.
  n=Math.max(768,Math.floor(n*.8));
 }
 if(s.length<=n||!focus||!anchors.length)return s.slice(0,n);
 // Prefer exact literal (case-insensitive) offset; Unicode normalized matches can differ in length.
 const lower=s.toLowerCase();
 const positions=[...new Set(anchors.map(a=>lower.indexOf(a.toLowerCase())).filter(i=>i>=0))].sort((a,b)=>a-b);
 if(positions.length>1&&positions.at(-1)-positions[0]>n*.55&&n>=positions.length*160){
  const sep='\n[… omitted …]\n',each=Math.floor((n-(positions.length-1)*sep.length)/positions.length),windows=[];
  for(const at of positions){
   const l=Math.max(0,Math.min(s.length-each,at-Math.floor(each*.25))),h=Math.min(s.length,l+each);
   const prev=windows.at(-1);if(prev&&l<=prev[1])prev[1]=Math.max(prev[1],h);else windows.push([l,h]);
  }
  return windows.map(([l,h])=>s.slice(l,h)).join(sep).slice(0,n);
 }
 const i=positions[0];
 if(i===undefined)return s.slice(0,n);
 const start=Math.max(0,Math.min(s.length-n,i-Math.floor(n*.25)));
 const raw=s.slice(start,start+n);const last=Math.max(raw.lastIndexOf('\n'),raw.lastIndexOf('。')+1,raw.lastIndexOf('. ')+1);
 return last>=Math.floor(n*.9)&&last>i-start?raw.slice(0,last):raw;
}
// Bounded water filling: reserve a small floor for each available source, then
// distribute the remaining character budget by explicit evidence demand.
// Failed, unchanged and metadata-only rows do not consume the text allowance.
export function allocateEvidenceBudgets(demand, total){
 const caps=demand.map(()=>0);let left=total;
 const floor=Math.min(256,Math.floor(total/Math.max(1,demand.filter(x=>x.max>0).length)));
 for(let i=0;i<demand.length;i++){caps[i]=Math.min(floor,demand[i].max);left-=caps[i]}
 while(left>0){
  const active=demand.map((x,i)=>({i,room:x.max-caps[i],weight:x.weight})).filter(x=>x.room>0);
  if(!active.length)break;
  const sum=active.reduce((n,x)=>n+x.weight,0),round=left;
  for(const x of active){const n=Math.min(left,x.room,Math.max(1,Math.floor(round*x.weight/sum)));caps[x.i]+=n;left-=n;if(!left)break}
 }
 return caps;
}
const questionOf=j=>[...new Set(j.entries.map(x=>x.question).filter(Boolean))].join(' ').slice(0,1000);
// Numeric anchors in a time-amount question must co-occur with time units,
 // not merely appear in an unrelated cost, year, identifier or population count.
export function missingTimeQuantities(source,anchors,question){
 if(!/\b(?:weekly|daily|monthly|minutes?|hours?|days?|duration|time per|per week|per day)\b|週|日間|時間|分間|所要時間/i.test(norm(question)))return [];
 const ns=norm(source),numbers=anchors.map(norm).filter(x=>/^\d+(?:\.\d+)?$/.test(x));
 return numbers.filter(n=>{const safe=n.replace('.','\\.');return !new RegExp('(?<![0-9.])'+safe+'(?![0-9.])(?:\\s*(?:[–—−-]|to|～|〜)\\s*\\d+(?:\\.\\d+)?)?\\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|分|時間|日|週)','i').test(ns)&&!new RegExp('(?<![0-9.])\\d+(?:\\.\\d+)?\\s*(?:[–—−-]|to|～|〜)\\s*'+safe+'(?![0-9.])\\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|分|時間|日|週)','i').test(ns)});
}
export function relatedEvidence(p,anchors,question,missing=[]){
 const terms=queryTerms(question),wanted=[...new Set(anchors.map(norm))],need=missing.map(norm);
 const words=s=>new Set(norm(s).match(/[a-z0-9]+(?:\.[0-9]+)?|[^\x00-\x7f\s]+/g)??[]);
 const has=(s,k)=>{if(!/^[a-z0-9.]+$/.test(k))return s.includes(k);const w=words(s);return w.has(k)||(/^[a-z]+$/.test(k)&&(w.has(k+'s')||w.has(k+'es')||(k.endsWith('s')&&w.has(k.slice(0,-1)))))};
 let source;try{source=new URL(p.final_url??p.requested_url)}catch{return []}
 const seen=new Set(),pool=(p.links??[]).filter(x=>['reference','related','document'].includes(x.type)).slice(0,80).flatMap(x=>{
  try{const u=new URL(x.url);if(u.origin!==source.origin||u.search||u.hash||u.href===source.href||!publicUrl(u.href)||seen.has(u.href)||/(?:^|\/)(?:login|signin|account|admin|oauth|settings|checkout|profile)(?:\/|$)/i.test(u.pathname))return [];
  const label=String(x.label??'').slice(0,240),t=norm(label+' '+decodeURIComponent(u.pathname).replace(/[-_/]/g,' '));seen.add(u.href);return [{url:u.href,label,t,type:x.type}]}catch{return []}
 });
 const weights=new Map(terms.map(k=>[k,2+Math.log((pool.length+1)/(1+pool.filter(x=>has(x.t,k)).length))]));
 return pool.map(({t,...x})=>({...x,score:terms.filter(k=>has(t,k)).reduce((n,k)=>n+weights.get(k),0)+5*need.filter(k=>has(t,k)).length+wanted.filter(k=>!need.includes(k)&&has(t,k)).length})).filter(x=>x.score>=2).sort((a,b)=>b.score-a.score).slice(0,2);
}
function selectSource(p,anchors,question){
 const title=String(p.title??'').slice(0,500),primary=String(p.text??''),wide=String(p.alternate_text??'');
 const nt=norm(title),body=norm(primary),other=norm(wide);
 const wanted=anchors.map(norm),terms=queryTerms(question);
 const ac=s=>wanted.filter(x=>nt.includes(x)||s.includes(x)).length;
 const qc=s=>terms.filter(x=>s.includes(x)).length;
 const retains=!!wide&&wanted.every(x=>nt.includes(x)||!body.includes(x)||other.includes(x));
 const pa=ac(body),wa=ac(other);
 const useWide=!!(retains&&(wa>pa||(question&&wa===pa&&qc(other)>qc(body))));
 return {title,source:useWide?wide:primary,useWide,nt,ns:useWide?other:body};
}
export async function efficientRead(a,deps={}){
 validateEfficient(a);const start=performance.now(),deadline=start+(a.timeoutMs??25000),groups=new Map(),rows=[];
 for(const [index,e] of a.entries.entries()){const u=new URL(e.url);u.hash='';const url=u.href;let x=groups.get(url);if(!x){x={url,entries:[]};groups.set(url,x)}x.entries.push({...e,index});}
 const jobs=[...groups.values()], limits=await (deps.refresh??refreshAdaptive)(), max=Math.max(1,Math.min(4,limits.public)),get=deps.get??publicResearch;
 const out=new Array(jobs.length);stats.calls++;stats.entries+=a.entries.length;stats.unique+=jobs.length;
 const anchorList=j=>[...new Set(j.entries.flatMap(x=>[x.anchor,...(x.anchors??[])]).filter(Boolean))].slice(0,12);
 async function local(i){const j=jobs[i],t=performance.now(),left=Math.floor(deadline-t),anchors=anchorList(j);let p;
 // Extraction hints stay inside the local pinned HTTP parser, not in HTTP headers,
 // URLs, or the OVH request. Explicit anchors have precedence over question terms.
 const hints=a.focus===false?anchors:[...new Set([...anchors,...queryTerms(questionOf(j))])].slice(0,12);
 try{
  if(left<=0)p={ok:false,errorCode:'DEADLINE'};
  else if(youtubeVideoId(j.url)&&!deps.get){
   const r=await fetchYouTubePublic(j.url,undefined,{timeoutMs:Math.min(20000,Math.max(2000,left)),maxChars:28000,bypassCache:a.bypassCache===true,timestamps:true});
   p={ok:true,requested_url:j.url,final_url:r.url,title:r.video.title,language:r.captionLanguage??undefined,published:r.video.publishedText??undefined,method:'youtube_public_bundle',text:r.efficientText,youtube:{videoId:r.video.id,channel:r.video.author,durationSeconds:r.video.durationSeconds,views:r.video.views,captionStatus:r.captionStatus,captionLanguage:r.captionLanguage,captionKind:r.captionKind,captionTracks:r.captionTracks,transcriptSegments:r.transcriptSegments,commentStatus:r.commentStatus,commentCount:r.commentCount,storyboardUrl:r.storyboardUrl,chaptersCount:r.chapters.length}};
  }else{
   p=await shared(j.url,hints,Math.min(15000,left),a.bypassCache===true,get);
   if(a.archiveFallback===true&&!p?.ok&&!deps.get&&left>2000){
    const ar=await tryArchiveFallback(j.url,{providers:'fast',maxChars:Math.min(24000,(a.maxChars??3000)*2),query:questionOf(j)||undefined});
    if(ar){p={ok:true,requested_url:j.url,final_url:ar.capture.replayUrl,title:ar.title||'',method:'web_archive_fallback',text:ar.text,archivedFallback:{used:true,provider:ar.capture.provider,timestamp:ar.capture.isoDate||ar.capture.timestamp,replayUrl:ar.capture.replayUrl,originalError:p?.errorCode??'READ_FAILED',originalStatus:p?.status??null}};}
   }
  }
 }catch(e){p={ok:false,errorCode:youtubeVideoId(j.url)?String(e?.message??'YOUTUBE_READ_FAILED').slice(0,80):'READ_FAILED'}}
 const ms=Math.round(performance.now()-t);if(!deps.get)observeRead(ms,p?.ok===true);out[i]={j,anchors,p,ms};
 }
 // Authenticated/rendered content never enters this code path. Only fixed public doc
 // namespaces are eligible, and even the literal anchors remain on the local PC.
 const candidates=jobs.map((j,i)=>({j,i})).filter(({j})=>cloudAllowed(j.url)&&j.entries.every(e=>e.url===j.url)&&(!publicCache.entries.has(j.url)||['cpu_or_ram_pressure','immediate_ram_pressure'].includes(limits.reason))).slice(0,4);
 const selected=!a.bypassCache&&(!deps.get||deps.cloud)&& (deps.chooseCloud??chooseCloud)({urls:candidates.map(x=>x.j.url),limits,remainingMs:Math.floor(deadline-performance.now()),localReadMs:adaptiveStatus().readEwmaMs})?candidates:[];
 const remoteIds=new Set(selected.map(x=>x.i)),localIds=jobs.map((_,i)=>i).filter(i=>!remoteIds.has(i));
 async function localGroup(ids){let k=0;await Promise.all(Array.from({length:Math.min(max,ids.length)},async()=>{while(k<ids.length)await local(ids[k++])}))}
 const cloudJob=async()=>{
  if(!selected.length)return;
  const t=performance.now(),budget=Math.max(1,Math.min(13000,Math.floor(deadline-t)-5000));
  let got;
  try{got=await (deps.cloud??cloudReadBatch)(selected.map(x=>x.j.url),Date.now()+budget)}
  catch(e){got={rows:selected.map(({j})=>({ok:false,requested_url:j.url,errorCode:e.message??'CLOUD_INTERNAL'}))}}
  const fallback=[];
  for(let n=0;n<selected.length;n++){
   const {j,i}=selected[n],anchors=anchorList(j);const p=got.rows?.[n]??{ok:false,errorCode:'CLOUD_PROTOCOL'};
   // Origin denial/challenge is terminal. A transport failure or insufficient extracted
   // context can use the local anonymous route, with the original deadline.
   const terms=queryTerms(questionOf(j));
   const cloudText=String(p.title??'')+'\n'+String(p.text??'');
   if((!p.ok&&cloudFallbackAllowed(p))||(p.ok&&(anchors.some(a=>!match(cloudText,a))||(terms.length>=2&&!terms.some(t=>match(cloudText,t)))))){stats.cloudFallbacks++;recordCloudFallback();fallback.push(i);continue}
   out[i]={j,anchors,p,ms:Math.round(performance.now()-t)};if(p.ok)stats.cloudRows++;
  }
  await localGroup(fallback);
 };
 await Promise.all([localGroup(localIds),cloudJob()]);
 let remaining=a.totalChars??12000;const maxChars=a.maxChars??3000;
 const adaptive=a.focus!==false&&jobs.some(j=>j.entries.some(e=>e.question||e.anchors));
 const prepared=out.map(({j,anchors,p})=>{
  if(!p.ok)return {max:0,weight:1};
  const question=questionOf(j),{title,source,useWide,nt,ns}=selectSource(p,anchors,adaptive?question:'');
  const hash=sha(JSON.stringify(p.media?[title,source,p.media]:[title,source]));
  const known=!p.media&&j.entries.every(e=>e.knownHash===hash);
  const demand=new Set([...anchors.map(norm),...queryTerms(question)]).size;
  const timeMissing=adaptive&&question?missingTimeQuantities(source,anchors,question):[],need=adaptive&&question&&!known?[...new Set([...anchors.filter(t=>!nt.includes(norm(t))&&!ns.includes(norm(t))),...timeMissing])]:[];
  const related=need.length?relatedEvidence(p,anchors,question,need):[];
  return {question,title,source,useWide,nt,ns,hash,known,timeMissing,need,related,max:known?0:Math.min(maxChars,source.length),weight:Math.min(4,1+demand/8)};
 });
 const eligibleFollowups=prepared.filter(x=>x.related?.length).length;
 const reserve=eligibleFollowups&&remaining>=4096?Math.min(2500,Math.floor(remaining*.2),eligibleFollowups*1100):0;
 const budgets=adaptive?allocateEvidenceBudgets(prepared,remaining-reserve):null;
 // First pass chooses excerpts. Spare actual output capacity, not just
 // nominal allocations, is available for a bounded second evidence pass.
 const drafts=adaptive?out.map(({j,anchors,p},idx)=>{
  const x=prepared[idx];if(!p.ok||x.known)return null;
  const reqOff=Math.max(...j.entries.map(e=>e.offset??0),0);
  const reqM=j.entries.find(e=>e.matchMode)?.matchMode??(reqOff>0?'slice':'excerpt');
  if(reqM!=='excerpt')return null;
  const detailed=x.question||j.entries.some(e=>e.anchors);
  if(!detailed)return {text:snippet(x.source,anchors,budgets[idx],true)};
  return evidenceExcerpt(x.source,anchors,x.question,budgets[idx]);
 }):null;
 let recoveredChars=0,refinedSources=0;
 if(drafts){
  let spare=Math.max(0,remaining-reserve-drafts.reduce((n,d)=>n+(d?.text?.length??0),0));
  for(const [idx,d] of drafts.entries()){
   const x=prepared[idx];
   if(!d?.coverage||spare<64||!d.coverage.missing?.length||performance.now()+50>=deadline)continue;
   const explicit=new Set(out[idx].anchors.map(norm));const missing=d.coverage.missing.filter(t=>explicit.has(t)&&x.ns.includes(norm(t)));
   if(!missing.length)continue; // not recoverable by spending more tokens
   const cap=Math.min(x.max,d.text.length+spare);
   if(cap<=d.coverage.budgetChars)continue;
   const next=evidenceExcerpt(x.source,out[idx].anchors,x.question,cap);
   const priorTerms=new Set([...out[idx].anchors.map(norm),...queryTerms(x.question)].filter(t=>match(d.text,t)));
   if(missing.some(t=>match(next.text,t))&&next.coverage.matched>d.coverage.matched&&[...priorTerms].every(t=>match(next.text,t))&&next.text.length-d.text.length<=spare){
    const delta=next.text.length-d.text.length;spare-=delta;recoveredChars+=delta;refinedSources++;drafts[idx]=next;
   }
  }
 }
 for(const [idx,{j,anchors,p,ms}] of out.entries()){
  const base={url:j.url,indices:j.entries.map(e=>e.index),elapsedMs:ms,...(p.executionTarget?{executionTarget:p.executionTarget,cloudTransferBytes:p.cloudTransferBytes}:{}),...(p.final_url&&p.final_url!==j.url?{finalUrl:p.final_url}:{}),...(p.cache_status?{cacheStatus:p.cache_status}:{}),...(p.status&&p.status!==200?{httpStatus:p.status}:{})};
  if(!p.ok){stats.failed++;rows.push({...base,ok:false,quality:p.quality??'failed',error:p.errorCode??'READ_FAILED',...(p.mediaHints?.length?{mediaHints:p.mediaHints}:{}),...(p.errorCode==='DYNAMIC_OR_SHORT'?{nextRoute:'explicit_render'}:p.errorCode==='NON_HTML_USE_EXISTING_FETCH'?{nextRoute:'media_or_document'}:{})});continue;}
  const {title,source,useWide,hash,known,question,nt,ns}=prepared[idx];
  const checks=anchors.map(anchor=>({anchor,matched:nt.includes(norm(anchor))||ns.includes(norm(anchor)),location:nt.includes(norm(anchor))?'title':ns.includes(norm(anchor))?'body':null}));
  const cap=Math.max(0,Math.min(maxChars,remaining,budgets?budgets[idx]:Math.floor(remaining/(out.length-rows.length))));
  const detailed=!known&&a.focus!==false&&(question||j.entries.some(e=>e.anchors));const evidence=detailed?(drafts?.[idx]??evidenceExcerpt(source,anchors,question,cap)):null;if(evidence){const missing=evidence.coverage.missing??[];evidence.coverage.missingFromSource=missing.filter(t=>!ns.includes(norm(t))&&!nt.includes(norm(t)));evidence.coverage.omittedFromExcerpt=missing.filter(t=>ns.includes(norm(t)));if(question){
 const {timeMissing,need,related}=prepared[idx];
 if(timeMissing.length)evidence.coverage.numericContextMissing=timeMissing;
 if(need.length){evidence.coverage.followupNeeded=need;if(related.length)evidence.coverage.relatedSources=related;}
}}
  const reqOffset=Math.max(...j.entries.map(e=>e.offset??0),0);
  const reqMode=j.entries.find(e=>e.matchMode)?.matchMode??(reqOffset>0?'slice':'excerpt');
  let text='',sliceMeta=null;
  if(!known){
   if(reqMode==='slice'){
    const sl=intactSlice(source,reqOffset,reqOffset+cap);
    text=sl.text;
    sliceMeta={offset:sl.start,endOffset:sl.end,hasMore:sl.end<source.length,nextOffset:sl.end<source.length?sl.end:null,matchMode:'slice'};
   }else if(reqMode==='section'){
    const sec=contiguousSection(source,anchors,question,cap,reqOffset);
    text=sec.text;
    sliceMeta={offset:sec.start,endOffset:sec.end,hasMore:sec.hasMore,nextOffset:sec.nextOffset,matchMode:'section',sectionMatched:sec.matched};
   }else{
    text=evidence?evidence.text:drafts?.[idx]?.text??snippet(source,anchors,cap,a.focus!==false);
   }
  }
  const anchorPositions=!known&&text.length<source.length&&anchors.length?findAnchorPositions(source,anchors):null;
  const normalizedExcerpt=norm(text);for(const c of checks){if(!known&&c.matched&&!nt.includes(norm(c.anchor))&&!normalizedExcerpt.includes(norm(c.anchor)))c.inExcerpt=false;}remaining-=text.length;stats.sourceChars+=source.length;stats.returnedChars+=text.length;if(known)stats.unchanged++;if(useWide)stats.wideFallback++;
  rows.push({...base,ok:true,quality:p.quality==='metadata_only'?'metadata_only':p.method==='pdf_ocr'?'ocr_sampled':checks.length?(checks.every(x=>x.matched)?'anchor_matched':'anchor_missing'):'text_unverified',title,language:p.language??undefined,published:p.published??undefined,extraction:['pdf_text','pdf_ocr','youtube_public_bundle','web_archive_fallback'].includes(p.method)?p.method:p.method==='media_metadata'?'media_metadata':useWide?'same_html_wide':'article',...(p.archivedFallback?{archivedFallback:p.archivedFallback}:{}),...(p.youtube?{youtube:p.youtube}:{}),...(p.media?{media:p.media}:{}),...(p.pages?{pages:p.pages}:{}),...(p.warnings?.length?{warnings:p.warnings}:{}),...(p.mediaHints?.length?{mediaHints:p.mediaHints}:{}),checks,hash,...(evidence&&reqMode==='excerpt'?{evidence:evidence.coverage}:{}),...(known?{unchanged:true}:{}),sourceChars:source.length,...(sliceMeta?sliceMeta:{}),...(anchorPositions?{anchorPositions}:{}),...(!known&&text.length<source.length?{truncated:true}:{}),...(text?{text}:{})});
 }
 // At most two reads per source, three in a multi-source operation. Keep
 // every request anonymous, pinned, source-declared and inside the total budget.
 let followupReads=0;
 if(adaptive&&remaining>=512&&deadline-performance.now()>1800){
  const indices=rows.map((r,i)=>r.evidence?.followupNeeded?.length&&r.evidence?.relatedSources?.length?i:-1).filter(i=>i>=0);
  const maxReads=indices.length>1?3:2,seen=new Set(rows.map(z=>z.url));
  for(const [pos,idx] of indices.entries()){
   if(followupReads>=maxReads||remaining<512||deadline-performance.now()<=1200)break;
   const row=rows[idx],x=prepared[idx],anchors=out[idx].anchors,need=row.evidence.followupNeeded;
   const pending=row.evidence.relatedSources.map(z=>z.url),recovered=new Set();
   const original=new URL(row.finalUrl??row.url),site=original.hostname.replace(/^www\./,'');
   row.evidence.followupAttempts=[];
   for(let step=0;step<2&&followupReads<maxReads&&remaining>=512&&deadline-performance.now()>1200;step++){
    const u=pending.find(v=>!seen.has(v));if(!u)break;
    seen.add(u);let q;try{q=await shared(u,[...new Set([...anchors,...queryTerms(x.question)])].slice(0,12),Math.min(8000,Math.floor(deadline-performance.now())),a.bypassCache===true,get)}catch{q={ok:false,errorCode:'READ_FAILED'}}
    followupReads++;
    row.evidence.followupAttempts.push({url:u,ok:!!q.ok,...(!q.ok?{error:q.errorCode??'READ_FAILED'}:{})});
    if(!q.ok)break; // Do not route around access denial or retrieval failure.
    const dest=new URL(q.final_url??u);if(!(dest.hostname===site||dest.hostname.endsWith('.'+site))||dest.search||dest.hash)break;
    const z=selectSource(q,anchors,x.question),timeMissing=missingTimeQuantities(z.source,anchors,x.question);
    const isTime=t=>x.timeMissing.includes(t);
    const improved=need.filter(t=>!recovered.has(t)&&match(z.source,t)&&(!isTime(t)||!timeMissing.includes(t)));
    if(improved.length){
     const other=indices.length-pos-1,cap=Math.min(maxChars,Math.max(512,remaining-Math.min(Math.floor(remaining/2),other*750))),excerpt=evidenceExcerpt(z.source,anchors,x.question,cap);
     const omittedTime=missingTimeQuantities(excerpt.text,anchors,x.question);
     const returned=improved.filter(t=>match(excerpt.text,t)&&(!isTime(t)||!omittedTime.includes(t)));
     if(returned.length&&excerpt.text.length<=remaining){
      (row.supplementalEvidence??=[]).push({url:u,...(q.final_url&&q.final_url!==u?{finalUrl:q.final_url}:{}),title:z.title,text:excerpt.text,hash:sha(JSON.stringify([z.title,z.source])),recovered:returned,extraction:q.method??'article',...(q.pages?{pages:q.pages}:{})});
      returned.forEach(t=>recovered.add(t));remaining-=excerpt.text.length;stats.sourceChars+=z.source.length;stats.returnedChars+=excerpt.text.length;
      if(need.every(t=>recovered.has(t)))break;
     }
    }
    // Only declared HTTPS download links on the same organization, no query.
    const link=(q.links??[]).find(l=>{try{const v=new URL(l.url);return ['document','external'].includes(l.type)&&/\bdownload\b|PDF|ダウンロード/i.test(l.label??'')&&publicUrl(v.href)&&v.protocol==='https:'&&!v.search&&!v.hash&&(v.hostname===site||v.hostname.endsWith('.'+site))&&!/(?:^|\/)(?:login|signin|account|admin|oauth|settings|checkout|profile)(?:\/|$)/i.test(v.pathname)&&!seen.has(v.href)}catch{return false}});
    if(link)pending.unshift(link.url);
   }
   row.evidence.followupUnresolved=need.filter(t=>!recovered.has(t));
  }
 }
 return {version:'2.10',...(adaptive?{budgetPolicy:'weighted_bounded_waterfill',allocatedChars:Math.min(a.totalChars??12000,budgets.reduce((n,x)=>n+x,0)),refinedSources,recoveredChars,followupReads}:{}),route:rows.some(r=>r.executionTarget==='ovh')?'hybrid_public_http':'pinned_http',inputCount:a.entries.length,uniqueUrls:jobs.length,concurrency:max,elapsedMs:Math.round(performance.now()-start),bodyChars:rows.reduce((n,x)=>n+(x.text?.length??0)+(x.supplementalEvidence??[]).reduce((m,z)=>m+z.text.length,0),0),results:rows};
}
// Explicit opt-in, lossless for evidence and provenance. Never project the
// acquisition inputs or change cloud dispatch/cache keys.
export function projectEfficientResult(data,mode='full'){
 if(mode!=='compact')return data;
 const {budgetPolicy,allocatedChars,refinedSources,recoveredChars,followupReads,concurrency,elapsedMs,...rest}=data;
 return {...rest,outputMode:'compact',results:data.results.map(row=>{
  const {elapsedMs,...r}=row;
  if(r.evidence){const {estimatedTokens,tokenMethod,method,budgetChars,passages,...evidence}=r.evidence;r.evidence=evidence;}
  return r;
 })};
}
export async function runEfficient(a){try{const data=await efficientRead(a);return {content:[{type:'text',text:JSON.stringify(projectEfficientResult(data,a.outputMode))}],isError:data.results.every(x=>!x.ok)}}catch(e){return {isError:true,content:[{type:'text',text:String(e.message).slice(0,200)}]}}}
