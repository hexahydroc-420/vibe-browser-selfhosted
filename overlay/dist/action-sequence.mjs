const names=['fill','click','assert_text'];
const textProp={type:'string',minLength:1,maxLength:200};
export const actionSequenceSchema={name:'research_action_sequence',description:'Explicit bounded same-document operation sequence on an AI-created hidden tab. Exact visible top-level labels; text/search/textarea fill, one non-submit button click as final mutation, literal assertions and optional postcondition. No caller-supplied script, password fields, explicit navigation, activation or automatic retry. Cancellation stops undispatched work; dispatched results may be unknown. Use a new UUID per intentional operation.',annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:true},inputSchema:{type:'object',additionalProperties:false,required:['tabId','operationId','execute','steps'],properties:{tabId:{type:'integer',minimum:1},operationId:{type:'string',pattern:'^[0-9a-fA-F-]{36}$'},execute:{type:'boolean'},timeoutMs:{type:'integer',minimum:500,maximum:15000,default:5000},steps:{type:'array',minItems:1,maxItems:8,items:{type:'object',additionalProperties:false,required:['action'],properties:{action:{type:'string',enum:names},target:textProp,value:{type:'string',maxLength:1000},text:textProp}}},waitForText:textProp}}};
const boundedString=(x,n)=>typeof x==='string'&&x.trim().length>0&&x.length<=n&&!/[\u0000-\u001f]/.test(x);
export function validateSequence(a){
 if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!Object.hasOwn(actionSequenceSchema.inputSchema.properties,k))||!Number.isSafeInteger(a.tabId)||a.tabId<1||a.execute!==true||typeof a.operationId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(a.operationId))throw Error('Invalid explicit operation');
 if(a.timeoutMs!==undefined&&(!Number.isInteger(a.timeoutMs)||a.timeoutMs<500||a.timeoutMs>15000)||a.waitForText!==undefined&&!boundedString(a.waitForText,200)||!Array.isArray(a.steps)||a.steps.length<1||a.steps.length>8)throw Error('Invalid sequence bounds');
 let clicked=false;for(const s of a.steps){if(!s||typeof s!=='object'||Array.isArray(s)||!names.includes(s.action))throw Error('Invalid step');
  const allowed=s.action==='fill'?['action','target','value']:s.action==='click'?['action','target']:['action','text'];
  if(Object.keys(s).some(k=>!allowed.includes(k))||allowed.some(k=>!Object.hasOwn(s,k)))throw Error('Invalid step fields');
  if(s.action==='assert_text'){if(!boundedString(s.text,200))throw Error('Invalid assertion');continue}
  if(clicked)throw Error('Click must be the final mutation');
  if(!boundedString(s.target,200))throw Error('Invalid target label');
  if(s.action==='fill'&&(typeof s.value!=='string'||s.value.length>1000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s.value)))throw Error('Invalid field value');
  if(s.action==='click')clicked=true;
 }
 if(clicked&&!a.waitForText&&!a.steps.some(s=>s.action==='assert_text'&&a.steps.indexOf(s)>a.steps.findIndex(x=>x.action==='click')))throw Error('Click requires an explicit result assertion');
 return {...a,operationId:a.operationId.toLowerCase(),timeoutMs:a.timeoutMs??5000};
}
// Self-contained fixed code, serialized into the existing evaluate_script call.
// No caller code, timers, remote callbacks, global mouse, form submission or navigation.
export function executeInPage(plan,expected,deadline){
 const start=performance.now(),results=[];
 const state=()=>[performance.timeOrigin,location.origin+location.pathname,document.visibilityState,document.readyState,innerWidth,innerHeight];
 const stable=()=>Date.now()<deadline&&JSON.stringify(state())===JSON.stringify(expected)&&document.visibilityState==='hidden'&&document.readyState==='complete'&&window===window.top;
 const visibleText=()=>String(document.body?.innerText??'').slice(0,200000);
 const normalize=x=>String(x??'').normalize('NFKC').replace(/\s+/g,' ').trim().toLocaleLowerCase();
 const safe=el=>{const r=el.getBoundingClientRect(),cs=getComputedStyle(el),x=Math.floor(r.x+r.width/2),y=Math.floor(r.y+r.height/2);
  return el.isConnected&&!el.matches(':disabled,[aria-disabled=true],[readonly]')&&!el.closest('[inert],[aria-hidden=true],[hidden]')&&cs.display!=='none'&&cs.visibility==='visible'&&cs.pointerEvents!=='none'&&r.width>0&&r.height>0&&x>=0&&y>=0&&x<innerWidth&&y<innerHeight&&el.contains(document.elementFromPoint(x,y))};
 const failure=(reason,unknown=false)=>({ok:false,reason,results,completed:results.filter(x=>x.ok).length,unknown,elapsedMs:performance.now()-start});
 if(!stable()||document.querySelector('iframe,frame'))return failure('document_or_deadline_guard');
 const find=(kind,label)=>{const all=document.querySelectorAll(kind==='fill'?'input,textarea':'button,input[type=button],input[type=submit],a,[role=button]');if(all.length>2048)return null;const target=normalize(label),hits=[...all].filter(el=>[el.innerText,el.getAttribute('aria-label'),el.getAttribute('placeholder'),el.title,el.tagName==='INPUT'&&el.type==='button'?el.value:null,...Array.from(el.labels??[],l=>l.innerText)].some(x=>x!=null&&normalize(x)===target));return hits.length===1&&safe(hits[0])?hits[0]:null};
 const clickIndex=plan.steps.findIndex(s=>s.action==='click');
 const postconditions=clickIndex<0?[]:[...new Set([...(plan.waitForText?[plan.waitForText]:[]),...plan.steps.slice(clickIndex+1).filter(s=>s.action==='assert_text').map(s=>s.text)])];
 for(let i=0;i<plan.steps.length;i++){const s=plan.steps[i];if(!stable())return failure('document_or_deadline_guard');
  if(s.action==='assert_text'){const ok=visibleText().includes(s.text);results.push({index:i,action:s.action,ok});if(!ok)return failure('assertion_failed');continue}
  const el=find(s.action,s.target);if(!el)return failure('target_not_unique_or_actionable');
  if(s.action==='fill'){
   if(!(el instanceof HTMLTextAreaElement||el instanceof HTMLInputElement&&['text','search'].includes(el.type))||/password|one-time-code|cc-|credit-card/i.test(String(el.autocomplete??'')+' '+String(el.name??'')+' '+String(el.id??'')))return failure('unsupported_or_sensitive_field');
   try{const ev=new InputEvent('beforeinput',{bubbles:true,cancelable:true,composed:true,inputType:'insertReplacementText',data:s.value});if(!el.dispatchEvent(ev))return failure('input_cancelled');if(!stable()||!safe(el)||find('fill',s.target)!==el)return failure('target_changed_after_beforeinput');
    const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(el,s.value);el.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'insertReplacementText',data:s.value}));el.dispatchEvent(new Event('change',{bubbles:true}));const ok=stable()&&el.isConnected&&el.value===s.value;results.push({index:i,action:s.action,ok});if(!ok)return failure('fill_unverified',true)
   }catch{return failure('fill_outcome_unknown',true)}
  }else{
   if(!((el instanceof HTMLButtonElement||el instanceof HTMLInputElement)&&el.type==='button'))return failure('only_non_submit_button_supported');
   if(!stable()||find('click',s.target)!==el)return failure('target_changed');
   if(postconditions.some(t=>visibleText().includes(t)))return failure('postcondition_already_present');
   try{el.click();results.push({index:i,action:s.action,ok:true,dispatched:true})}catch{return failure('click_outcome_unknown',true)}
  }
 }
 return {ok:stable(),reason:stable()?null:'document_or_deadline_guard',results,completed:results.filter(x=>x.ok).length,unknown:!stable(),elapsedMs:performance.now()-start};
}
function unpack(r){if(r?.isError)throw Error('upstream refused');const t=r?.content?.find(x=>x.type==='text')?.text??'';const p=JSON.parse(t.split('\n---')[0]);if(p.success===false)throw Error('upstream refused');return p.result??p}
const encode=x=>JSON.stringify(x).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
export function createSequenceRunner({maxRecords=256,ttlMs=600000}={}){
 const records=new Map();
 return async function runActionSequence(input,bridge,{signal,live=()=>true,deadlineAt=Infinity}={}){
  const a=validateSequence(input),start=Date.now(),deadline=Math.min(start+a.timeoutMs,deadlineAt);
  for(const [id,v] of records)if(!v.active&&v.until<start)records.delete(id);
  if(records.has(a.operationId))return {ok:false,reason:'duplicate_operation_no_retry',dispatched:false,previousOutcome:records.get(a.operationId).outcome??'in_progress'};
  if(records.size>=maxRecords)return {ok:false,reason:'operation_ledger_full',dispatched:false};
  const record={active:true,until:start+ttlMs};records.set(a.operationId,record);
  let dispatched=false,result;const check=()=>{if(signal?.aborted)throw Error('cancelled');if(!live())throw Error('connection_changed');if(Date.now()>=deadline)throw Error('deadline')};
  const invoke=async(n,p)=>{check();const r=await bridge(n,{tabId:a.tabId,...p},Math.max(1,deadline-Date.now()));check();return unpack(r)};
  const probe='[performance.timeOrigin,location.origin+location.pathname,document.visibilityState,document.readyState,innerWidth,innerHeight]';
  try{
   const guard=await invoke('virtual_input',{engine:'dom',steps:[{action:'wait',ms:1}]});if(guard.ok!==true)throw Error('ownership_guard_denied');
   const expected=await invoke('evaluate_script',{function:'()=>'+probe});
   if(!Array.isArray(expected)||expected.length!==6||expected[2]!=='hidden'||expected[3]!=='complete'||!Number.isFinite(expected[0])||!/^https?:\/\//.test(expected[1]))throw Error('document_guard_denied');
   check();dispatched=true;result=await invoke('evaluate_script',{function:'()=>('+executeInPage.toString()+')('+encode({steps:a.steps,waitForText:a.waitForText})+','+encode(expected)+','+deadline+')'});
   if(!result||typeof result.ok!=='boolean'||!Array.isArray(result.results))throw Error('invalid_receipt');
   if(result.ok&&a.waitForText){
    for(;;){check();const p=await invoke('evaluate_script',{function:'()=>({state:'+probe+',present:String(document.body?.innerText??"").slice(0,200000).includes('+encode(a.waitForText)+')})'});
     if(JSON.stringify(p.state)!==JSON.stringify(expected))throw Error('document_changed');
     if(p.present===true){result.verified=true;break}
     await new Promise(r=>setTimeout(r,Math.min(80,Math.max(1,deadline-Date.now()))));
    }
   }
   record.outcome=result.ok?'completed':result.unknown?'unknown':'stopped';return {...result,dispatched,operationId:a.operationId,totalMs:Date.now()-start};
  }catch(e){record.outcome=dispatched?'unknown':'not_started';return {ok:false,reason:['cancelled','connection_changed','deadline','ownership_guard_denied','document_guard_denied','document_changed','invalid_receipt'].includes(e.message)?e.message:'upstream_failure',dispatched,unknown:dispatched,operationId:a.operationId,...(result?{results:result.results}:{}),totalMs:Date.now()-start}}
  finally{record.active=false;record.until=Date.now()+ttlMs}
 };
}
export const runActionSequence=createSequenceRunner();
export async function scheduleActionSequence(a,connection,scheduler,signal){
 let opt;try{opt=validateSequence(a)}catch(e){return {content:[{type:'text',text:String(e.message)}],isError:true}}
 const deadlineAt=Date.now()+opt.timeoutMs,epochAbort=new AbortController();
 const generation=connection.connectionGeneration,session=connection.getSelectedSessionId?.();let changed=false;
 const disconnected=()=>{changed=true;epochAbort.abort()};const extStatus=ok=>{if(!ok)disconnected()};const sessions=()=>{if(connection.getSelectedSessionId?.()!==session)disconnected()};
 const combined=signal?AbortSignal.any([signal,epochAbort.signal]):epochAbort.signal;
 connection.on?.('disconnected',disconnected);connection.on?.('extension_disconnected',disconnected);connection.on?.('extension_status',extStatus);connection.on?.('sessions_updated',sessions);
 try{const result=await scheduler.run(actionSequenceSchema.name,opt,()=>runActionSequence(opt,(n,p,t)=>connection.callTool(n,p,t),{signal:combined,deadlineAt,live:()=>!changed&&connection.isConnected()&&connection.connectionGeneration===generation&&connection.getSelectedSessionId?.()===session}),{signal:combined,deadlineAt});
 return {content:[{type:'text',text:JSON.stringify(result)}],isError:!result.ok}}
 catch(e){return {content:[{type:'text',text:String(e.message)}],isError:true}}
 finally{connection.off?.('disconnected',disconnected);connection.off?.('extension_disconnected',disconnected);connection.off?.('extension_status',extStatus);connection.off?.('sessions_updated',sessions)}
}
