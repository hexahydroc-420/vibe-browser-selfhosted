// Read-only, bounded batch operations. No automatic authenticated navigation.
import {lookup} from 'node:dns/promises';
import {publicUrl,publicResearch,publicIPv4} from './research-public.bundle.mjs';
const make=(name,description,properties,required)=>({name,description,inputSchema:{type:'object',properties,required}});
const common={maxChars:{type:'integer',minimum:256,maximum:12000,default:6000},timeoutMs:{type:'integer',minimum:1000,maximum:45000,default:30000}};
export const batchSchemas=[
 make('research_batch_fetch','Fetch 1-6 explicit public HTTP(S) URLs. Browser mode uses existing HTTP fetch without navigation; pinned mode uses DNS-pinned public HTTP; rendered mode explicitly opens temporary background tabs in the current browser, snapshots and closes only the created tabs. Never use rendered as an automatic retry for denied access.',{urls:{type:'array',items:{type:'string'},minItems:1,maxItems:6},...common,mode:{type:'string',enum:['browser','pinned','rendered'],default:'browser'},bypassCache:{type:'boolean',default:false,description:'Pinned mode only: request unconditional fresh HTML instead of conditional validation.'}},['urls']),
 make('research_batch_snapshot','Read snapshots of 1-6 explicit existing tabs without navigation or clicks.',{tabIds:{type:'array',items:{type:'integer'},minItems:1,maxItems:6},format:{type:'string',enum:['markdown','accessibility_tree','aria'],default:'markdown'},compact:{type:'boolean'},maxDepth:{type:'integer',minimum:1,maximum:30},scopeSelector:{type:'string',maxLength:500},changedOnly:{type:'boolean'},...common},['tabIds'])
];
const text=r=>(r?.content??[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');
const reply=o=>({content:[{type:'text',text:JSON.stringify(o)}],isError:o.results.every(x=>!x.ok)});
function looksBinary(s){if(!s||s.length<12)return false;const h=s.slice(0,64);if(h.startsWith('\uFFFD\uFFFD\uFFFD')||h.startsWith('\u0089PNG')||h.startsWith('\uFFFDPNG')||/^GIF8[79]a/.test(h)||(h.startsWith('RIFF')&&h.slice(8,12)==='WEBP'))return true;const sample=s.slice(0,256);let bad=0;for(let i=0;i<sample.length;i++){const c=sample.charCodeAt(i);if(c===0xFFFD||c===0||(c<32&&c!==9&&c!==10&&c!==13))bad++;}return sample.length>=32&&bad/sample.length>0.15;}
function normalized(r){const raw=text(r).trim();if(r?.isError)return {ok:false,error:'Upstream read failed'};if(!raw)return {ok:false,error:'Empty upstream response'};try{const p=JSON.parse(raw);if(p?.success===false)return {ok:false,error:'Upstream refused or failed'};if(p?.success===true&&typeof p.content==='string'){if(!p.content.trim())return {ok:false,error:'Empty upstream response'};if(looksBinary(p.content))return {ok:false,error:'Binary media response; use research_media_inspect'};return {ok:true,text:p.content};}}catch{}if(looksBinary(raw.replace(/^Fetched \S+\s*/,'')))return {ok:false,error:'Binary media response; use research_media_inspect'};return {ok:true,text:raw};}
export async function runResearchBatch(name,args,bridge,deps={}){
 if(!batchSchemas.some(t=>t.name===name))return null;
 const fetch=name==='research_batch_fetch',values=fetch?args.urls:args.tabIds;
 if(!Array.isArray(values)||values.length<1||values.length>6||new Set(values).size!==values.length||values.some(v=>fetch?!publicUrl(v):!Number.isSafeInteger(v)||v<=0))throw Error('Invalid explicit batch targets');
 const max=args.maxChars??6000;if(!Number.isInteger(max)||max<256||max>12000)throw Error('Invalid maxChars');
 const budget=args.timeoutMs??30000;if(!Number.isInteger(budget)||budget<1000||budget>45000)throw Error('Invalid timeoutMs');
 if(args.bypassCache!==undefined&&typeof args.bypassCache!=='boolean')throw Error('Invalid bypassCache');
 const mode=args.mode??'browser';if(!['browser','pinned','rendered'].includes(mode))throw Error('Invalid mode');
 const format=args.format??'markdown';if(!['markdown','accessibility_tree','aria'].includes(format))throw Error('Invalid format');
 const snapOpts={};if(!fetch){if(args.compact!==undefined){if(typeof args.compact!=='boolean')throw Error('Invalid compact');snapOpts.compact=args.compact;}if(args.changedOnly!==undefined){if(typeof args.changedOnly!=='boolean')throw Error('Invalid changedOnly');snapOpts.changedOnly=args.changedOnly;}if(args.maxDepth!==undefined){if(!Number.isInteger(args.maxDepth)||args.maxDepth<1||args.maxDepth>30)throw Error('Invalid maxDepth');snapOpts.maxDepth=args.maxDepth;}if(args.scopeSelector!==undefined){if(typeof args.scopeSelector!=='string'||!args.scopeSelector.trim()||args.scopeSelector.length>500)throw Error('Invalid scopeSelector');snapOpts.scopeSelector=args.scopeSelector;}}
 const deadline=performance.now()+budget,results=new Array(values.length);let index=0;
 if(fetch&&mode==='rendered')return renderedBatch(values,max,deadline,bridge,deps);
 async function worker(){while(index<values.length){const i=index++,v=values[i],start=performance.now(),remaining=Math.floor(deadline-start);if(remaining<=0){results[i]={target:v,ok:false,error:'Batch deadline reached',elapsedMs:0};continue;}try{
 const timeout=Math.min(remaining,bridge.timeoutMs??15000,fetch?15000:10000);let n;
 if(fetch&&mode==='pinned'){const p=await (deps.publicResearch??publicResearch)({url:v},{timeoutMs:timeout,bypassCache:args.bypassCache===true});n=p.ok&&p.text?.trim()?{ok:true,text:p.text,finalUrl:p.final_url,cacheStatus:p.cache_status}:{ok:false,error:p.errorCode??'No usable public text'};}
 else {const r=await bridge.callTool(fetch?'web_fetch':'take_snapshot',fetch?{url:v}:{pageId:v,format,...snapOpts},timeout);n=normalized(r);}
 results[i]={target:v,ok:n.ok,...(n.ok?{text:n.text.slice(0,max),truncated:n.text.length>max,...(n.finalUrl?{finalUrl:n.finalUrl}:{}),...(n.cacheStatus?{cacheStatus:n.cacheStatus}:{})}:{error:n.error}),elapsedMs:Math.round(performance.now()-start)};
 }catch{results[i]={target:v,ok:false,error:'Upstream read failed',elapsedMs:Math.round(performance.now()-start)};}}}
 // Keep debugger snapshot serial; existing extension HTTP fetch supports bounded concurrency.
 await Promise.all(Array.from({length:Math.min(values.length,fetch?4:1)},worker));return reply({mode:fetch?mode:'snapshot',elapsedMs:Math.round(budget-(deadline-performance.now())),results});
}

function ids(r){if(r?.isError)throw Error('Tab list unavailable');const t=text(r);if(!/Found \d+ page\(s\):/.test(t))throw Error('Unrecognized tab list');return new Set([...t.matchAll(/^Page (\d+)(?: \[ACTIVE\])?:/gm)].map(m=>Number(m[1])));}
function createdId(r){if(r?.isError)return null;const m=/^Successfully created new background(?: blank)? page \(ID:\s*(\d+)\)/i.exec(text(r).trim());const n=Number(m?.[1]);return Number.isSafeInteger(n)&&n>0?n:null;}
async function initialPublicDNS(url){const a=await lookup(new URL(url).hostname,{family:4,all:true,verbatim:true});return a.length>0&&a.every(x=>publicIPv4(x.address));}
export function visibleProseLength(text){
 return String(text??'').split('\n').reduce((n,line)=>{
  const s=line.trim();
  if(!s||/^[-*+]?\s*\[.*\]\(.*\)(?:\s+uid=[A-Za-z0-9]+)?$/.test(s)||/^-{3,}$/.test(s))return n;
  const clean=s.replace(/\buid=[A-Za-z0-9]+\b/g,'').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/^#+\s*/,'').replace(/\s+/g,' ').trim();
  return clean.length>=25?n+clean.length:n;
 },0);
}
export function needsRenderSettle(text){
 const prose=visibleProseLength(text);
 if(prose<350)return true;
 return prose<1200&&/(?:loading\.{0,3}|読み込み中|initializing|please wait)/i.test(String(text??''));
}
async function renderedBatch(values,max,deadline,bridge,deps){
 const results=[],owned=new Set();const started=performance.now();
 let baseline;
 try{baseline=ids(await bridge.callTool('list_pages',{},Math.min(5000,Math.max(1,deadline-performance.now()))));}
 catch{return reply({mode:'rendered',elapsedMs:Math.round(performance.now()-started),results:values.map(target=>({target,ok:false,error:'Could not establish tab ownership baseline'}))});}
 for(const target of values){const start=performance.now();let tabId=null;let item={target,ok:false};const left=()=>Math.floor(deadline-performance.now());
  try{
   if(left()<1000)throw Error('Batch deadline reached');
   if(!await (deps.initialPublicDNS??initialPublicDNS)(target))throw Error('Initial public DNS check failed');
   if(left()<1000)throw Error('Batch deadline reached');
   const opened=await bridge.callTool('new_page',{focus:false,waitForReady:false},Math.min(5000,left()));
   const candidate=createdId(opened);
   if(!candidate||baseline.has(candidate)||owned.has(candidate))throw Error('Could not prove new tab ownership; no automatic close');
   tabId=candidate;owned.add(tabId);
   if(left()<1000)throw Error('Batch deadline reached');
   const present=ids(await bridge.callTool('list_pages',{},Math.min(5000,left())));
   if(!present.has(tabId))throw Error('Created tab unavailable');
   if(left()<1000)throw Error('Batch deadline reached');
   const navTimeout=Math.min(25000,left());
   const nav=await bridge.callTool('navigate_page',{type:'url',pageId:tabId,url:target,timeoutMs:navTimeout},navTimeout+500);
   if(nav?.isError)throw Error('Rendered navigation failed');
   if(left()<1000)throw Error('Batch deadline reached');
   const snap0=normalized(await bridge.callTool('take_snapshot',{pageId:tabId,format:'markdown'},Math.min(10000,left())));
   if(!snap0.ok)throw Error(snap0.error);
   let snap=snap0,settled=false;
   if(needsRenderSettle(snap0.text)&&left()>=2500){
    const waitMs=Math.min(3500,left()-1500);
    if(waitMs>=500){
     try{await bridge.callTool('wait_for_network_idle',{tabId,idleMs:600,timeout:waitMs},waitMs+500);}catch{}
     if(left()>=1000){
      try{
       const snap1=normalized(await bridge.callTool('take_snapshot',{pageId:tabId,format:'markdown'},Math.min(10000,left())));
       if(snap1.ok&&(visibleProseLength(snap1.text)>visibleProseLength(snap0.text)||(visibleProseLength(snap1.text)===visibleProseLength(snap0.text)&&snap1.text.length>snap0.text.length))){snap=snap1;settled=true;}
      }catch{}
     }
    }
   }
   item={target,ok:true,text:snap.text.slice(0,max),truncated:snap.text.length>max,...(settled?{settled:true}:{})};
  }catch(e){item.error=['Batch deadline reached','Initial public DNS check failed','Could not prove new tab ownership; no automatic close','Created tab unavailable','Rendered navigation failed','Empty upstream response','Upstream read failed','Upstream refused or failed'].includes(e.message)?e.message:'Rendered read failed';}
  finally{if(tabId!==null){try{const c=await bridge.callTool('close_page',{pageId:tabId},5000);const present=ids(await bridge.callTool('list_pages',{},5000));item.cleanup=present.has(tabId)?'tab_still_present':'closed';if(c?.isError&&item.cleanup==='closed')item.cleanup='already_closed';}catch{item.cleanup='unverified';}}}
  item.elapsedMs=Math.round(performance.now()-start);results.push(item);
 }
 return reply({mode:'rendered',elapsedMs:Math.round(performance.now()-started),results});
}
