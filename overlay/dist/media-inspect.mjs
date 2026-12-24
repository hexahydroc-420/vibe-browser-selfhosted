import {inspectRange,rangeStatus} from './media-range.mjs';
import {decodeInterval,intervalCues,intervalStatus} from './media-interval.mjs';
import {decodeRemoteMp4,seekStatus} from './media-seek.mjs';
import {mediaCache,rangeCache} from './public-revalidation.mjs';
import {ReadGate} from './transfer-efficiency.mjs';
import {probeMetadata,fastMediaStatus,wavPrefix} from './media-fast.mjs';
import {publicUrl,safeMediaQuery,acquire,publicResearch} from './research-public.bundle.mjs';
function normalizeCjkSpacing(text,language='auto'){
 const s=String(text??'');
 if(!s)return s;
 const cjk=(s.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff01-\uff60]/g)??[]).length;
 const nonSpace=(s.replace(/\s+/g,'')).length||1;
 if(language!=='ja'&&cjk/nonSpace<0.15)return s;
 const C='[\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff]';
 const P='[、。，．！？：；・「」『』（）【】［］〈〉《》ー～〜…]';
 let out=s;
 const reCC=new RegExp('('+C+') +(?='+C+')','g');
 const reCP=new RegExp('('+C+'|[A-Za-z0-9]) +(?='+P+')','g');
 const rePC=new RegExp('('+P+') +(?='+C+'|[A-Za-z0-9])','g');
 const reAC=new RegExp('([A-Za-z0-9]) +(?='+C+')','g');
 const reCA=new RegExp('('+C+') +(?=[A-Za-z0-9])','g');
 out=out.replace(reCC,'$1').replace(reCP,'$1').replace(rePC,'$1').replace(reAC,'$1').replace(reCA,'$1');
 return out;
}
import {createHash} from 'node:crypto';
const gate=new ReadGate(1,4), inflight=new Map();
const stats={calls:0,coalesced:0,completed:0,failures:0,cacheHits:0,inputBytes:0,outputBytes:0};
const types={
 'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif',
 'application/pdf':'pdf','video/mp4':'mp4','video/webm':'webm','audio/mpeg':'mp3','audio/wav':'wav','audio/x-wav':'wav','audio/ogg':'ogg','audio/mp4':'m4a','audio/webm':'webm',
 'text/vtt':'vtt','application/x-subrip':'srt'};
