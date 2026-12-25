import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import WebSocket from 'ws';
import { captureJson, extractRows, validateCapture, searchRows, matchesOperation } from './frame-json-recovery.js';

const DEFAULT_PROFILE=path.join(process.env.LOCALAPPDATA||'', 'Microsoft','Edge Beta','User Data');
const norm=s=>String(s||'').toLowerCase().replace(/-/g,'_');
const sameBase=(a,b)=>{try{const x=new URL(a),y=new URL(b);return x.origin===y.origin&&x.pathname===y.pathname;}catch{return a===b;}};
const textOf=r=>r?.content?.filter(x=>x.type==='text').map(x=>x.text).join('\n')||'';
const reply=(text,isError=false)=>({content:[{type:'text',text}],isError});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const ERR='Frame recovery: ';
const MAX_FRAMES=32;
const REF_TTL=300000, CACHE_TTL=120000, DEFAULT_IDLE=1800000;
class CDP {
  constructor(ws){this.ws=ws;this.seq=0;this.pending=new Map();this.events=new Set();this.sessions=new Map();this.rootIds=new Set();this.open=true;this.last=Date.now();
    ws.on('message',d=>{let m;try{m=JSON.parse(d)}catch{return}
      if(m.id){const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);clearTimeout(p.t);m.error?p.reject(Error(m.error.message)):p.resolve(m.result||{});return}
      if(m.method==='Target.attachedToTarget'&&m.params?.targetInfo?.type==='iframe'){
        const sid=m.params.sessionId;this.sessions.set(sid,{parent:m.sessionId,info:m.params.targetInfo});
        // Child OOPIFs themselves may own further OOPIF targets.
        this.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true,filter:[{type:'iframe'},{exclude:true}]},sid,2500).catch(()=>{});
      }
      if(m.method==='Target.detachedFromTarget')this.sessions.delete(m.params?.sessionId);
      for(const fn of this.events){try{fn(m)}catch{}}
    });
    ws.on('close',()=>{this.open=false;for(const p of this.pending.values()){clearTimeout(p.t);p.reject(Error('CDP disconnected'))}this.pending.clear()});
    ws.on('error',()=>{});
  }
  send(method,params={},sessionId,timeout=5000){if(!this.open)return Promise.reject(Error('CDP disconnected'));this.last=Date.now();return new Promise((resolve,reject)=>{
    const id=++this.seq,t=setTimeout(()=>{this.pending.delete(id);reject(Error(method+' timeout'))},timeout);t.unref?.();
    this.pending.set(id,{resolve,reject,t});try{this.ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}))}catch(e){clearTimeout(t);this.pending.delete(id);reject(e)}
  })}
  close(){this.open=false;try{this.ws.terminate()}catch{}}
}
async function connect(profile=DEFAULT_PROFILE,timeout=8000,maxPayload=16*1024*1024){ if(!Number.isSafeInteger(maxPayload)||maxPayload<1024||maxPayload>128*1024*1024)throw Error("Invalid CDP message limit");
  const lines=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').trim().split(/\r?\n/);
  const port=Number(lines[0]),ep=lines[1];
  if(!Number.isInteger(port)||port<1||port>65535||!/^\/devtools\/browser\/[a-zA-Z0-9_-]+$/.test(ep||''))throw Error('Invalid or unavailable local Edge debugging endpoint');
  const ws=new WebSocket('ws://127.0.0.1:'+port+ep,{handshakeTimeout:timeout,maxPayload,perMessageDeflate:false});
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject)});
  return new CDP(ws);
}
export function tabInfo(text,id){
  if(!Number.isSafeInteger(id)||id<=0)return null;
  for(const line of text.split(/\r?\n/)){const m=/^Page (\d+)(?: \[ACTIVE\])?: "(.*)" - (\S+)\s*$/.exec(line);
    if(m&&Number(m[1])===id){let u;try{u=new URL(m[3])}catch{return null}
      if(!['https:','http:'].includes(u.protocol)||u.username||u.password)return null;
      return {id,title:m[2],url:u.href};
    }}
  return null;
}
export function selectTarget(list,tab){
  const matching=list.filter(t=>t.type==='page'&&t.url===tab.url);
  if(matching.length===1)return matching[0];
  const exact=matching.filter(t=>t.title===tab.title);
  if(exact.length===1)return exact[0];
  throw Error(matching.length?'Ambiguous identical tabs; close duplicate or use native controls':'Vibe tab not present in approved local Edge profile');
}
// This function is shipped code, not caller-supplied JS. Read visible DOM only.
function inspectDocument(limit,controlsLimit,query){
  const body=document.body;
  function visible(e){if(!e||!e.isConnected||e.closest('[hidden],[inert],[aria-hidden="true"]'))return false;
    const s=getComputedStyle(e);return s.visibility!=='hidden'&&s.visibility!=='collapse'&&s.display!=='none'&&e.getClientRects().length>0;}
  function label(e){return String(e.getAttribute('aria-label')||e.getAttribute('placeholder')||
    (e.labels&&Array.from(e.labels).map(x=>x.innerText).join(' '))||e.innerText||e.getAttribute('title')||e.getAttribute('name')||'').replace(/\s+/g,' ').trim().slice(0,180)}
  function selector(e){const parts=[];while(e&&e.nodeType===1){let j=1,p=e.previousElementSibling;while(p){if(p.localName===e.localName)j++;p=p.previousElementSibling}parts.unshift(e.localName+':nth-of-type('+j+')');e=e.parentElement;}return parts.join(' > ')}
  function safeControl(e){return visible(e)&&!e.disabled&&!e.closest('[aria-disabled="true"]')&&!(e.tagName==='INPUT'&&['password','file','hidden'].includes(String(e.type).toLowerCase()))}
  const all=Array.from(document.querySelectorAll('button,input,select,textarea,a[href],[role="button"],[role="textbox"],[role="checkbox"],[role="combobox"],[contenteditable="true"]')).filter(safeControl);
  const controls=all.slice(0,controlsLimit).map(e=>({selector:selector(e),tag:e.tagName,type:e.type||'',label:label(e),role:e.getAttribute('role')||''}));
  const allText=body?.innerText||'';
  const lines=allText.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const needles=(query||[]).map(x=>x.toLocaleLowerCase());
  const hits=needles.length?lines.map((line,i)=>({line,i})).filter(x=>needles.some(n=>x.line.toLocaleLowerCase().includes(n))):[];
  const matches=hits.slice(0,100).map(x=>({line:x.line.slice(0,700),context:lines.slice(Math.max(0,x.i-1),x.i+2).join(' / ').slice(0,1000)}));
  return {title:document.title,text:allText.slice(0,limit),textLength:allText.length,controlCount:all.length,controls,hits:hits.length,matches};
}
// Only selectors previously produced in a snapshot and validated in the same frame.
function operateDocument(ref,kind,value){
  const e=document.querySelector(ref.selector);
  if(!e||e.tagName!==ref.tag||!e.isConnected)return {ok:false,error:'Element no longer matches snapshot'};
  if(e.disabled||e.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]')||!e.getClientRects().length||getComputedStyle(e).visibility==='hidden'||getComputedStyle(e).display==='none')return {ok:false,error:'Element is not visible or enabled'};
  if(e.tagName==='INPUT'&&['password','file','hidden'].includes(String(e.type).toLowerCase()))return {ok:false,error:'Sensitive or unsupported input type'};
  const label=String(e.getAttribute('aria-label')||e.getAttribute('placeholder')||
    (e.labels&&Array.from(e.labels).map(x=>x.innerText).join(' '))||e.innerText||e.getAttribute('title')||e.getAttribute('name')||'').replace(/\s+/g,' ').trim().slice(0,180);
  if(label!==ref.label||String(e.type||'')!==String(ref.type||''))return {ok:false,error:'Element changed; refresh snapshot'};
  if(kind==='click'){e.scrollIntoView({block:'nearest',inline:'nearest'});e.click();return {ok:true}}
  if(kind==='fill'){
    if(!['INPUT','TEXTAREA','SELECT'].includes(e.tagName))return {ok:false,error:'Not a supported form field'};
    if(e.readOnly|| (e.tagName==='INPUT'&&['checkbox','radio','button','submit','reset','image'].includes(e.type)))return {ok:false,error:'Field is not a text input'};
    if(e.tagName==='SELECT'&&!Array.from(e.options).some(o=>o.value===value))return {ok:false,error:'Option not found'};
    const proto=e.tagName==='INPUT'?HTMLInputElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLSelectElement.prototype;
    const set=Object.getOwnPropertyDescriptor(proto,'value')?.set;
    if(!set)return {ok:false,error:'Unsupported field'};
    e.focus({preventScroll:true});set.call(e,value);
    e.dispatchEvent(new Event('input',{bubbles:true,composed:true}));e.dispatchEvent(new Event('change',{bubbles:true}));
    return {ok:e.value===value,error:e.value===value?undefined:'Value rejected by page'};
  }
  return {ok:false,error:'Unsupported action'}
}
function collectTree(n,out,session){if(!n?.frame)return;out.push({session,frameId:n.frame.id,url:n.frame.url||'',loaderId:n.frame.loaderId||'',parent:n.frame.parentId||''});for(const c of n.childFrames||[])collectTree(c,out,session)}
function frameURLAllowed(url){return /^https?:\/\//i.test(url)||/^about:(?:blank|srcdoc)$/.test(url)}
async function inFrame(cdp,f,fn,args){const w=await cdp.send('Page.createIsolatedWorld',{frameId:f.frameId,worldName:'vibe-frame-bridge',grantUniveralAccess:false},f.session,3500);
  const r=await cdp.send('Runtime.callFunctionOn',{executionContextId:w.executionContextId,functionDeclaration:fn.toString(),arguments:args.map(value=>({value})),returnByValue:true,awaitPromise:false},f.session,4500);
  if(r.exceptionDetails)throw Error(r.exceptionDetails.text||'DOM operation failed');return r.result?.value;
}
async function attach(cdp,target){
  const {sessionId}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:true});
  cdp.rootIds.add(sessionId);
  try{await cdp.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:false,flatten:true,filter:[{type:'iframe'},{exclude:true}]},sessionId,3000)}catch{}
  await sleep(250);
  return sessionId;
}
function descendants(cdp,root){
  const result=[root];let changed=true;
  while(changed&&result.length<MAX_FRAMES){changed=false;for(const [s,d] of cdp.sessions){if(result.includes(d.parent)&&!result.includes(s)){result.push(s);changed=true;if(result.length>=MAX_FRAMES)break;}}}
  return result;
}
async function frames(cdp,root){
  // Enumerate OOPIF sessions and same-process descendants. Prefer dedicated child session.
  const ids=descendants(cdp,root),all=[];const until=Date.now()+6000;
  for(const s of ids){if(Date.now()>until)break;try{const r=await cdp.send('Page.getFrameTree',{},s,3000);collectTree(r.frameTree,all,s)}catch{}}
  const by=new Map();for(const f of all)if(frameURLAllowed(f.url))by.set(f.frameId,f);
  return [...by.values()].slice(0,MAX_FRAMES);
}
async function detach(cdp,root){if(!root)return;try{await cdp.send('Target.detachFromTarget',{sessionId:root},undefined,1500)}catch{}cdp.rootIds.delete(root)}
export const schemas=[
 {name:'frame_snapshot',description:'Read visible DOM and interactive elements across same-origin and cross-origin frames in an explicit Vibe tab. Uses the extension scripting bridge first (no DevTools approval dialog for HTTP(S) frames); falls back to CDP only when required. Returns frame element refs for click/fill.',inputSchema:{type:'object',properties:{tabId:{type:'number'},maxChars:{type:'number',default:24000}},required:['tabId']}},
 {name:'frame_search',description:'Search visible text across frames of an explicit Vibe tab. Literal OR keywords; returns matching line counts and limited contexts (not hidden records).',inputSchema:{type:'object',properties:{tabId:{type:'number'},keywords:{type:'array',items:{type:'string'},minItems:1,maxItems:12}},required:['tabId','keywords']}},
 {name:'frame_wait',description:'Wait for literal visible text across frames of an explicit Vibe tab (no arbitrary expressions).',inputSchema:{type:'object',properties:{tabId:{type:'number'},text:{type:'array',items:{type:'string'},minItems:1,maxItems:12},timeout:{type:'number',default:10000}},required:['tabId','text']}},
 {name:'frame_click',description:'Click a visible element from a recent frame_snapshot. Ref is bound to the selected tab and document.',inputSchema:{type:'object',properties:{tabId:{type:'number'},uid:{type:'string'}},required:['tabId','uid']}},
 {name:'frame_disconnect',description:'Disconnect the local debugger for this MCP session and clear cached references and JSON records.',inputSchema:{type:'object',properties:{}}},
 {name:'frame_json_capture',description:'Capture a selected nonsensitive read-only JSON response from an explicit browser tab (uses extension chrome.debugger bridge with no DevToolsActivePort approval dialog). Requires exact path without query and operation name starting get/list/search/query/find/read. Captures projected fields only, not headers or credentials. reload=true reloads page. Returns local record count and field names.',inputSchema:{type:'object',properties:{tabId:{type:'number'},path:{type:'string'},operation:{type:'string'},origin:{type:'string',description:'Optional exact origin already observed in the selected tab or one of its child frames.'},reload:{type:'boolean',default:false},timeout:{type:'number',default:12000},allowExternalCdp:{type:'boolean',default:false,description:'Explicitly allow external DevToolsActivePort approval fallback if native extension capture is unavailable.'}},required:['tabId','path','operation']}},
 {name:'frame_json_search',description:'Search temporary sanitized JSON records captured for this same MCP session, tab and URL. Literal keywords, optional field projection, max 100 result rows.',inputSchema:{type:'object',properties:{tabId:{type:'number'},keywords:{type:'array',items:{type:'string'},minItems:1,maxItems:12},fields:{type:'array',items:{type:'string'},maxItems:20},mode:{type:'string',enum:['any','all'],default:'any'},exclude:{type:'array',items:{type:'string'},maxItems:12},deduplicate:{type:'boolean',default:true},offset:{type:'integer',minimum:0,maximum:10000,default:0},limit:{type:'integer',minimum:1,maximum:100,default:20}},required:['tabId','keywords']}},
 {name:'frame_fill',description:'Fill a visible text field or select from a recent frame_snapshot. Passwords and file inputs excluded.',inputSchema:{type:'object',properties:{tabId:{type:'number'},uid:{type:'string'},value:{type:'string'}},required:['tabId','uid']}}
];
export class FrameRecovery{
 constructor({profile=DEFAULT_PROFILE,connectFn=connect,idleMs=process.env.VIBE_CDP_IDLE_MS??DEFAULT_IDLE}={}){this.profile=profile;this.connectFn=connectFn;this.idleMs=Math.min(3600000,Math.max(120000,Number(idleMs)||DEFAULT_IDLE));this.cdp=null;this.refs=new Map();this.cache=new Map();this.frameTabs=new Set();this.idle=null;this.expiry=null;this.cooldown=0;this.queue=Promise.resolve();this.pendingConnect=null;this.epoch=0;this.connectedAt=0;this.lastFailure=null;this.nativeStats={calls:0,failures:0,cdpFallbacks:0,lastError:null};}
 status(){return {connected:this.available(),idleTimeoutMs:this.idleMs,connectedAgeMs:this.available()?Date.now()-this.connectedAt:null,cooldownRemainingMs:Math.max(0,this.cooldown-Date.now()),lastFailure:this.lastFailure,cacheTtlMs:CACHE_TTL,refTtlMs:REF_TTL,nativeFrames:{...this.nativeStats,trackedTabs:this.frameTabs.size,cachedRefs:this.refs.size}};}
 prune(){const now=Date.now();for(const [k,v] of this.refs)if(now-v.created>=REF_TTL)this.refs.delete(k);for(const [k,v] of this.cache)if(now-v.created>=CACHE_TTL)this.cache.delete(k);}
 scheduleIdle(){this.prune();clearTimeout(this.idle);clearTimeout(this.expiry);this.idle=null;this.expiry=null;if(this.available()){this.idle=setTimeout(()=>this.close(),this.idleMs);this.idle.unref?.();}this.scheduleExpiry();}
 available(){return !!this.cdp?.open}
 scheduleExpiry(){clearTimeout(this.expiry);this.expiry=null;const now=Date.now(),due=[...this.refs.values()].map(x=>x.created+REF_TTL).concat([...this.cache.values()].map(x=>x.created+CACHE_TTL));if(due.length){this.expiry=setTimeout(()=>{this.prune();this.scheduleExpiry();},Math.max(1,Math.min(...due)-now));this.expiry.unref?.();}}
 async getConnection(explicit){
   if(this.available())return this.cdp;
   if(!explicit)throw Error('Local debugger not approved/connected; use frame_snapshot explicitly');
   if(Date.now()<this.cooldown)throw Error('Local debugger approval/connect timed out recently; retry in 20 seconds');
   if(this.pendingConnect)return this.pendingConnect;
   const epoch=this.epoch;this.pendingConnect=(async()=>{try{const cdp=await this.connectFn(this.profile,12000);if(epoch!==this.epoch){cdp.close();throw Error('Connection cancelled');}this.cdp=cdp;this.connectedAt=Date.now();this.lastFailure=null;return this.cdp}catch(e){this.cooldown=Date.now()+20000;this.lastFailure='connect-unavailable-or-approval-required';throw Error('Local Edge debug connection unavailable or awaiting approval; approve the Edge dialog if intended. '+String(e.message).slice(0,160))}finally{this.pendingConnect=null}})();return this.pendingConnect;
 }
 close(){this.epoch++;clearTimeout(this.idle);clearTimeout(this.expiry);this.idle=null;this.expiry=null;this.cdp?.close();this.cdp=null;this.connectedAt=0;this.refs.clear();this.cache.clear();this.frameTabs.clear()}
 async captureMhtml(id,bridge,explicit=false){
   const job=this.queue.catch(()=>{}).then(async()=>{
     clearTimeout(this.idle);this.idle=null;let sid;
     try{
       const tab=tabInfo(textOf(await bridge.callTool('list_pages',{},5000)),id);
       if(!tab)throw Error('Explicit current HTTP(S) tab required');
       const cdp=await this.getConnection(explicit);
       const target=selectTarget((await cdp.send('Target.getTargets')).targetInfos||[],tab);
       ({sessionId:sid}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:true}));
       const before=(await cdp.send('Page.getFrameTree',{},sid)).frameTree?.frame;
       if(!before||before.url!==tab.url)throw Error('Tab changed before archive capture');
       const r=await cdp.send('Page.captureSnapshot',{format:'mhtml'},sid,30000);
       const after=(await cdp.send('Page.getFrameTree',{},sid)).frameTree?.frame;
       if(!after||after.url!==before.url||after.loaderId!==before.loaderId)throw Error('Tab navigated during archive capture');
       if(typeof r.data!=='string'||Buffer.byteLength(r.data)>12*1024*1024)throw Error('MHTML exceeds 12 MiB capture limit');
       return Buffer.from(r.data,'utf8');
     }finally{
       if(sid&&this.available())await this.cdp.send('Target.detachFromTarget',{sessionId:sid},undefined,1500).catch(()=>{});
       this.scheduleIdle();
     }
   });this.queue=job;return job;
 }
 async callNativeOp(bridge,payload,timeout=12000){
   const tool=bridge.findTool('frame_native_op');
   if(!tool)return null;
   this.nativeStats.calls++;
   const raw=await bridge.callTool(tool.name,payload,timeout);
   if(raw?.isError){this.nativeStats.failures++;this.nativeStats.lastError=textOf(raw).slice(0,160);return {ok:false,error:textOf(raw).slice(0,240)};}
   try{return JSON.parse(textOf(raw).split('\n---')[0]);}catch{this.nativeStats.failures++;return {ok:false,error:'Invalid native frame response'};}
 }
 async runNative(name,args,bridge){
   const n=norm(name);
   if(!['frame_snapshot','frame_search','frame_wait','frame_click','frame_fill','frame_json_capture'].includes(n))return null;
   if(!bridge.findTool('frame_native_op'))return null;
   const id=args.tabId??args.pageId;
   if(!Number.isSafeInteger(id)||id<=0)return reply(ERR+'An explicit Vibe tabId is required',true);
   const list=bridge.findTool('list_pages');if(!list)return null;
   const tab=tabInfo(textOf(await bridge.callTool(list.name,{},5000)),id);
   if(!tab)return reply(ERR+'Tab is not a current authorized HTTP(S) Vibe tab',true);
   if(n==='frame_json_capture'){
     try{validateCapture(args.path,args.operation);}catch(e){return reply(ERR+String(e.message).slice(0,240),true);}
     this.cache.delete(id);
     const timeout=Math.min(25000,Math.max(2000,Number(args.timeout)||12000));
     const res=await this.callNativeOp(bridge,{action:'json_capture',tabId:id,expectedUrl:tab.url,path:args.path,operation:args.operation,...(args.origin?{origin:args.origin}:{}),...(args.reload===true?{reload:true}:{}),timeout},timeout+6000);
     if(!res||!res.ok){
       const msg=String(res?.error||'Native JSON capture failed');
       // Never pop a DevToolsActivePort approval dialog unless explicitly requested.
       if(args.allowExternalCdp===true&&/unavailable|attach failed/i.test(msg))return {fallbackToCdp:true,error:msg};
       return reply(ERR+msg,true);
     }
     const rec=extractRows(res.body||'');
     if(!rec)return reply(ERR+'Selected response is not a supported JSON payload',true);
     if(!rec.rows.length)return reply('Selected JSON response captured, but no supported nonsensitive record array was found.',true);
     this.cache.set(id,{...rec,url:tab.url,created:Date.now()});
     return reply(JSON.stringify({captured:rec.rows.length,sourceRows:rec.matchedRows,fields:rec.fields,truncated:rec.truncated,expiresInSeconds:120,backend:'extension-debugger',note:'Captured via extension debugger (no DevToolsActivePort approval dialog). Only projected nonsensitive scalar fields cached in MCP session memory; no raw response persisted.'},null,2));
   }
   if(n==='frame_click'||n==='frame_fill'){
     const ref=this.refs.get(String(args.uid));
     if(!ref){
       if(args.allowExternalCdp===true)return null;
       return reply(ERR+'Unknown/expired frame ref; refresh frame_snapshot on this tab',true);
     }
     if(ref.backend!=='extension')return null;
     if(ref.tabId!==id||!sameBase(ref.url,tab.url)||Date.now()-ref.created>REF_TTL)return reply(ERR+'Unknown/expired frame ref; refresh snapshot',true);
     if(n==='frame_fill'&&(typeof args.value!=='string'||args.value.length>4096))return reply(ERR+'Fill value must be a string of at most 4096 characters',true);
     const res=await this.callNativeOp(bridge,{action:n==='frame_click'?'click':'fill',tabId:id,expectedUrl:tab.url,frameId:ref.frameId,...(ref.documentId?{documentId:ref.documentId}:{}),frameUrl:ref.frameUrl,ref:ref.control,...(n==='frame_fill'?{value:args.value}:{})},10000);
     if(!res)return null;
     if(!res.ok)return reply(ERR+(res.error||'DOM action failed'),true);
     this.refs.delete(String(args.uid));
     return reply('Frame action completed (native, no DevTools prompt): '+n+' '+args.uid+' (refresh snapshot to verify resulting page state)');
   }
   const keywordSource=n==='frame_wait'?args.text:args.keywords;
   let keywords=[];
   if(n==='frame_search'||n==='frame_wait'){
     if(!Array.isArray(keywordSource)||keywordSource.length<1||keywordSource.length>12||keywordSource.some(x=>typeof x!=='string'||!x.trim()||x.length>160))return reply(ERR+'Supply 1–12 nonempty literal search terms, max 160 characters each',true);
     keywords=keywordSource;
   }
   const budget=Math.min(45000,Math.max(2000,Number(args.maxChars)||24000));
   const deadline=Date.now()+Math.min(30000,Math.max(1000,Number(args.timeout)||10000));
   do{
     const res=await this.callNativeOp(bridge,{action:n==='frame_snapshot'?'snapshot':'search',tabId:id,expectedUrl:tab.url,...(n==='frame_snapshot'?{maxChars:budget}:{keywords})},12000);
     if(!res||!res.frames||!Array.isArray(res.frames)){
       const msg=String(res?.error||'Native frame op unavailable');
       if(args.allowExternalCdp!==true||/loading or discarded|Only explicit HTTP|Tab navigated|Invalid frame|Explicit tabId/i.test(msg))return reply(ERR+msg,true);
       return {fallbackToCdp:true,error:msg};
     }
     if(res.read===0&&res.eligibleFrames>0){
       if(args.allowExternalCdp===true)return {fallbackToCdp:true,error:'Native scripting could not access any eligible frame'};
       return reply(ERR+'Native scripting could not access any eligible frame (pass allowExternalCdp=true to request DevTools approval explicitly)',true);
     }
     if(n==='frame_wait'){
       if(res.hitCount>0)return reply('Found '+res.hitCount+' matching visible line(s) across '+res.eligibleFrames+' frame(s) (native, no DevTools prompt).');
       if(Date.now()>=deadline)return reply('Timed out; inspected '+res.eligibleFrames+' frame(s), '+res.failures+' failed.',true);
       await sleep(Math.min(450,Math.max(0,deadline-Date.now())));
       continue;
     }
     if(n==='frame_snapshot'){
       if(this.refs.size>4000)this.refs.clear();
       for(const [k,v] of this.refs)if(v.tabId===id||Date.now()-v.created>REF_TTL)this.refs.delete(k);
       if(res.read>1)this.frameTabs.add(id);
     }
     const reports=[];
     for(const f of res.frames){
       if(!f.ok){reports.push('Frame '+f.frameId+' inaccessible: '+String(f.error||'unavailable').slice(0,140));continue;}
       const header='Frame '+f.frameId+' — '+(f.title||'')+' ['+(f.origin||'null')+']';
       if(n==='frame_snapshot'){
         const listText=(f.controls||[]).map(control=>{const uid='F'+crypto.randomBytes(9).toString('hex');this.refs.set(uid,{backend:'extension',tabId:id,url:tab.url,frameId:f.frameId,documentId:f.documentId||null,frameUrl:f.url,control,created:Date.now()});return uid+' '+control.tag.toLowerCase()+' '+control.label;});
         reports.push(header+'\n'+(f.text||'')+'\nControls ('+(f.controls?.length||0)+'/'+(f.controlCount||0)+'):\n'+listText.join('\n')+(f.textLength>(f.text?.length||0)?'\n[Text truncated]':''));
       }else{
         reports.push(header+': '+(f.hits||0)+' matching visible lines'+((f.matches||[]).length?'\n'+f.matches.map(x=>x.context).join('\n'):''));
       }
     }
     const title=n==='frame_search'?'Visible matching lines: '+res.hitCount:'Frame-aware snapshot (native, no DevTools prompt)';
     return reply(title+' | '+res.read+'/'+res.eligibleFrames+' frames read\n'+reports.join('\n\n').slice(0,85000)+(res.skipped?'\n[Frame time budget reached: '+res.skipped+' skipped]':''),res.read===0);
   }while(Date.now()<deadline);
   return reply('Frame wait timed out',true);
 }
 async run(name,args,bridge,explicit=true){
   const job=this.queue.catch(()=>{}).then(async()=>{
     clearTimeout(this.idle);this.idle=null;
     try{
       const nat=await this.runNative(name,args,bridge);
       if(nat&&!nat.fallbackToCdp)return nat;
       if(nat?.fallbackToCdp){
         if(!explicit)return reply(ERR+nat.error,true);
         this.nativeStats.cdpFallbacks++;
       }
       return await this._run(name,args,bridge,explicit);
     }
     finally{this.scheduleIdle()}
   });this.queue=job;return job;
 }
 async _run(name,args,bridge,explicit){
   const n=norm(name);const id=args.tabId??args.pageId;
   try{
     if(n==='frame_disconnect'){this.close();return reply('Local debugger disconnected; temporary frame refs and JSON data cleared.');}
     if(!Number.isSafeInteger(id)||id<=0)throw Error('An explicit Vibe tabId is required');
     const list=bridge.findTool('list_pages');if(!list)throw Error('Vibe list_pages unavailable');
     const tab=tabInfo(textOf(await bridge.callTool(list.name,{},5000)),id);if(!tab)throw Error('Tab is not a current authorized HTTP(S) Vibe tab');
     if(n==='frame_json_search'){
       const entry=this.cache.get(id);
       if(!entry||!sameBase(entry.url,tab.url)||Date.now()-entry.created>120000)throw Error('No recent capture for this unchanged tab; call frame_json_capture first');
       return reply(JSON.stringify(searchRows(entry,args),null,2));
     }
     if(n==='frame_json_capture')validateCapture(args.path,args.operation);
     const cdp=await this.getConnection(explicit);
     const targets=(await cdp.send('Target.getTargets')).targetInfos||[];
     const target=selectTarget(targets,tab);
     let root;
     try{
       root=await attach(cdp,target);
       if(n==='frame_json_capture'){
         const fs=await frames(cdp,root);
         const origins=new Set(fs.map(f=>{try{return new URL(f.url).origin}catch{return ''}}).filter(x=>x&&x!=='null'));
         // Inference is limited to the origin of the actual top-level document; when
         // explicitly requested, also permit the observed child-frame origin.
         let origin=args.origin||new URL(tab.url).origin;
         if(typeof origin!=='string'||!/^https?:\/\//.test(origin)||new URL(origin).origin!==origin||!origins.has(origin))throw Error('Requested response origin must match a currently observed frame origin');
         // A new capture invalidates old data for the same tab, including on failure.
         this.cache.delete(id);
         const out=await captureJson(cdp,root,descendants,{...args,origin});
         if(out.error)throw Error(out.error);
         const rec=out.records;
         if(!rec.rows.length)return reply('Selected JSON response captured, but no supported nonsensitive record array was found.',true);
         this.cache.set(id,{...rec,url:tab.url,created:Date.now()});
         return reply(JSON.stringify({captured:rec.rows.length,sourceRows:rec.matchedRows,fields:rec.fields,truncated:rec.truncated,expiresInSeconds:120,note:'Only projected nonsensitive scalar fields cached in MCP session memory; no raw response persisted.'},null,2));
       }
       const action=n==='frame_click'||n==='frame_fill';
       if(action){
         const ref=this.refs.get(String(args.uid));if(!ref||ref.tabId!==id||ref.url!==tab.url||ref.targetId!==target.targetId||Date.now()-ref.created>5*60*1000)throw Error('Unknown/expired frame ref; refresh snapshot');
         const all=await frames(cdp,root);const f=all.find(x=>x.frameId===ref.frameId&&x.loaderId===ref.loaderId&&x.url===ref.frameUrl);
         if(!f)throw Error('Frame navigated or disappeared; refresh snapshot');
         if(n==='frame_fill'&&(typeof args.value!=='string'||args.value.length>4096))throw Error('Fill value must be a string of at most 4096 characters');
         const result=await inFrame(cdp,f,operateDocument,[ref.control,n==='frame_click'?'click':'fill',args.value??'']);
         if(!result?.ok)throw Error(result?.error||'DOM action failed');
         this.refs.delete(String(args.uid));
         return reply('Frame action completed: '+n+' '+args.uid+' (refresh snapshot to verify resulting page state)');
       }
       const keywordSource=n==='frame_wait'?args.text:args.keywords;
       let keywords=[];
       if(n==='frame_search'||n==='frame_wait'){
         if(!Array.isArray(keywordSource)||keywordSource.length<1||keywordSource.length>12||keywordSource.some(x=>typeof x!=='string'||!x.trim()||x.length>160))throw Error('Supply 1–12 nonempty literal search terms, max 160 characters each');
         keywords=keywordSource;
       }
       const deadline=Date.now()+Math.min(30000,Math.max(1000,Number(args.timeout)||10000));
       do{
         const fs=await frames(cdp,root);
         const budget=Math.min(45000,Math.max(2000,Number(args.maxChars)||24000));
         if(this.refs.size>4000)this.refs.clear();
         const reports=[];let remaining=budget;let failures=0,hitCount=0,read=0,skipped=0;
         if(n==='frame_snapshot')for(const [k,v] of this.refs)if(v.tabId===id||Date.now()-v.created>300000)this.refs.delete(k);
         for(const f of fs){
           if(Date.now()>deadline&&read>0){skipped++;continue}
           try{
             const r=await inFrame(cdp,f,inspectDocument,[n==='frame_snapshot'?Math.min(14000,Math.max(0,remaining)):0,n==='frame_snapshot'?100:0,keywords]);
             if(!r)throw Error('Empty frame response');read++;
             let header='Frame '+f.frameId+' — '+(r.title||'')+' ['+(new URL(f.url)).origin+']';
             if(n==='frame_snapshot'){
               const list=r.controls.map(control=>{const uid='F'+crypto.randomBytes(9).toString('hex');this.refs.set(uid,{tabId:id,url:tab.url,targetId:target.targetId,frameId:f.frameId,frameUrl:f.url,loaderId:f.loaderId,control,created:Date.now()});return uid+' '+control.tag.toLowerCase()+' '+control.label});
               reports.push(header+'\n'+r.text+'\nControls ('+r.controls.length+'/'+r.controlCount+'):\n'+list.join('\n')+(r.textLength>r.text.length?'\n[Text truncated]':''));
               remaining-=r.text.length;
             }else{
               hitCount+=r.hits;reports.push(header+': '+r.hits+' matching visible lines'+(r.matches.length?'\n'+r.matches.map(x=>x.context).join('\n'):''));
             }
           }catch(e){failures++;reports.push('Frame '+f.frameId+' inaccessible: '+String(e.message).slice(0,140))}
         }
         if(n==='frame_wait'){if(hitCount>0)return reply('Found '+hitCount+' matching visible line(s) across '+fs.length+' frame(s).');if(Date.now()>=deadline)return reply('Timed out; inspected '+fs.length+' frame(s), '+failures+' failed.',true);await sleep(Math.min(450,Math.max(0,deadline-Date.now())));continue}
         if(n==='frame_snapshot'&&read>1)this.frameTabs.add(id);
         const header=n==='frame_search'?'Visible matching lines: '+hitCount:'Frame-aware snapshot';
         return reply(header+' | '+read+'/'+fs.length+' frames read\n'+reports.join('\n\n').slice(0,85000)+(skipped?'\n[Frame time budget reached: '+skipped+' skipped]':''),read===0);
       }while(Date.now()<deadline);
       return reply('Frame wait timed out',true);
     }finally{await detach(cdp,root)}
   }catch(e){return reply(ERR+String(e.message).slice(0,400),true)}
 }
 async before(name,args,bridge){
   let n=norm(name);
   if(schemas.some(t=>t.name===n))return this.run(n,args,bridge,true);
   const id=args.tabId??args.pageId;
   const hasNative=!!bridge.findTool('frame_native_op');
   if(n==='wait_for_condition'){
     const m=/^document\.body\.innerText\.includes\(\s*(['"])([^'"\\]{1,160})\1\s*\)$/.exec(String(args.expression||'').trim());
     if(m){
       const wa={tabId:id,text:[m[2]],timeout:Math.min(30000,Math.max(1000,Number(args.timeout)||10000))};
       if(this.available()||(hasNative&&this.frameTabs.has(id))){const alt=await this.run('frame_wait',wa,bridge,false);if(!alt.isError)return alt;}
       const native=bridge.findTool('wait_for');if(!native)return reply('Visible text wait is unavailable',true);
       return bridge.callTool(native.name,wa,Math.min(40000,wa.timeout+3000));
     }
   }
   if((this.available()||hasNative)&&this.frameTabs.has(id)){
     if(n==='take_snapshot'&&!args.scopeSelector&&!args.changedOnly&&(!args.format||args.format==='markdown')){
       const alt=await this.run('frame_snapshot',args,bridge,false);if(!alt.isError)return alt;
     }
     if(n==='wait_for'){
       const alt=await this.run('frame_wait',args,bridge,false);if(!alt.isError)return alt;
     }
   }
   if(['click','fill'].includes(n)&&/^F[0-9a-f]{18}$/.test(String(args.uid||''))){
     if(args.openInNewTab)return reply('Frame ref does not support openInNewTab',true);
     return this.run(n==='click'?'frame_click':'frame_fill',args,bridge,false);
   }
   if(n==='fill_form'&&Array.isArray(args.elements)&&args.elements.some(x=>/^F[0-9a-f]{18}$/.test(String(x.uid||'')))){
     if(args.elements.length>20||!args.elements.every(x=>/^F[0-9a-f]{18}$/.test(String(x.uid||''))&&typeof x.value==='string'&&x.value.length<=4096&&this.refs.get(x.uid)?.tabId===id))return reply('All form entries must be recent frame refs in the same tab; mixed native/frame forms are not supported.',true);
     const filled=[];for(const el of args.elements){const out=await this.run('frame_fill',{tabId:id,uid:el.uid,value:el.value},bridge,false);if(out.isError)return reply('Partial frame form: '+filled.length+' filled; '+textOf(out),true);filled.push(el.uid)}
     return reply('Frame form filled: '+filled.length+' fields. Refresh snapshot to verify page state.');
   }
   return null;
 }
 async after(name,args,result,bridge){
   const n=norm(name),t=textOf(result);
   if(['navigate_page','close_page'].includes(n)){const id=args.tabId??args.pageId;this.cache.delete(id);this.frameTabs.delete(id);for(const [uid,ref] of this.refs)if(ref.tabId===id)this.refs.delete(uid);return result;}
   // Do not trigger a permission prompt automatically on normal calls.
   if(!this.available()&&!(this.frameTabs.has(args.tabId??args.pageId)&&bridge.findTool('frame_native_op')))return result;
   if(n==='take_snapshot'&&!args.scopeSelector&&!args.changedOnly&&(!args.format||args.format==='markdown')&&(result?.isError||/\biframe\b/i.test(t))){
     const alt=await this.run('frame_snapshot',args,bridge,false);if(!alt.isError)return alt;
   }
   if(n==='wait_for'&&result?.isError){const alt=await this.run('frame_wait',args,bridge,false);if(!alt.isError)return alt;}
   return result;
 }
}
export {connect};

