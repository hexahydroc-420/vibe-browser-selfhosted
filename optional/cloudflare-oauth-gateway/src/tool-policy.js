import {validateSequence} from './action-sequence-policy.js';
// Explicit remote contract; never advertise a capability not accepted by the gateway.
export const POLICY_REV='2026-12-26-quality-r30';
const allowed=new Set(['navigate_page','list_pages','new_page','switch_to_page','close_page','click','fill','fill_form','type_text','scroll_page','wait_for','wait_for_url','wait_for_network_idle','wait_for_condition','web_fetch','list_network_requests','get_network_request','press_key','hover','drag','resize_page','list_console_messages','take_screenshot','take_snapshot','frame_snapshot','frame_search','frame_wait','frame_click','frame_fill','frame_disconnect','frame_json_capture','frame_json_search','get_yt_captions','media_control','research_article','research_links','research_images','research_tables','research_headings','research_search','research_metadata','research_media','research_frames','research_text','research_extract_batch','research_status','research_capture','research_batch_fetch','research_efficient_read','research_action_sequence','research_media_inspect','research_multi_search','dexter_visual','research_batch_snapshot','research_paginate','research_controls','research_control','research_structured','research_diff','research_pdf','research_connection','research_mcp_status','research_budget_status','research_archive_lookup','research_archive_read','research_archive_diff','research_archive_local','virtual_input','virtual_audio']);
const nttPublic=new Set(['ntt_check','ntt_check_batch','ntt_check_urls','ntt_check_tabs','ntt_resolve_postal','ntt_resolve_address','ntt_property_fetch']);
const nttPrivate=new Set(['ntt_job','ntt_job_status','ntt_job_list','ntt_recent','ntt_performance','ntt_worker_status']);
const hasNttScope=scopes=>Array.isArray(scopes)&&scopes.includes('ntt:research');
export const names=Object.freeze([...allowed,...nttPublic]);
export function allowedTool(name,scopes=[]){return typeof name==='string'&&(allowed.has(name)||nttPublic.has(name)||(hasNttScope(scopes)&&nttPrivate.has(name)))}
// This is deliberately a literal-only predicate grammar, not executable JavaScript.
export function safePredicate(expr){
 if(typeof expr!=='string'||expr.length>500)return false;
 const m=/^(?:document\.title|(?:window\.)?location\.href|document\.URL)\s*(===|==|\.includes\s*\()\s*(['"])([^'"\\]*)\2\s*(\))?\s*$/.exec(expr.trim());
 if(m)return m[1].startsWith('.includes')===Boolean(m[4]);
 return /^document\.body\.innerText\.includes\(\s*(['"])([^'"\\]{1,160})\1\s*\)$/.test(expr.trim());
}
function efficientPublicUrl(raw){
 try{if(typeof raw!=='string'||raw.length>4096)return false;const u=new URL(raw),h=u.hostname.toLowerCase().replace(/\.$/,'');return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password&&!u.port&&h.includes('.')&&!/^[\d.]+$|:|^\[/.test(h)&&!/(?:^|\.)(?:localhost|local|internal|home|lan|test|invalid|onion|arpa)$/.test(h)&&![...u.searchParams.keys()].some(k=>/token|secret|password|passwd|session|credential|auth|signature|api.?key|^code$|^state$/i.test(k));}catch{return false;}
}
function validEfficient(a){
 if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!['entries','maxChars','totalChars','timeoutMs','focus','bypassCache','archiveFallback','outputMode'].includes(k)))return false;
 if(!Array.isArray(a.entries)||a.entries.length<1||a.entries.length>12)return false;
 if(a.entries.some(e=>!e||typeof e!=='object'||Array.isArray(e)||Object.keys(e).some(k=>!['url','anchor','anchors','question','knownHash','offset','matchMode'].includes(k))||!efficientPublicUrl(e.url)||(e.anchor!==undefined&&(typeof e.anchor!=='string'||!e.anchor.trim()||e.anchor.length>200))||(e.anchors!==undefined&&(!Array.isArray(e.anchors)||e.anchors.length<1||e.anchors.length>6||e.anchors.some(x=>typeof x!=='string'||!x.trim()||x.length>200)))||(e.question!==undefined&&(typeof e.question!=='string'||!e.question.trim()||e.question.length>500))||(e.knownHash!==undefined&&(typeof e.knownHash!=='string'||!/^[0-9a-f]{64}$/.test(e.knownHash)))||(e.offset!==undefined&&(!Number.isInteger(e.offset)||e.offset<0||e.offset>500000))||(e.matchMode!==undefined&&!['excerpt','section','slice'].includes(e.matchMode))))return false;
 for(const [k,l,h] of [['maxChars',256,24000],['totalChars',1024,48000],['timeoutMs',1000,45000]])if(a[k]!==undefined&&(!Number.isInteger(a[k])||a[k]<l||a[k]>h))return false;
 return ['focus','bypassCache','archiveFallback'].every(k=>a[k]===undefined||typeof a[k]==='boolean')&&(a.outputMode===undefined||['full','compact'].includes(a.outputMode));
}
function exact(a,keys){return !!a&&typeof a==='object'&&!Array.isArray(a)&&Object.keys(a).every(k=>keys.includes(k))}
const ALLOWED_MEDIA_PARAMS=new Set(['name','format','fm','w','h','width','height','q','quality','fit','auto','dpr','crop','size']);
function strictPublic(s){return efficientPublicUrl(s)&&new URL(s).protocol==='https:'&&!new URL(s).search&&!new URL(s).hash}
function safeMediaUrl(s){if(!efficientPublicUrl(s))return false;const u=new URL(s);if(u.protocol!=='https:'||u.hash)return false;if(!u.search)return true;const es=[...u.searchParams.entries()];if(!es.length||es.length>4)return false;const seen=new Set();for(const [k,v] of es){const lk=k.toLowerCase();if(!ALLOWED_MEDIA_PARAMS.has(lk)||seen.has(lk)||!/^[a-z0-9_.,:-]{1,32}$/i.test(v))return false;seen.add(lk);}return true;}
function bounded(v,l,h){return Number.isInteger(v)&&v>=l&&v<=h}
function validMedia(a){
 if(!exact(a,['url','mode','language','maxChars','startSeconds','durationSeconds','subtitleUrl','allowApproximateSeek','intervals','subtitleCandidates','subtitlePageUrl','minSubtitleCoverage'])||!safeMediaUrl(a.url)||!['metadata','ocr','transcript','sample'].includes(a.mode??'metadata')||!['auto','ja','en'].includes(a.language??'auto')||(a.maxChars!==undefined&&!bounded(a.maxChars,256,12000)))return false;
 if(a.intervals!==undefined){
  if(a.startSeconds!==undefined||a.durationSeconds!==undefined||!Array.isArray(a.intervals)||a.intervals.length<2||a.intervals.length>4||a.intervals.some(x=>!exact(x,['startSeconds','durationSeconds'])||!Number.isFinite(x.startSeconds)||!Number.isFinite(x.durationSeconds))||a.intervals.reduce((n,x)=>n+x.durationSeconds,0)>60)return false;
  const {intervals,...base}=a;return intervals.every(x=>validMedia({...base,...x}));
 }
 if(a.startSeconds!==undefined||a.durationSeconds!==undefined){if(a.mode!=='transcript'||!Number.isFinite(a.startSeconds)||a.startSeconds<0||a.startSeconds>86400||!Number.isFinite(a.durationSeconds)||a.durationSeconds<.25||a.durationSeconds>30||!strictPublic(a.url)||!/\.(wav|mp3|m4a|mp4|webm|ogg)$/i.test(new URL(a.url).pathname))return false}
 if(a.allowApproximateSeek!==undefined&&(typeof a.allowApproximateSeek!=='boolean'||a.allowApproximateSeek&&(a.mode!=='transcript'||a.startSeconds===undefined||!/\.mp3$/i.test(new URL(a.url).pathname))))return false;
 const subtitle=u=>strictPublic(u)&&/\.(vtt|srt)$/i.test(new URL(u).pathname);
 if(a.subtitleUrl!==undefined&&!(a.mode==='transcript'&&a.startSeconds!==undefined&&subtitle(a.subtitleUrl)))return false;
 if(a.subtitleCandidates!==undefined&&(a.subtitleUrl!==undefined||a.mode!=='transcript'||a.startSeconds===undefined||!Array.isArray(a.subtitleCandidates)||a.subtitleCandidates.length<1||a.subtitleCandidates.length>4||a.subtitleCandidates.some(x=>!exact(x,['url','language','default'])||!subtitle(x.url)||!['ja','en','und'].includes(x.language)||x.default!==undefined&&typeof x.default!=='boolean')||new Set(a.subtitleCandidates.map(x=>x.url)).size!==a.subtitleCandidates.length))return false;
 if(a.subtitlePageUrl!==undefined&&(!strictPublic(a.subtitlePageUrl)||a.subtitleUrl!==undefined||a.subtitleCandidates!==undefined||a.mode!=='transcript'||a.startSeconds===undefined))return false;
 if(a.minSubtitleCoverage!==undefined&&(!Number.isFinite(a.minSubtitleCoverage)||a.minSubtitleCoverage<0||a.minSubtitleCoverage>1||a.mode!=='transcript'||a.startSeconds===undefined||!(a.subtitleUrl||a.subtitleCandidates||a.subtitlePageUrl)))return false;
 return true
}
const FALLBACK_REASONS=['external_unavailable','external_insufficient','serp_verification','regional_exact'];
function validSearch(a){
 if(!exact(a,['queries','engines','maxPerEngine','maxChars','fallbackReason'])||(a.fallbackReason!==undefined&&!FALLBACK_REASONS.includes(a.fallbackReason))||!Array.isArray(a.queries)||a.queries.length<1||a.queries.length>2||a.queries.some(q=>typeof q!=='string'||!q.trim()||q.length>300||/[\x00-\x1f]/.test(q)))return false;
 const e=a.engines??['google','bing','brave'];
 return Array.isArray(e)&&e.length>=1&&e.length<=4&&new Set(e).size===e.length&&e.every(x=>['google','bing','brave','startpage','yahoo'].includes(x))&&(a.maxPerEngine===undefined||bounded(a.maxPerEngine,1,8))&&(a.maxChars===undefined||bounded(a.maxChars,2000,24000))
}
function validDexter(a){
 if(!exact(a,['action','backend','tabId','target','execute','expectedText','profileTimings','bounds']))return false;
 if(a.action==='status')return Object.keys(a).length===1;
 if(!['locate','click'].includes(a.action)||!['auto','native','webgpu'].includes(a.backend)||!Number.isSafeInteger(a.tabId)||a.tabId<1||typeof a.target!=='string'||!a.target.trim()||a.target.length>100||/["\x00-\x1f]/.test(a.target)||(a.profileTimings!==undefined&&typeof a.profileTimings!=='boolean'))return false;
 if(a.bounds!==undefined&&(!Array.isArray(a.bounds)||a.bounds.length!==4||!a.bounds.every((x,i)=>bounded(x,i<2?0:1,8192))||a.bounds[0]+a.bounds[2]>8192||a.bounds[1]+a.bounds[3]>8192))return false;
 if(a.action==='locate')return (a.execute===undefined||a.execute===false)&&a.expectedText===undefined;
 return a.backend==='auto'&&a.execute===true&&typeof a.expectedText==='string'&&!!a.expectedText.trim()&&a.expectedText.length<=200
}
function validBudget(a){
 if(!exact(a??{},['fresh','includeUsageLists']))return false;
 return (a?.fresh===undefined||typeof a.fresh==='boolean')&&(a?.includeUsageLists===undefined||typeof a.includeUsageLists==='boolean');
}
function validArchiveLookup(a){
 if(!exact(a,['url','target','providers','maxResults','dedupe','forceRefresh'])||!efficientPublicUrl(a.url))return false;
 if(a.target!==undefined&&(typeof a.target!=='string'||a.target.length>32))return false;
 if(a.providers!==undefined&&(typeof a.providers!=='string'||a.providers.length>100))return false;
 if(a.maxResults!==undefined&&!bounded(a.maxResults,1,30))return false;
 return ['dedupe','forceRefresh'].every(k=>a[k]===undefined||typeof a[k]==='boolean');
}
function validArchiveRead(a){
 if(!exact(a,['url','archiveUrl','target','providers','query','maxChars','offset','matchMode','renderMode','forceRefresh']))return false;
 if(!a.url&&!a.archiveUrl)return false;
 if(a.url!==undefined&&!efficientPublicUrl(a.url))return false;
 if(a.archiveUrl!==undefined&&!efficientPublicUrl(a.archiveUrl))return false;
 if(a.target!==undefined&&(typeof a.target!=='string'||a.target.length>32))return false;
 if(a.providers!==undefined&&(typeof a.providers!=='string'||a.providers.length>100))return false;
 if(a.query!==undefined&&(typeof a.query!=='string'||a.query.length>500))return false;
 if(a.maxChars!==undefined&&!bounded(a.maxChars,256,24000))return false;
 if(a.offset!==undefined&&!bounded(a.offset,0,500000))return false;
 if(a.matchMode!==undefined&&!['excerpt','section','slice'].includes(a.matchMode))return false;
 if(a.renderMode!==undefined&&!['auto','http','browser'].includes(a.renderMode))return false;
 return a.forceRefresh===undefined||typeof a.forceRefresh==='boolean';
}
function validArchiveDiff(a){
 if(!exact(a,['url','before','after','providers','maxCharsPerVersion','maxDiffChars'])||!efficientPublicUrl(a.url))return false;
 if(typeof a.before!=='string'||!a.before.trim()||a.before.length>32)return false;
 if(a.after!==undefined&&(typeof a.after!=='string'||!a.after.trim()||a.after.length>32))return false;
 if(a.providers!==undefined&&(typeof a.providers!=='string'||a.providers.length>100))return false;
 if(a.maxCharsPerVersion!==undefined&&!bounded(a.maxCharsPerVersion,2000,80000))return false;
 return a.maxDiffChars===undefined||bounded(a.maxDiffChars,1024,32000);
}
function validArchiveLocal(a){
 // Remote OAuth clients may only use read-only local archive actions (no save_public / save_wayback / index_sync)
 if(!exact(a,['action','archiveId','compareArchiveId','query','urlFilter','url','limit','maxChars','offset','matchMode','maxDiffChars']))return false;
 if(!['list','search','read','diff'].includes(a.action))return false;
 if(a.archiveId!==undefined&&(typeof a.archiveId!=='string'||a.archiveId.length>120))return false;
 if(a.compareArchiveId!==undefined&&(typeof a.compareArchiveId!=='string'||a.compareArchiveId.length>120))return false;
 if(a.query!==undefined&&(typeof a.query!=='string'||a.query.length>500))return false;
 if(a.urlFilter!==undefined&&(typeof a.urlFilter!=='string'||a.urlFilter.length>300))return false;
 if(a.url!==undefined&&!efficientPublicUrl(a.url))return false;
 if(a.limit!==undefined&&!bounded(a.limit,1,50))return false;
 if(a.maxChars!==undefined&&!bounded(a.maxChars,256,24000))return false;
 if(a.offset!==undefined&&!bounded(a.offset,0,500000))return false;
 if(a.matchMode!==undefined&&!['excerpt','section','slice'].includes(a.matchMode))return false;
 return a.maxDiffChars===undefined||bounded(a.maxDiffChars,1024,32000);
}
export function rejectCall(msg,scopes=[]){
 if(msg?.method!=='tools/call')return false;
 const name=msg.params?.name;
 if(!allowedTool(name,scopes)||(name==='wait_for_condition'&&!safePredicate(msg.params?.arguments?.expression)))return true;
 const a=msg.params?.arguments;
 if(name==='research_action_sequence'){try{validateSequence(a);return false}catch{return true}}
 if(name==="research_efficient_read")return !validEfficient(a); if(name==="research_media_inspect")return !validMedia(a); if(name==="research_multi_search")return !validSearch(a); if(name==="dexter_visual")return !validDexter(a);
 if(name==="research_budget_status")return !validBudget(a); if(name==="research_archive_lookup")return !validArchiveLookup(a); if(name==="research_archive_read")return !validArchiveRead(a); if(name==="research_archive_diff")return !validArchiveDiff(a); if(name==="research_archive_local")return !validArchiveLocal(a);
 if(nttPublic.has(name)||nttPrivate.has(name)){
  if(!a||typeof a!=='object'||Array.isArray(a))return true;
  if(name==='ntt_check_batch'&&(!Array.isArray(a.requests)||a.requests.length<1||a.requests.length>(hasNttScope(scopes)?100:8)))return true;
  if(name==='ntt_check_batch'&&!hasNttScope(scopes)&&a.job_id!==undefined)return true;
  if(!hasNttScope(scopes)&&a.execution_target!==undefined&&a.execution_target!=='auto')return true;
  return false;
 }
 if(name==='virtual_input'||name==='virtual_audio'){
  if(!a||typeof a!=='object'||Array.isArray(a)||!Number.isSafeInteger(a.tabId)||a.tabId<0||(a.pageId!==undefined&&a.pageId!==a.tabId))return true;
  if(name==='virtual_input')return (a.engine!==undefined&&!['dom','cdp'].includes(a.engine))||(a.engine==='cdp'&&((a.frameId??0)!==0||!Array.isArray(a.steps)||a.steps.some(s=>s?.button&&s.button!=='left')))||!Array.isArray(a.steps)||a.steps.length<1||a.steps.length>40;
  return (a.codec!==undefined&&!['opus','aac','mp3','flac','wav'].includes(a.codec))||(a.profile!==undefined&&!['ultralow','voice','balanced','music','high','premium','lossless'].includes(a.profile))||(a.bitrate!==undefined&&(!Number.isInteger(a.bitrate)||a.bitrate<12||a.bitrate>256))||(a.channels!==undefined&&![0,1,2].includes(a.channels))||(a.sampleRate!==undefined&&![16000,24000,48000].includes(a.sampleRate))||(a.bitrateMode!==undefined&&!['variable','constant'].includes(a.bitrateMode))||!['status','extract','record','stream_start','stream_read','stream_stop','stream_status'].includes(a.action)||(a.targetBytes!==undefined&&(a.action!=='extract'||!Number.isInteger(a.targetBytes)||a.targetBytes<4000||a.targetBytes>700000))||((a.action==='record'||String(a.action).startsWith('stream_'))&&((a.codec!==undefined&&a.codec!=='opus')||a.profile==='lossless'))||(String(a.action).startsWith('stream_')&&a.action!=='stream_start'&&(typeof a.streamId!=='string'||!/^[0-9a-f-]{36}$/i.test(a.streamId)))||(a.delivery!==undefined&&!['analysis','base64','audio'].includes(a.delivery))||(a.delivery==='audio'&&!['extract','record'].includes(a.action));
 }
 return false;
}
function project(o,scopes=[]){
 if(Array.isArray(o))return o.map(x=>project(x,scopes));
 if(o?.result&&Object.hasOwn(o.result,'tools')){
   if(!Array.isArray(o.result.tools))throw Error('Invalid tools list');
   o.result.tools=o.result.tools.filter(t=>allowedTool(t?.name,scopes)).map(t=>{
   if(nttPublic.has(t.name)&&!hasNttScope(scopes)){
     const props={...t.inputSchema?.properties};
     if(props.execution_target)props.execution_target={...props.execution_target,enum:['auto'],default:'auto'};
     if(t.name==='ntt_check_batch'){delete props.job_id;props.requests={...props.requests,maxItems:8};return {...t,description:'NTT東日本公式の確認済み住所1〜8件を共通エンジンで照会。大規模永続ジョブには追加のntt:research権限が必要。',inputSchema:{...t.inputSchema,properties:props},annotations:{...t.annotations,readOnlyHint:true}};}
     return {...t,inputSchema:{...t.inputSchema,properties:props}};
   }
   if(t.name==='dexter_visual'){
 const props={...t.inputSchema?.properties};delete props.localGuard;delete props.destination;delete props.scrollToTarget;
 props.action={...props.action,enum:['status','locate','click']};props.backend={...props.backend,enum:['auto','native','webgpu'],default:'auto'};
 return {...t,description:'Owned background tab only. Explicit backend required for locate or click. Click requires auto backend, execute=true and literal expectedText. Strict visual and document guards; no drag, hover, warmup or unload.',inputSchema:{...t.inputSchema,properties:props,additionalProperties:false}}
 }
 if(t.name==='research_archive_local'){
 const props={...t.inputSchema?.properties};delete props.urls;delete props.compression;delete props.level;
 props.action={...props.action,enum:['list','search','read','diff']};
 return {...t,description:'Read-only query, BM25 full-text search, read, and diff over locally archived MHTML snapshots (mutating save_public/save_wayback disabled remotely).',inputSchema:{...t.inputSchema,properties:props,additionalProperties:false},annotations:{...t.annotations,readOnlyHint:true}};
 }
 if(t.name!=='virtual_input'&&t.name!=='virtual_audio')return t;
   const props={...t.inputSchema?.properties};
   if(t.name==='virtual_input'){if(props.engine)props.engine={...props.engine,enum:['dom','cdp']};}
   else {if(props.action)props.action={...props.action,enum:['status','extract','record','stream_start','stream_read','stream_stop','stream_status']};if(props.delivery)props.delivery={...props.delivery,enum:['analysis','base64','audio']};}
   return {...t,inputSchema:{...t.inputSchema,properties:props},description:t.name==='virtual_input'?'Background-only DOM or explicit CDP focus-emulated input on AI-created tabs. No OS input; remote CDP left button only.':'Silent, same-origin audio extraction on explicit AI-created background tabs. Opus default; AAC, MP3, FLAC and WAV; configurable bitrate, profile, channels and sample rate. Analysis, base64 or native MCP audio; record and ordered stream chunks from already-playing muted media (Opus only).'};
 }).sort((a,b)=>(a.name<b.name?-1:a.name>b.name?1:0));
  const priorMeta=o.result._meta&&typeof o.result._meta==='object'&&!Array.isArray(o.result._meta)?o.result._meta:{};
  o.result._meta={ttlMs:o.result.tools.length>0?300000:5000,cacheScope:'private',...priorMeta,deterministicOrder:true};
 }
 return o;
}
export function filterToolResponse(body,ct,scopes=[]){
 if(ct.includes('text/event-stream')){
   // Handle standard MCP SSE records, including multi-line data, without
   // returning unparsed tool definitions on a parse error.
   return body.replace(/\r\n/g,'\n').split('\n\n').map(record=>{
     const lines=record.split('\n');const data=lines.filter(l=>l.startsWith('data:'));
     if(!data.length)return record;
     const raw=data.map(l=>l.slice(5).replace(/^ /,'')).join('\n');
     if(!raw.trim())return record;
     const obj=project(JSON.parse(raw),scopes);
     const first=lines.findIndex(l=>l.startsWith('data:'));
     return [...lines.slice(0,first),'data: '+JSON.stringify(obj),...lines.slice(first).filter(l=>!l.startsWith('data:'))].join('\n');
   }).join('\n\n');
 }
 return JSON.stringify(project(JSON.parse(body),scopes));
}


// Convert only a single explicit extract result with a bounded, validated audio payload.
export function nativeAudioRequest(payload){
 if(Array.isArray(payload)||payload?.method!=='tools/call'||payload.params?.name!=='virtual_audio'||!['extract','record'].includes(payload.params?.arguments?.action)||payload.params.arguments.delivery!=='audio')return null;
 return {id:payload.id,body:JSON.stringify({...payload,params:{...payload.params,arguments:{...payload.params.arguments,delivery:'base64'}}})};
}
export function nativeAudioResponse(body,ct,id){
 function convert(o){
  if(o?.id!==id||o.error||o.result?.isError)return o;
  const c=o.result?.content;if(!Array.isArray(c)||c.length!==1||c[0].type!=='text')throw Error('Unexpected audio response');
  const m=JSON.parse(c[0].text),data=m.data;
  const types={'audio/webm':'opus','audio/ogg':'opus','audio/aac':'aac','audio/mpeg':'mp3','audio/flac':'flac','audio/wav':'wav'};
  if(!['direct-offline','live-media'].includes(m.source)||(m.source==='live-media'&&!['audio/webm','audio/ogg'].includes(m.mimeType))||!Object.hasOwn(types,m.mimeType)||(m.codec!==undefined&&m.codec!==types[m.mimeType])||m.encoding!=='base64'||typeof data!=='string'||data.length>933336||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))throw Error('Invalid audio result');
  const bytes=atob(data),b0=bytes.charCodeAt(0),b1=bytes.charCodeAt(1);
  const valid=m.mimeType==='audio/wav'?bytes.slice(0,4)==='RIFF'&&bytes.slice(8,12)==='WAVE':m.mimeType==='audio/webm'?bytes.slice(0,4)===String.fromCharCode(26,69,223,163):m.mimeType==='audio/ogg'?bytes.slice(0,4)==='OggS'&&bytes.slice(0,128).includes('OpusHead'):m.mimeType==='audio/flac'?bytes.slice(0,4)==='fLaC':m.mimeType==='audio/aac'?b0===255&&(b1&246)===240:m.mimeType==='audio/mpeg'?bytes.slice(0,3)==='ID3'||b0===255&&(b1&224)===224:false;
  if(bytes.length!==m.bytes||bytes.length>700000||!valid)throw Error('Invalid audio container');
  delete m.data;delete m.encoding;
  o.result.content=[{type:'text',text:JSON.stringify(m)},{type:'audio',mimeType:m.mimeType,data}];return o;
 }
 if(ct.includes('text/event-stream'))return body.replace(/\r\n/g,'\n').split('\n\n').map(record=>{
   const lines=record.split('\n'),data=lines.filter(l=>l.startsWith('data:'));if(!data.length)return record;
   const raw=data.map(l=>l.slice(5).replace(/^ /,'')).join('\n');if(!raw.trim())return record;
   const obj=convert(JSON.parse(raw)),first=lines.findIndex(l=>l.startsWith('data:'));
   return [...lines.slice(0,first),'data: '+JSON.stringify(obj),...lines.slice(first).filter(l=>!l.startsWith('data:'))].join('\n');
 }).join('\n\n');
 return JSON.stringify(convert(JSON.parse(body)));
}