export const mediaSchema={name:'research_media_inspect',description:'Analyze one explicitly public direct media URL (PDF, image, subtitle, audio or video; safe CDN query params like ?name=orig or ?format=jpg allowed for HTTPS images) up to 4 MiB via local Media Lab. Optional sampled OCR (CJK spacing normalized) or first <=30s ASR. No auth, no live streams, no local paths. Returns bounded textual evidence with coverage.',inputSchema:{type:'object',additionalProperties:false,required:['url'],properties:{url:{type:'string',maxLength:4096},mode:{type:'string',enum:['metadata','ocr','transcript','sample'],default:'metadata'},language:{type:'string',enum:['auto','ja','en'],default:'auto'},maxChars:{type:'integer',minimum:256,maximum:12000,default:4000},startSeconds:{type:'number',minimum:0,maximum:86400},durationSeconds:{type:'number',minimum:0.25,maximum:30},allowApproximateSeek:{type:'boolean',default:false,description:'Opt-in coarse CBR MP3 fast seek; timing is approximate and may drift.'},subtitleUrl:{type:'string',maxLength:4096,description:'Explicit associated public VTT/SRT URL. Use matching cues before ASR.'},intervals:{type:'array',minItems:2,maxItems:4,items:{type:'object',additionalProperties:false,required:['startSeconds','durationSeconds'],properties:{startSeconds:{type:'number',minimum:0,maximum:86400},durationSeconds:{type:'number',minimum:.25,maximum:30}}},description:'2-4 transcript intervals of the same media, total duration <=60s and one shared 4MiB response-body budget.'},subtitleCandidates:{type:'array',minItems:1,maxItems:4,items:{type:'object',additionalProperties:false,required:['url','language'],properties:{url:{type:'string',maxLength:4096},language:{type:'string',enum:['ja','en','und']},default:{type:'boolean'}}},description:'Caller-associated public subtitle tracks; select one matching requested language or default in auto mode.'}}}};
const props=mediaSchema.inputSchema.properties;
props.subtitlePageUrl={type:'string',maxLength:4096,description:'Optional explicit public HTTPS source page; discover only captions/subtitles declared by exactly one audio/video element whose media URL matches the requested URL. No query or fragment.'};
props.minSubtitleCoverage={type:'number',minimum:0,maximum:1,description:'Opt-in minimum union of returned subtitle cue time spans / requested interval. If lower, fall back to ASR within the same transfer budget. This is not speech or semantic completeness.'};
const validPublicPage=u=>typeof u==='string'&&publicUrl(u)&&new URL(u).protocol==='https:'&&!new URL(u).search&&!new URL(u).hash;
const validSubtitleUrl=u=>typeof u==='string'&&publicUrl(u)&&new URL(u).protocol==='https:'&&!new URL(u).search&&!new URL(u).hash&&/\.(vtt|srt)$/i.test(new URL(u).pathname);
const intervalValid=x=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===2&&Object.keys(x).every(k=>['startSeconds','durationSeconds'].includes(k))&&Number.isFinite(x.startSeconds)&&x.startSeconds>=0&&x.startSeconds<=86400&&Number.isFinite(x.durationSeconds)&&x.durationSeconds>=.25&&x.durationSeconds<=30;
export function validateMedia(a){
 if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!Object.hasOwn(props,k))||!safeMediaQuery(a.url)||!['metadata','ocr','transcript','sample'].includes(a.mode??'metadata')||!['auto','ja','en'].includes(a.language??'auto')||(a.maxChars!==undefined&&(!Number.isInteger(a.maxChars)||a.maxChars<256||a.maxChars>12000)))throw Error('INVALID_MEDIA_OPTIONS');
 if(a.intervals!==undefined){
  if(a.startSeconds!==undefined||a.durationSeconds!==undefined||!Array.isArray(a.intervals)||a.intervals.length<2||a.intervals.length>4||!a.intervals.every(intervalValid)||a.intervals.reduce((n,x)=>n+x.durationSeconds,0)>60)throw Error('INVALID_MEDIA_BATCH');
  const {intervals,...base}=a;for(const x of intervals)validateMedia({...base,...x});return a;
 }
 if(a.allowApproximateSeek!==undefined&&(typeof a.allowApproximateSeek!=='boolean'||a.allowApproximateSeek&&(a.mode!=='transcript'||a.startSeconds===undefined||!/\.mp3$/i.test(new URL(a.url).pathname))))throw Error('INVALID_MEDIA_OPTIONS');
 if(a.startSeconds!==undefined||a.durationSeconds!==undefined){if(a.mode!=='transcript'||!intervalValid({startSeconds:a.startSeconds,durationSeconds:a.durationSeconds})||!/^https:/i.test(a.url)||new URL(a.url).search!==''||!/\.(wav|mp3|m4a|mp4|webm|ogg)$/i.test(new URL(a.url).pathname))throw Error('INVALID_MEDIA_INTERVAL')}
 if(a.subtitleUrl!==undefined&&(a.mode!=='transcript'||a.startSeconds===undefined||!validSubtitleUrl(a.subtitleUrl)))throw Error('INVALID_SUBTITLE_URL');
 if(a.subtitleCandidates!==undefined&&(a.subtitleUrl!==undefined||a.mode!=='transcript'||a.startSeconds===undefined||!Array.isArray(a.subtitleCandidates)||a.subtitleCandidates.length<1||a.subtitleCandidates.length>4||a.subtitleCandidates.some(x=>!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!['url','language','default'].includes(k))||!validSubtitleUrl(x.url)||!['ja','en','und'].includes(x.language)||x.default!==undefined&&typeof x.default!=='boolean')||new Set(a.subtitleCandidates.map(x=>x.url)).size!==a.subtitleCandidates.length))throw Error('INVALID_SUBTITLE_CANDIDATES');
 if(a.subtitlePageUrl!==undefined&&(a.subtitleUrl!==undefined||a.subtitleCandidates!==undefined||a.mode!=='transcript'||a.startSeconds===undefined||!validPublicPage(a.subtitlePageUrl)))throw Error('INVALID_SUBTITLE_PAGE');
 if(a.minSubtitleCoverage!==undefined&&(!Number.isFinite(a.minSubtitleCoverage)||a.minSubtitleCoverage<0||a.minSubtitleCoverage>1||a.mode!=='transcript'||a.startSeconds===undefined||!(a.subtitleUrl||a.subtitleCandidates||a.subtitlePageUrl)))throw Error('INVALID_SUBTITLE_COVERAGE');
 return a
}
export function discoverAssociatedSubtitles(hints,mediaUrl,pageUrl){
 if(!validPublicPage(mediaUrl)||!validPublicPage(pageUrl)||!Array.isArray(hints))return {status:'unverified',candidates:[]};
 const matching=hints.filter(h=>['audio','video'].includes(h?.kind)&&(h.source===mediaUrl||Array.isArray(h.sources)&&h.sources.some(s=>s?.url===mediaUrl)));
 if(matching.length!==1)return {status:matching.length?'ambiguous_media_element':'media_not_declared',candidates:[]};
 const permitted=new Set([new URL(mediaUrl).origin,new URL(pageUrl).origin]),seen=new Set(),candidates=[];
 for(const t of Array.isArray(matching[0].tracks)?matching[0].tracks:[]){
  if(!['subtitles','captions',''].includes(String(t?.kind??'').toLowerCase())||!validSubtitleUrl(t?.url)||!permitted.has(new URL(t.url).origin)||seen.has(t.url))continue;
  const lang=String(t.language??'').toLowerCase().split('-')[0],language=['ja','en'].includes(lang)?lang:'und';
  seen.add(t.url);candidates.push({url:t.url,language,...(t.default===true?{default:true}:{})});if(candidates.length===4)break;
 }
 return {status:candidates.length?'associated_tracks':'no_eligible_tracks',candidates};
}
export function chooseSubtitle(candidates,language='auto'){
 if(!candidates?.length)return null;
 const eligible=language==='auto'?candidates:candidates.filter(x=>x.language===language);
 return eligible.find(x=>x.default===true)??eligible[0]??null;
}
function validMagic(b,ext){
 if(!Buffer.isBuffer(b)||!b.length||b.length>4194304)return false;
 if(ext==='pdf')return b.subarray(0,5).toString()==='%PDF-';
 if(ext==='png')return b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
 if(ext==='jpg')return b[0]===255&&b[1]===216;
 if(ext==='gif')return /^GIF8[79]a$/.test(b.subarray(0,6).toString());
 if(ext==='webp')return b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP';
 if(['mp4','m4a'].includes(ext))return b.subarray(4,8).toString()==='ftyp';
 if(ext==='webm')return b.subarray(0,4).equals(Buffer.from([26,69,223,163]));
 if(ext==='wav')return b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WAVE';
 if(ext==='ogg')return b.subarray(0,4).toString()==='OggS';
 if(ext==='mp3')return b.subarray(0,3).toString()==='ID3'||b[0]===255&&(b[1]&224)===224;
 if(ext==='vtt')return /^\uFEFF?WEBVTT(?:\s|$)/.test(b.toString('utf8',0,100))||b.subarray(0,6).toString()==='WEBVTT';
 if(ext==='srt')return /^\s*\d+\s+\d\d:\d\d:\d\d[,\.]\d{3}\s+-->/.test(b.toString('utf8',0,150));
 return false;
}
function cleanReport(r,cap){
 let left=cap;const clip=x=>{const s=String(x??'').slice(0,left);left-=s.length;return s};
 const out={kind:r.kind,sha256:r.sha256,bytes:r.bytes,cacheHit:r.cache_hit===true,coverage:r.coverage,media:r.media?{...r.media,streams:r.media.streams?.slice(0,16)}:undefined,image:r.image,elapsedSeconds:r.elapsed_seconds,warnings:(r.warnings??[]).slice(0,8).map(x=>String(x).slice(0,160))};
 if(r.frames)out.frames=r.frames.slice(0,6).map(f=>({timeSeconds:f.time_seconds,page:f.page,index:f.index}));
 if(r.pages)out.pages=r.pages.slice(0,5).map(x=>({page:x.page,ocrNeeded:x.ocr_needed,text:clip(x.text)}));
 if(r.transcript){
  const unit=['milliseconds','seconds'].includes(r.transcript.time_unit)?r.transcript.time_unit:null;
  const factor=unit==='milliseconds'?.001:unit==='seconds'?1:null;
  out.transcript={engine:r.transcript.engine,backend:r.transcript.backend,coverageStart:r.transcript.coverage_start_seconds,coverageEnd:r.transcript.coverage_end_seconds,coverageTimeUnit:'seconds',timeUnit:unit??'unspecified',timestampKind:r.transcript.timestamp_kind,segments:(r.transcript.segments??[]).slice(0,100).map(x=>({start:x.start,end:x.end,...(factor!==null&&Number.isFinite(x.start)&&Number.isFinite(x.end)?{startSeconds:Math.round(x.start*factor*1000)/1000,endSeconds:Math.round(x.end*factor*1000)/1000}:{}),text:clip(x.text)})).filter(x=>x.text)};
 }
 if(r.ocr)out.ocr={engine:r.ocr.engine,language:r.ocr.language,items:(r.ocr.items??[]).slice(0,6).map(x=>({page:x.page,timeSeconds:x.time_seconds,index:x.index,text:clip(normalizeCjkSpacing(x.text,r.ocr.language)),...(x.error?{error:'OCR_ITEM_FAILED'}:{})}))};
 if(r.cues)out.cues=r.cues.slice(0,100).map(x=>({startSeconds:x.start_seconds,endSeconds:x.end_seconds,text:clip(x.text)})).filter(x=>x.text);
 else if(r.text)out.text=clip(r.text);
 if(r.audio_metrics)out.audioMetrics={meanVolume:r.audio_metrics.mean_volume,maxVolume:r.audio_metrics.max_volume};
 out.textBudget=cap;out.textBudgetUsed=cap-left;out.textBudgetExhausted=left===0;return out;
}
async function upload(b,ext,a,deadline,fetcher=fetch){
 const key=createHash('sha256').update(b).digest('hex')+':'+ext+':'+a.mode+':'+a.language;
 if(inflight.has(key)){stats.coalesced++;return inflight.get(key)}
 const job=gate.run(deadline,async left=>{
  const r=await fetcher('http://127.0.0.1:17655/api/upload',{method:'POST',headers:{'X-MediaLab':'1','Content-Type':'application/octet-stream','X-Filename':'public-media.'+ext,'X-Mode':a.mode==='sample'&&['mp4','webm'].includes(ext)?'adaptive':'quick','X-ASR':a.mode==='transcript'?'1':'0','X-ASR-Profile':'fast','X-Backend':'auto','X-Language':a.language,'X-OCR':['ocr','sample'].includes(a.mode)?'1':'0','X-OCR-Language':a.language},body:b,signal:AbortSignal.timeout(Math.max(1,left))});
  if(!r.ok){await r.body?.cancel().catch(()=>{});throw Error(r.status===429?'MEDIA_LAB_BUSY':'MEDIA_LAB_FAILED')}
  const rd=r.body.getReader();let len=0;const parts=[];try{while(true){const x=await rd.read();if(x.done)break;len+=x.value.length;if(len>1500000)throw Error('MEDIA_REPORT_LIMIT');parts.push(Buffer.from(x.value))}}finally{await rd.cancel().catch(()=>{})}
  const v=JSON.parse(Buffer.concat(parts).toString('utf8'));if(v.error||v.sha256!==key.split(':')[0])throw Error('MEDIA_REPORT_INVALID');return v;
 });
 if(inflight.size<8){inflight.set(key,job);try{return await job}finally{if(inflight.get(key)===job)inflight.delete(key)}}return job
}
export async function inspectMediaBytes(bytes,mime,{mode='metadata',language='auto',maxChars=4000,timeoutMs=20000}={},deps={}){
 const ext=types[mime];if(!ext||!validMagic(bytes,ext))throw Error('MEDIA_UNSUPPORTED_OR_INVALID');
 if(!['metadata','ocr','transcript','sample'].includes(mode)||!['auto','ja','en'].includes(language))throw Error('INVALID_MEDIA_OPTIONS');
 if(mode==='transcript'&&!['mp4','webm','mp3','wav','ogg','m4a'].includes(ext))throw Error('TRANSCRIPT_REQUIRES_AUDIO_VIDEO');
 const raw=mode==='metadata'&&!deps.fetch?await probeMetadata(bytes,ext,Date.now()+timeoutMs):await upload(bytes,ext,{mode,language},Date.now()+timeoutMs,deps.fetch);
 return cleanReport(raw,maxChars)
}
// One cumulative response-body budget across subtitle, Range, retry and fallback.
export function createMediaBudget(limit=4194304){
 let used=0;
 return {limit,get used(){return used},get remaining(){return Math.max(0,limit-used)},consume(n){if(!Number.isSafeInteger(n)||n<0)throw Error('MEDIA_TRANSFER_INVALID');used+=n;if(used>limit)throw Error('MEDIA_TRANSFER_BUDGET')}};
}
function budgetedAcquire(get,budget,custom=false){
 return async(url,options={})=>{
  if(budget.used>budget.limit)throw Error('MEDIA_TRANSFER_BUDGET');
  const r=await get(url,{...options,wireBudget:budget});
  if(custom)budget.consume(r.wireBytes??r.bytes?.length??0);
  return r;
 };
}
function absoluteTimes(out){
 if(out.transcript&&out.interval){
  const offset=out.interval.startSeconds;
  out.transcript.timeBasis='interval relative';
  out.transcript.sourceTimeBasis='requested source interval; seek accuracy as reported';
  for(const s of out.transcript.segments??[]){if(Number.isFinite(s.startSeconds)&&Number.isFinite(s.endSeconds)){s.sourceStartSeconds=Math.round((offset+s.startSeconds)*1000)/1000;s.sourceEndSeconds=Math.round((offset+s.endSeconds)*1000)/1000}}
 }else if(out.transcript)out.transcript.timeBasis='source relative';
 return out;
}
export async function inspectMedia(a,deps={}){
 validateMedia(a);if(a.intervals!==undefined)return inspectMediaBatch(a,deps);
 let candidates=a.subtitleCandidates??[];
 let candidate=chooseSubtitle(candidates,a.language??'auto');
 let selection=a.subtitleCandidates?{status:candidate?'selected':'no_matching_language',...(candidate?{url:candidate.url,language:candidate.language}:{})}:a.minSubtitleCoverage!==undefined&&a.subtitleUrl?{status:'explicit',url:a.subtitleUrl}:null;
 if(candidate)a={...a,subtitleUrl:candidate.url};
 const start=Date.now(),deadline=Math.min(start+30000,deps.deadline??Infinity),mode=a.mode??'metadata',language=a.language??'auto',cap=a.maxChars??4000;stats.calls++;const budget=deps.budget??createMediaBudget(),wireStart=budget.used;
 try{
  // One anonymous, DNS-pinned acquisition. Do not pass a URL or credentials to Media Lab.
  let r;
  const get=deps.budgetedGet??budgetedAcquire(deps.acquire??acquire,budget,!!deps.acquire);
  if(a.subtitlePageUrl){
   const page=await (deps.discoverPage??publicResearch)({url:a.subtitlePageUrl},{wireBudget:budget,fullMedia:true,allowedOrigins:[new URL(a.subtitlePageUrl).origin],timeoutMs:Math.max(1,Math.min(6000,deadline-Date.now()))});
   if(!page.ok&&page.errorCode!=='DYNAMIC_OR_SHORT')throw Error(page.errorCode??'SUBTITLE_PAGE_UNAVAILABLE');
   if(!validPublicPage(page.final_url)||new URL(page.final_url).origin!==new URL(a.subtitlePageUrl).origin)throw Error('SUBTITLE_PAGE_REDIRECT_DENIED');
   const found=discoverAssociatedSubtitles(page.mediaHints,a.url,page.final_url);candidates=found.candidates;candidate=chooseSubtitle(candidates,language);
   selection={status:candidate?'selected':found.candidates.length?'no_matching_language':found.status,source:'declared_html_track',pageUrl:page.final_url,...(candidate?{url:candidate.url,language:candidate.language}:{})};
   if(candidate)a={...a,subtitleUrl:candidate.url};
  }
  // Caller-provided or page-associated subtitle source is identified separately; never mislabel it as ASR.
  let subtitleWire=0;
  if(a.subtitleUrl){
   // Only on explicit coverage preference, one additional same-language track
   // may save an ASR invocation. No guessed URL or access-denial retry.
   const eligible=candidates.filter(t=>t.url!==a.subtitleUrl&&(language==='auto'?t.language===candidate?.language:t.language===language));
   const alternate=a.minSubtitleCoverage!==undefined?chooseSubtitle(eligible,language):null;
   const trials=[a.subtitleUrl,...(alternate?[alternate.url]:[])],attempts=[];
   for(const [i,subtitleUrl] of trials.entries()){
    if(i>0&&(budget.remaining<1048576||deadline-Date.now()<8000))break;
    const sub=await get(subtitleUrl,{timeoutMs:Math.max(1,Math.min(6000,deadline-Date.now())),fullMedia:true,...(a.subtitlePageUrl?{allowedOrigins:[...new Set([new URL(a.url).origin,new URL(a.subtitlePageUrl).origin])]}:{})});
    if(sub.status>=400)throw Error('HTTP_'+sub.status);
    const ext=new URL(sub.finalUrl??subtitleUrl).pathname.toLowerCase().endsWith('.vtt')?'vtt':'srt';
    if(sub.status!==200||!validMagic(sub.bytes,ext))throw Error('INVALID_SUBTITLES');
    // Discovered tracks may not redirect to unrelated origins. The acquisition
    // itself already enforces anonymous DNS-pinned HTTPS, no query/fragment.
    if(a.subtitlePageUrl&&sub.finalUrl&&!new Set([new URL(a.url).origin,new URL(a.subtitlePageUrl).origin]).has(new URL(sub.finalUrl).origin))throw Error('SUBTITLE_TRACK_REDIRECT_DENIED');
    subtitleWire+=sub.wireBytes??sub.bytes.length;
    const v=intervalCues(sub.bytes,a.startSeconds,a.durationSeconds,cap);
    const sufficient=v.cues.length>0&&(a.minSubtitleCoverage===undefined||v.coverage.returnedCueCoverageRatio>=a.minSubtitleCoverage);
    if(selection&&a.minSubtitleCoverage!==undefined){
     attempts.push({url:subtitleUrl,cueCoverage:v.coverage.returnedCueCoverageRatio,accepted:sufficient});
     Object.assign(selection,{minCueCoverage:a.minSubtitleCoverage,observedCueCoverage:v.coverage.returnedCueCoverageRatio,decision:sufficient?'subtitle':'asr_fallback_low_cue_coverage',...(trials.length>1?{attempts:[...attempts]}:{})});
    }
    if(sufficient){
     if(selection&&i>0)Object.assign(selection,{url:subtitleUrl,language:alternate.language,status:'selected_alternate'});
     const out={ok:true,url:a.url,subtitleUrl,route:'explicit_subtitle_interval',mode,receivedBytes:subtitleWire,source:a.subtitlePageUrl?'page-declared associated subtitles, not ASR':'caller-associated subtitles, not ASR',...v,elapsedMs:Date.now()-start};
     stats.completed++;out.receivedBytes=budget.used-wireStart;out.transferBudget=budget.limit;if(selection)out.subtitleSelection={...selection,used:true};absoluteTimes(out);stats.outputBytes+=Buffer.byteLength(JSON.stringify(out));return out;
    }
   }
   // Subtitle attempts and media share the same cumulative transfer budget.
  }
  if(a.startSeconds!==undefined&&/\.(mp4|m4a|mp3)$/i.test(new URL(a.url).pathname)){try{
   const decoded=await decodeRemoteMp4({...a,mode},{get,deadline:Math.min(deadline,Date.now()+20000)});
   const raw=await upload(decoded.pcm,'wav',{mode,language},deadline,deps.fetch);
   const out={ok:true,url:a.url,finalUrl:decoded.finalUrl,mode,route:decoded.route,receivedBytes:decoded.receivedBytes+subtitleWire,fileBytes:decoded.totalBytes,requests:decoded.requests,revalidatedRanges:decoded.revalidatedRanges,logicalBytes:decoded.logicalBytes,...(decoded.prefixReuseBytes?{prefixReuseBytes:decoded.prefixReuseBytes,prefixSkippedRequests:decoded.prefixSkippedRequests}:{}),decodeMs:decoded.decodeMs,decodeCacheHit:decoded.cacheHit,...(decoded.containedIntervalReuse?{containedIntervalReuse:true}:{}),...(decoded.assembledIntervalReuse?{assembledIntervalReuse:true,assembledParts:decoded.assembledParts}:{}),...cleanReport(raw,cap),interval:{startSeconds:a.startSeconds,endSeconds:a.startSeconds+decoded.duration,requestedDuration:a.durationSeconds,transcriptTimeBasis:'relative to interval',...(decoded.route.startsWith('pinned_mp3_')?{sourceSeekAccuracy:decoded.approximate?'approximate CBR fast seek; timestamp drift possible':decoded.route==='pinned_mp3_sequential_prefix_interval'?'contiguous verified MP3 prefix; sample-indexed 16kHz sequential decode from source start':'bounded demuxer seek; sample-exact start not guaranteed'}:{})},coverage:{...raw.coverage,sourceInterval:true,decodedPCM:'16kHz mono 16-bit',fullDownloadFallback:decoded.route==='bounded_local_decode_interval',subtitleFallback:!!a.subtitleUrl},elapsedMs:Date.now()-start};
   stats.completed++;if(raw.cache_hit)stats.cacheHits++;out.receivedBytes=budget.used-wireStart;out.transferBudget=budget.limit;if(selection)out.subtitleSelection={...selection,used:out.route==='explicit_subtitle_interval'};absoluteTimes(out);stats.outputBytes+=Buffer.byteLength(JSON.stringify(out));return out;}catch(e){throw e;}
  }
  const ranged=await inspectRange({...a,mode},{get});
  if(ranged){
   let out;
   if(ranged.bytes){
    const raw=await upload(ranged.bytes,'wav',{mode,language},deadline,deps.fetch);
    out={ok:true,url:a.url,finalUrl:ranged.finalUrl,mime:ranged.mime,mode,route:ranged.route,receivedBytes:ranged.receivedBytes+subtitleWire,fileBytes:ranged.totalBytes,requests:ranged.requests,revalidatedRanges:ranged.revalidatedRanges,...cleanReport(raw,cap),interval:{startSeconds:ranged.startSeconds,endSeconds:ranged.endSeconds,transcriptTimeBasis:'relative to interval'},elapsedMs:Date.now()-start};
   }else out={ok:true,url:a.url,mode,...ranged,elapsedMs:Date.now()-start};
   stats.completed++;if(out.cacheHit)stats.cacheHits++;out.receivedBytes=budget.used-wireStart;out.transferBudget=budget.limit;if(selection)out.subtitleSelection={...selection,used:out.route==='explicit_subtitle_interval'};absoluteTimes(out);stats.outputBytes+=Buffer.byteLength(JSON.stringify(out));return out;
  }
  if(mode==='metadata'&&/\.wav$/i.test(new URL(a.url).pathname)){
   try{
    const prefix=await get(a.url,{timeoutMs:6000,prefixBytes:65536});
    if(prefix.status>=400)throw Error('HTTP_'+prefix.status);
    if(prefix.finalUrl&&new URL(prefix.finalUrl).search)throw Error('MEDIA_REDIRECT_QUERY_DENIED');
    const meta=wavPrefix(prefix.bytes,prefix.totalBytes);
    if([200,206].includes(prefix.status)&&meta&&Number.isSafeInteger(prefix.totalBytes)){
     const out={ok:true,url:a.url,finalUrl:prefix.finalUrl,mime:'audio/wav',route:'pinned_wav_prefix',mode,elapsedMs:Date.now()-start,kind:'audio',fileBytes:prefix.totalBytes,receivedBytes:prefix.wireBytes??prefix.bytes.length,prefixHash:createHash('sha256').update(prefix.bytes).digest('hex'),bodyDownloaded:!prefix.prefixOnly,coverage:meta.coverage,media:meta.media,warnings:[]};
     stats.completed++;out.receivedBytes=budget.used-wireStart;out.transferBudget=budget.limit;if(selection)out.subtitleSelection={...selection,used:out.route==='explicit_subtitle_interval'};absoluteTimes(out);stats.outputBytes+=Buffer.byteLength(JSON.stringify(out));return out;
    }
    if(prefix.status===200&&prefix.prefixOnly===false)r=prefix;
    else if(prefix.totalBytes>4194304)throw Error('MEDIA_PREFIX_UNSUPPORTED');
   }catch(e){if(/^HTTP_(401|403|404|429)$|MEDIA_REDIRECT_QUERY_DENIED|MEDIA_PREFIX_UNSUPPORTED|MEDIA_TRANSFER_BUDGET|DNS_POLICY_DENIED|URL_POLICY_DENIED|REDIRECT_POLICY_DENIED|REDIRECT_DOWNGRADE$/.test(String(e.message)))throw e;}
  }
  if(!r)r=await get(a.url,{timeoutMs:Math.max(1,Math.min(12000,deadline-Date.now())),fullMedia:new URL(a.url).protocol==='https:'});
  if(r.status!==200)throw Error('HTTP_'+r.status);
  if(r.finalUrl&&!safeMediaQuery(r.finalUrl))throw Error('MEDIA_REDIRECT_QUERY_DENIED');
  let mime=String(r.headers['content-type']??'').split(';')[0].trim().toLowerCase();
  if(mime==='application/octet-stream'&&/\.wav$/i.test(new URL(r.finalUrl??a.url).pathname))mime='audio/wav';
  if(mime==='text/plain'){const suffix=new URL(r.finalUrl??a.url).pathname.split('.').at(-1).toLowerCase();if(suffix==='vtt')mime='text/vtt';if(suffix==='srt')mime='application/x-subrip'}
  const ext=types[mime];
  if(!ext||!validMagic(r.bytes,ext))throw Error('MEDIA_UNSUPPORTED_OR_INVALID');
  const b=r.bytes;
  if(mode==='transcript'&&!['mp4','webm','mp3','wav','ogg','m4a'].includes(ext))throw Error('TRANSCRIPT_REQUIRES_AUDIO_VIDEO');
  let raw,decoded;
  if(a.startSeconds!==undefined){
   const cacheable=!/(?:^|,)\s*(?:no-store|private)\b/i.test(r.headers['cache-control']??'')&&r.headers['set-cookie']===undefined;
   decoded=await decodeInterval(b,ext,a.startSeconds,a.durationSeconds,deadline,{cacheable});
   raw=await upload(decoded.pcm,'wav',{mode,language},deadline,deps.fetch);
  }else raw=mode==='metadata'&&!deps.fetch?await probeMetadata(b,ext,deadline):await upload(b,ext,{mode,language},deadline,deps.fetch);
  const out={ok:true,url:a.url,finalUrl:r.finalUrl,mime,route:decoded?'bounded_local_decode_interval':mode==='metadata'&&!deps.fetch?'local_metadata_probe':'local_media_lab',mode,elapsedMs:Date.now()-start,httpCache:r.cacheStatus,receivedBytes:(r.wireBytes??b.length)+subtitleWire,...cleanReport(raw,cap),...(decoded?{fileBytes:b.length,decodeMs:decoded.cacheHit?0:decoded.decodeMs,decodeCacheHit:decoded.cacheHit,interval:{startSeconds:a.startSeconds,endSeconds:a.startSeconds+decoded.duration,requestedDuration:a.durationSeconds,transcriptTimeBasis:'relative to interval'},coverage:{...raw.coverage,sourceInterval:true,fullDownloadFallback:true,decodedPCM:'16kHz mono 16-bit',subtitleFallback:!!a.subtitleUrl}}:{})};
  if(raw.cache_hit)stats.cacheHits++;stats.completed++;out.receivedBytes=budget.used-wireStart;out.transferBudget=budget.limit;if(selection)out.subtitleSelection={...selection,used:out.route==='explicit_subtitle_interval'};absoluteTimes(out);stats.outputBytes+=Buffer.byteLength(JSON.stringify(out));return out
 }catch(e){stats.failures++;return {ok:false,url:a.url,route:'local_media_lab',error:/^[A-Z_0-9]+$/.test(String(e.message))?e.message:'MEDIA_UNAVAILABLE',receivedBytes:budget.used-wireStart,transferBudget:budget.limit,...(selection?{subtitleSelection:{...selection,used:false}}:{}),elapsedMs:Date.now()-start}}finally{stats.inputBytes+=budget.used-wireStart}
}
export function mediaStatus(){return {...stats,inflight:inflight.size,gate:gate.status(),fast:fastMediaStatus(),range:rangeStatus(),httpCache:mediaCache.status(),rangeCache:rangeCache.status(),interval:intervalStatus(),seek:seekStatus()}}
// Batch mode is reached via an explicit web_fetch extract grammar. No new
// remote tool permission is needed. Scope byte reuse to this single request.
export async function inspectMediaBatch(a,deps={}){
 validateMedia(a);const {intervals,...base}=a;
 if(!intervals)throw Error('INVALID_MEDIA_BATCH');
 const budget=createMediaBudget(),deadline=Date.now()+30000,cache=new Map();let retained=0,reusedBytes=0;
 const fetchOne=budgetedAcquire(deps.acquire??acquire,budget,!!deps.acquire);
 const get=async(u,o={})=>{
  if(Date.now()>=deadline)throw Error('MEDIA_BATCH_DEADLINE');
  const k=JSON.stringify([u,o.rangeSpec??null,o.prefixBytes??null,!!o.fullMedia,o.allowedOrigins??null]);
  const old=cache.get(k);
  if(old){reusedBytes+=old.bytes.length;return {...old,wireBytes:0,cacheStatus:'batch_shared'};}
  const r=await fetchOne(u,{...o,timeoutMs:Math.min(o.timeoutMs??12000,Math.max(1,deadline-Date.now()))});
  // Same exact request within this one anonymous operation; no cross-request
  // cache bypass, and do not retain representations marked private/no-store.
  const h=r.headers??{},cc=String(h['cache-control']??''),vary=String(h.vary??'').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean);
  if([200,206].includes(r.status)&&r.bytes?.length&&retained+r.bytes.length<=4194304&&!/\b(?:private|no-store)\b/i.test(cc)&&h['set-cookie']===undefined&&vary.every(x=>['accept','accept-encoding','user-agent','authorization'].includes(x))&&(/^"[^"\r\n]+"$/.test(h.etag??'')||r.status===200&&r.prefixOnly===false)){
   cache.set(k,r);retained+=r.bytes.length;
  }
  return r;
 };
 // One explicitly requested page association per batch; keep only the
 // bounded metadata during this call, never the raw HTML or cross-call data.
 let pageResult;
 const discoverPage=async(p,o)=>{
  if(pageResult)return pageResult;
  const v=await (deps.discoverPage??publicResearch)(p,o);
  pageResult={ok:v.ok,errorCode:v.errorCode,final_url:v.final_url,mediaHints:v.mediaHints};
  return pageResult;
 };
 const results=[];let textLeft=base.maxChars??4000;
 for(let i=0;i<intervals.length;i++){
  if(Date.now()>=deadline||budget.used>budget.limit||textLeft<256)break;
  const x=intervals[i],cap=Math.min(12000,Math.max(256,Math.floor(textLeft/(intervals.length-i))));
  const r=await inspectMedia({...base,...x,maxChars:cap},{...deps,budget,budgetedGet:get,deadline,...(base.subtitlePageUrl?{discoverPage}:{})});
  results.push({...r,requestedInterval:x});textLeft-=r.textBudgetUsed??0;
  if(!r.ok&&/^(?:HTTP_|.*POLICY|.*MISMATCH|.*VERSION|MEDIA_TRANSFER_BUDGET|MEDIA_SEEK_BUDGET|SUBTITLE_PAGE_REDIRECT_DENIED|SUBTITLE_TRACK_REDIRECT_DENIED)/.test(r.error??''))break;
 }
 return {ok:results.length===intervals.length&&results.every(x=>x.ok),url:base.url,route:'bounded_media_batch',requestedIntervals:intervals.length,completedIntervals:results.filter(x=>x.ok).length,receivedBytes:budget.used,transferBudget:budget.limit,reusedBytes,textBudget:base.maxChars??4000,results};
}
export async function runMedia(a){try{const r=await (a.intervals?inspectMediaBatch(a):inspectMedia(a));return {content:[{type:'text',text:JSON.stringify(r)}],isError:!r.ok}}catch(e){return {isError:true,content:[{type:'text',text:'INVALID_MEDIA_OPTIONS'}]}}}
export function mediaWebFetchArgs(a){
 if(!safeMediaQuery(a?.url)||a.pageStateFormat)return null;
 const u=new URL(a.url),path=u.pathname,rawExt=path.includes('.')?path.split('.').at(-1)?.toLowerCase():'';
 const fmtParam=(u.searchParams.get('format')??u.searchParams.get('fm')??'').toLowerCase();
 const ext=['png','jpg','jpeg','webp','gif','mp4','webm','mp3','wav','ogg','m4a','vtt','srt','pdf'].includes(rawExt)?rawExt:['png','jpg','jpeg','webp','gif'].includes(fmtParam)?fmtParam:'';
 if(!ext)return null;
 if(u.search&&!['png','jpg','jpeg','webp','gif'].includes(ext))return null;
 const intent=String(a.extract??'');
 let mode=null;
 if(/\b(?:transcript|transcription|transcribe|captions|subtitles)\b|文字起こし|字幕|書き起こし/i.test(intent))mode='transcript';
 else if(/\b(?:ocr|read text|text recognition)\b|文字認識|OCR|画像内の文字/i.test(intent))mode='ocr';
 else if(/\b(?:media analysis|sample frames|video frames)\b|映像分析|フレーム抽出/i.test(intent))mode='sample';
 else if(!['pdf'].includes(ext))mode=/duration|codec|resolution|sample.rate|channels|length|再生時間|コーデック|解像度|サンプリング|チャンネル/i.test(intent)||['vtt','srt'].includes(ext)?'metadata':'header';
 if(!mode)return null;
 if(['vtt','srt'].includes(ext))mode='metadata';
 const language=/\bJapanese\b|日本語/i.test(intent)?'ja':/\bEnglish\b|英語/i.test(intent)?'en':'auto';
 const batch=/\bintervals=([0-9.,:]+)(?=\s|$)/i.exec(intent);
 if(/\bintervals\s*=/i.test(intent)){
  if(!batch||mode!=='transcript'||!/^(?:\d+(?:\.\d+)?:\d+(?:\.\d+)?)(?:,\d+(?:\.\d+)?:\d+(?:\.\d+)?){1,3}$/.test(batch[1]))return {url:a.url,mode:'transcript',language,maxChars:6000,startSeconds:-1,durationSeconds:0};
  return {url:a.url,mode:'transcript',language,maxChars:6000,intervals:batch[1].split(',').map(x=>{const [startSeconds,durationSeconds]=x.split(':').map(Number);return {startSeconds,durationSeconds}})};
 }
 const interval=/\bstartSeconds=(\d+(?:\.\d+)?)\s+durationSeconds=(\d+(?:\.\d+)?)/i.exec(intent);
 if(/\b(?:startSeconds|durationSeconds)\s*=/i.test(intent)&&!interval)return {url:a.url,mode:'transcript',language,maxChars:6000,startSeconds:-1,durationSeconds:0};
 return {url:a.url,mode,language,maxChars:6000,...(interval&&mode==='transcript'&&['wav','mp3','m4a','mp4','webm','ogg'].includes(ext)?{startSeconds:Number(interval[1]),durationSeconds:Number(interval[2])}:{})}
}
