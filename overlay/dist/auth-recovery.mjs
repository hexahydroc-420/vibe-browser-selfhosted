import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {tabInfo,selectTarget} from './frame-recovery.js';
const policyFile=path.join(path.dirname(fileURLToPath(import.meta.url)),'auth-recovery-policy.json');
const textOf=r=>r?.content?.filter(x=>x.type==='text').map(x=>x.text).join('\n')||'';
const reply=(data,error=false)=>({content:[{type:'text',text:JSON.stringify(data)}],isError:error});
const normal=n=>String(n||'').toLowerCase().replace(/-/g,'_');
export const authSchemas=[
{name:'auth_status',description:'Check a current explicit Vibe tab for login, account selection, MFA, access denial or application state. Returns status only; no credentials, cookies or tokens.',inputSchema:{type:'object',properties:{tabId:{type:'integer',minimum:1}},required:['tabId']}},
{name:'auth_ensure',description:'Check a locally registered service and recover its session through the browser. Defaults to check; assist brings the verified login tab forward for native autofill or user authentication, resume returns to the registered application, native_submit works only on locally opted-in exact login forms already filled by native browser autofill. Never retrieves passwords.',inputSchema:{type:'object',properties:{tabId:{type:'integer',minimum:1},service:{type:'string',maxLength:80},mode:{type:'string',enum:['check','assist','resume','native_submit'],default:'check'}},required:['tabId','service']}}
];
function httpsUrl(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u:null}catch{return null}}
function samePath(a,b){return a&&b&&a.origin===b.origin&&a.pathname===b.pathname}
function exactPage(a,b){return samePath(a,b)&&a.search===b.search&&a.hash===b.hash}
export function loadPolicy(filename=policyFile){try{const raw=JSON.parse(fs.readFileSync(filename,'utf8'));return Array.isArray(raw.services)?raw.services.filter(s=>typeof s.id==='string'&&httpsUrl(s.applicationUrl)&&Array.isArray(s.loginOrigins)&&s.loginOrigins.every(o=>httpsUrl(o)?.origin===o)):[]}catch{return []}}
export function classify(url,title='',meta={}){
 const u=httpsUrl(url);if(!u)return 'unknown';
 const p=u.pathname.toLowerCase(),t=String(title).toLowerCase();
 if(meta.challenge||/\/(challenge|captcha|mfa|2fa|verify)(\/|$)/.test(p))return 'verification_required';
 if(u.origin==='https://accounts.google.com'){
   if(/accountchooser|selectaccount/.test(p)||/choose an account|アカウントの選択/.test(t))return 'account_selection';
   if(/signin|servicelogin|identifier|login/.test(p)||meta.password||meta.identifier)return 'login_required';
   return 'identity_provider';
 }
 if(meta.denied||/access denied|permission denied|アクセス権がありません|アクセスが拒否/.test(t))return 'access_denied';
 if(meta.password||meta.loginTitle||meta.loginHeading||/\/(login|signin|sign-in|log-in|authenticate)(\/|$)/.test(p)||/^(sign in|log in|login|ログイン|サインイン)(\b|\s|$|[：:])/i.test(title))return 'login_required';
 return 'page_loaded';
}
export function scope(service,url){
 const u=httpsUrl(url);if(!u)return 'untrusted';
 if(samePath(u,httpsUrl(service.applicationUrl)))return 'application';
 if(service.loginOrigins.includes(u.origin))return 'identity';
 return 'untrusted';
}
export function submitAllowed(service,url,meta){
 const u=httpsUrl(url),p=service.nativeSubmit,login=httpsUrl(p?.loginUrl),action=httpsUrl(p?.actionUrl);
 return !!(p?.enabled===true&&u&&login&&action&&exactPage(u,login)&&u.origin===action.origin&&['identity','application'].includes(scope(service,url))&&meta?.nativeReady===true&&!meta.challenge&&!meta.denied&&meta.formCount===1&&exactPage(httpsUrl(meta.action),action)&&meta.method==='post');
}
// Fixed local script. It returns boolean field metadata, never field contents.
function inspectAuth(expected,submitConfig){
 const visible=e=>!!e&&e.isConnected&&!e.disabled&&!e.closest('[hidden],[inert],[aria-hidden="true"]')&&getComputedStyle(e).visibility==='visible'&&e.getClientRects().length>0;
 const inputs=Array.from(document.querySelectorAll('input')).filter(visible);
 const passwords=inputs.filter(e=>e.type==='password');
 const ids=inputs.filter(e=>e.type==='email'||e.autocomplete==='username'||e.autocomplete==='email');
 const challenge=inputs.some(e=>e.autocomplete==='one-time-code'||/otp|totp|captcha|verification.code|security.code/i.test(e.name||e.id))||Array.from(document.querySelectorAll('iframe')).some(e=>/captcha|recaptcha|turnstile|hcaptcha/i.test(e.getAttribute('src')||''));
 const form=passwords.length===1?passwords[0].form:null;
 const users=form?ids.filter(e=>e.form===form):[];
 const native=e=>{try{return e.matches(':autofill')||e.matches(':-webkit-autofill')}catch{return false}};
 const otherRequired=form?Array.from(form.elements).some(e=>visible(e)&&e.required&&!passwords.includes(e)&&!users.includes(e)):true;
 const controls=form?Array.from(form.querySelectorAll('button,input[type=submit]')).filter(e=>visible(e)&&e.type==='submit'):[];
 const action=form?new URL(form.action,location.href):null;
 const actionSafe=!!action&&!action.username&&!action.password&&action.protocol==='https:';
 const nativeReady=!!form&&users.length===1&&native(users[0])&&native(passwords[0])&&!otherRequired&&controls.length===1&&!controls[0].hasAttribute('formaction')&&!controls[0].hasAttribute('formmethod')&&actionSafe&&form.method.toLowerCase()==='post'&&!challenge;
 const result={password:passwords.length>0,identifier:ids.length>0,challenge,formCount:passwords.length,method:form?.method||'',action:actionSafe?action.origin+action.pathname+action.search+action.hash:'',nativeReady};
 if(submitConfig){
   if(location.href!==expected||!nativeReady||action.href!==submitConfig.actionUrl||location.origin!==action.origin)return {...result,submitted:false};
   form.requestSubmit(controls[0]);return {...result,submitted:true};
 }
 return result;
}
async function probe(frame,id,tab,submitConfig){
 const job=frame.queue.catch(()=>{}).then(async()=>{
 let sid;let cdp;
 try{
   clearTimeout(frame.idle);frame.idle=null;
   cdp=await frame.getConnection(true);
   const target=selectTarget((await cdp.send('Target.getTargets')).targetInfos||[],tab);
   ({sessionId:sid}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:true}));
   const before=(await cdp.send('Page.getFrameTree',{},sid)).frameTree?.frame;
   if(!before||before.url!==tab.url)throw Error('Tab changed');
   const world=await cdp.send('Page.createIsolatedWorld',{frameId:before.id,worldName:'vibe-auth-recovery',grantUniveralAccess:false},sid);
   const r=await cdp.send('Runtime.callFunctionOn',{executionContextId:world.executionContextId,functionDeclaration:inspectAuth.toString(),arguments:[{value:tab.url},{value:submitConfig||null}],returnByValue:true,awaitPromise:false},sid);
   if(r.exceptionDetails||!r.result?.value)throw Error('Probe unavailable');
   return r.result.value;
 }finally{if(sid&&cdp?.open)await cdp.send('Target.detachFromTarget',{sessionId:sid},undefined,1500).catch(()=>{});frame.scheduleIdle()}
 });frame.queue=job;return job;
}
function statusFor(service,tab,meta,detail){
 const state=classify(tab.url,tab.title,meta);
 return {tabId:tab.id,service:service?.id||null,origin:httpsUrl(tab.url)?.origin||null,state,scope:service?scope(service,tab.url):'unregistered',expectedApplication:!!service&&scope(service,tab.url)==='application'&&state==='page_loaded'&&(!service.expectedTitle||tab.title===service.expectedTitle),nativeAutofillReady:meta.nativeReady===true,inspection:detail};
}
const lastSubmit=new Map();
export async function runAuth(name,args,bridge,frame,policies=loadPolicy()){
 if(!authSchemas.some(s=>s.name===normal(name)))return null;
 const id=args.tabId;
 if(!Number.isSafeInteger(id)||id<=0)return reply({state:'invalid_tab'},true);
 const readTab=async()=>tabInfo(textOf(await bridge.callTool('list_pages',{},5000)),id);
 let tab=await readTab();
 if(!tab)return reply({state:'tab_unavailable'},true);
 const service=policies.find(s=>s.id===args.service)||(!args.service?policies.find(s=>scope(s,tab.url)==='application'):null);
 const mode=args.mode||'check';
 if(name==='auth_ensure'&&(!service||scope(service,tab.url)==='untrusted'))return reply({state:'untrusted_or_unregistered_service'},true);
 let meta={},detail='url_title',frameStats=null;
 // Browser extension provides fixed, value-free frame inspection without DevTools approval.
 if(service&&scope(service,tab.url)!=='untrusted'&&(mode!=='native_submit'||service.nativeSubmit?.enabled!==true)){
  try{
   const r=await bridge.callTool('auth_extension_probe',{tabId:id,expectedUrl:tab.url,frameOrigins:service.frameOrigins||[],gasFrame:service.gasFrame===true},12000);
   if(r?.isError)throw Error('Native probe unavailable');
   const p=JSON.parse(textOf(r));
   if(p.tabId!==id||!Array.isArray(p.frames)||!Number.isInteger(p.observed)||p.observed<1)throw Error('Invalid native probe');
   const flags=p.frames.filter(x=>x.flags).map(x=>x.flags);
   meta={password:flags.some(x=>x.password),identifier:flags.some(x=>x.identifier),challenge:flags.some(x=>x.challenge),loginTitle:flags.some(x=>x.loginTitle),loginHeading:flags.some(x=>x.loginHeading),nativeReady:flags.some(x=>x.nativeReady)};
   frameStats={eligible:p.eligible,observed:p.observed,complete:p.eligible===p.observed&&!p.truncated};
   detail='native_frame_metadata';
  }catch{detail='url_title_only';}
 }
 // Fallback: prompt-free native DOM metadata probe via extension scripting bridge (no DevToolsActivePort approval).
 if(detail!=='native_frame_metadata'&&mode!=='native_submit'){
  try{
   const r=await bridge.callTool('frame_native_op',{action:'auth_probe',tabId:id,expectedUrl:tab.url},8000);
   if(!r?.isError){
    const p=JSON.parse(textOf(r));
    if(p?.ok&&p.meta&&typeof p.meta==='object'){meta=p.meta;detail='native_dom_metadata';}
   }
  }catch{}
 }
 // Only approved local debugger connection is used; no attempt to connect unless DOM is needed for a trusted login or unknown generic status.
 if((detail!=='native_frame_metadata'&&service&&scope(service,tab.url)==='identity'&&frame.available())||(!service&&frame.available())||(mode==='native_submit'&&service?.nativeSubmit?.enabled===true)){
  try{meta=await probe(frame,id,tab);detail='dom_metadata'}catch{detail='url_title_only'}
 }
 let status=statusFor(service,tab,meta,detail); if(frameStats)status.frameInspection=frameStats;
 if(mode==='check'||name==='auth_status')return reply(status);
 if(!['assist','resume','native_submit'].includes(mode))return reply({state:'invalid_mode'},true);
 if(mode==='resume'){
  if(status.scope==='application'&&status.expectedApplication)return reply({...status,action:'already_on_application'});
  if(status.state!=='page_loaded'&&status.state!=='identity_provider')return reply({...status,action:'authentication_pending'});
  const r=await bridge.callTool('navigate_page',{pageId:id,type:'url',url:service.applicationUrl},30000);
  tab=await readTab();
  return reply(tab?{...statusFor(service,tab,{},'url_title'),action:'resume_attempted'}:{state:'tab_unavailable'},!!r?.isError);
 }
 if(mode==='assist'){
  if(status.expectedApplication)return reply({...status,action:'already_on_application'});
  if(!['identity','application'].includes(status.scope)||!['login_required','account_selection','verification_required','identity_provider'].includes(status.state))return reply({...status,action:'no_trusted_login_detected'});
  const r=await bridge.callTool('switch_to_page',{pageId:id,waitForReady:false},10000);
  return reply({...status,action:r?.isError?'focus_failed':'native_browser_assistance',next:'Use the browser saved login/autofill or complete required verification locally; then resume.'},!!r?.isError);
 }
 if(!submitAllowed(service,tab.url,meta))return reply({...status,action:'native_submit_not_permitted'});
 const key=service.id+':'+id,now=Date.now();
 if(now-(lastSubmit.get(key)||0)<120000)return reply({...status,action:'retry_cooldown'});
 if(lastSubmit.size>256)lastSubmit.clear();lastSubmit.set(key,now);
 try{const r=await probe(frame,id,tab,service.nativeSubmit);return reply({...status,action:r.submitted?'native_form_submitted':'native_submit_not_permitted',verification:'recheck_required'})}catch{return reply({...status,action:'submit_outcome_unknown',verification:'recheck_required'},true)}
}
// Only navigation metadata, never page body or values. No automatic mutation/retry.
export function annotateAuth(name,args,result){
 if(result?.isError||!['navigate_page','new_page'].includes(normal(name)))return result;
 const t=textOf(result);
 const target=t.split(/\r?\nTab ID: \d+\r?\n/).at(-1);
 const m=/(?:^|\n)(?:Current URL|URL):\s*(https:\/\/[^\s]+)/i.exec(target);
 const title=/(?:^|\n)Title:\s*([^\r\n]*)/.exec(target)?.[1]||'';
 if(!m)return result;
 const state=classify(m[1],title);
 if(state==='page_loaded'||state==='unknown')return result;
 return {...result,content:[...result.content,{type:'text',text:'Authentication recovery: '+state+'. Use auth_status / auth_ensure for a locally registered service. Do not request credentials in chat.'}]};
}
