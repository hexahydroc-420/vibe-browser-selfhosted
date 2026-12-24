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
