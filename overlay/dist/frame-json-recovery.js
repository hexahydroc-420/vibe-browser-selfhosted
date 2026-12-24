// Captures only an explicitly selected browser GET/POST read operation.
// No headers, credential endpoints, raw request bodies, or network replay leave the local process.
const MAX_BODY=8*1024*1024;
const sensitive=/(?:auth|login|logout|session|secret|password|passwd|credential|token|cookie|apikey|api_key|identity|account|profile|payment|billing|invoice|userlist|allusers|logininfo|credential|認証|パスワード|秘密|トークン|個人情報)/i;
const fieldAllowed=/(?:project|job|title|description|detail|skill|location|prefecture|area|role|category|position|industry|language|technolog|rate|price|salary|reward|compensation|contract|remote|workstyle|workplace|workhour|startdate|enddate|status|require|welcome|summary|company|案件|業務|件名|職種|技術|スキル|勤務地|地域|契約|報酬|単価|給与|勤務|リモート|稼働|開始|終了|必須|歓迎|概要|詳細|募集|会社)/i;
const strongField=/(?:project|job|title|description|skill|案件|業務|職種|スキル|募集|技術)/i;
function safeValue(v){
  if(v===null||typeof v==='number'||typeof v==='boolean')return v;
  if(typeof v!=='string')return undefined;
  return v.slice(0,5000).replace(/\bBearer\s+[A-Za-z0-9._~-]{12,}/gi,'Bearer [redacted]')
    .replace(/(?:sk-(?:proj-)?[A-Za-z0-9_-]{18,}|AKIA[A-Z0-9]{16})/g,'[redacted]')
    .replace(/((?:password|api[_ -]?key|access[_ -]?token|secret)\s*[:=]\s*)[^\s,;]+/gi,'$1[redacted]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,"[redacted email]").replace(/([?&](?:token|key|secret|password|auth|code|signature)=)[^&#\s]+/gi,'$1[redacted]');
}
function decoded(s){if(typeof s!=='string'||s.length>MAX_BODY)return null;const t=s.replace(/^\s*\)\]\}'[,]?\s*/,'').trim();if(!/^[\[{]/.test(t))return null;try{return JSON.parse(t)}catch{return null}}
export function extractRows(raw){
 const root=decoded(raw);if(!root)return null;
 let best=null,score=0,visited=0;
 function visit(v,d){
   if(d>9||++visited>30000)return;
   if(typeof v==='string'){const x=decoded(v);if(x)visit(x,d+1);return}
   if(Array.isArray(v)){
     const sample=v.slice(0,8).filter(x=>x&&typeof x==='object'&&!Array.isArray(x));
     if(sample.length&&sample.some(x=>Object.keys(x).some(k=>strongField.test(k)&&!sensitive.test(k)))){
       const s=v.length;if(s>score){score=s;best=v}
     }
     // Do not walk all rows of a recognized record list.
     if(v===best)return;
     for(const x of v.slice(0,300))visit(x,d+1);
   }else if(v&&typeof v==='object')for(const [k,x] of Object.entries(v).slice(0,100))if(!sensitive.test(k))visit(x,d+1);
 }
 visit(root,0);if(!best)return {matchedRows:0,rows:[],fields:[],truncated:false};
 const fields=new Set();const rows=[];let chars=0;
 for(const x of best.slice(0,10000)){
   if(!x||typeof x!=='object'||Array.isArray(x))continue;
   const safe={}; const jobShape=Object.hasOwn(x,"description")&&(Object.hasOwn(x,"reqSkill")||Object.hasOwn(x,"jobType")||Object.hasOwn(x,"contract"));
   for(const [k,v] of Object.entries(x)){
     if(k.length>120||sensitive.test(k)||(!fieldAllowed.test(k)&&!(jobShape&&["name","pref","note"].includes(k))))continue;
     const val=safeValue(v);if(val===undefined)continue;
     safe[k]=val;fields.add(k)
   }
   if(!Object.keys(safe).length)continue;
   chars+=JSON.stringify(safe).length;if(chars>MAX_BODY)break;
   rows.push(safe)
 }
 return {matchedRows:best.length,rows,fields:[...fields].sort(),truncated:rows.length<best.length};
}
export function validateCapture(path,operation){
 if(typeof path!=='string'||path.length>240||!/^\/[A-Za-z0-9_./%-]+$/.test(path)||sensitive.test(path))throw Error('Supply a nonsensitive exact URL path, without query or fragment');
 if(typeof operation!=='string'||operation.length>80||!/^(?:get|list|search|query|find|read)[A-Za-z0-9_]*$/i.test(operation)||sensitive.test(operation))throw Error('Supply a nonsensitive read-only operation name, such as getAllProjects');
}
function exactRPC(value,operation,depth=0){
 if(depth>5||value===null||value===undefined)return false;
 if(typeof value==='string'){
   if(value===operation)return true;
   const x=decoded(value);return x!==null&&exactRPC(x,operation,depth+1);
 }
 if(Array.isArray(value)){
   // Google Apps Script and simple RPC: first array element is the operation.
   return typeof value[0]==='string'&&value[0]===operation;
 }
 if(typeof value==='object'){
   for(const k of ['operation','method','action','function','functionName','operationName']){
     if(Object.hasOwn(value,k))return value[k]===operation;
   }
   for(const k of ['request','formData']){
     if(!Object.hasOwn(value,k))continue;
     const x=value[k];
     if(k==='request'&&Array.isArray(x)&&x.length===1&&typeof x[0]==='string'&&exactRPC(x[0],operation,depth+1))return true;
     if(exactRPC(x,operation,depth+1))return true;
   }
 }
 return false;
}
export function matchesOperation(req,path,operation,origin){
 try{
   const u=new URL(req.url);
   if(!['https:','http:'].includes(u.protocol)||u.pathname!==path||!['GET','POST'].includes(req.method)||(origin&&u.origin!==origin))return false;
   if(req.method==='GET'){
     if(u.pathname.split('/').at(-1)===operation)return true;
     for(const k of ['operation','method','action','function','functionName','operationName','request']){
       const values=u.searchParams.getAll(k);
       if(values.length===1&&exactRPC(values[0],operation))return true;
     }
     return false;
   }
   const b=String(req.postData||'');if(!b||b.length>250000)return false;
   const x=decoded(b);if(x!==null)return exactRPC(x,operation);
   const data=new URLSearchParams(b);const requests=data.getAll('request');
   if(requests.length===1)return exactRPC(requests[0],operation);
   for(const k of ['operation','method','action','function','functionName','operationName']){
     const values=data.getAll(k);if(values.length===1&&values[0]===operation)return true;
   }
   return false;
 }catch{return false}
}
// Canonical exact duplicates only; near matches are not silently merged.
function canonicalRow(row){return JSON.stringify(Object.entries(row).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,typeof v==='string'?v.normalize('NFKC').replace(/\s+/g,' ').trim():v]))}
export function searchRows(entry,args){
 const kws=args.keywords;
 if(!Array.isArray(kws)||!kws.length||kws.length>12||kws.some(x=>typeof x!=='string'||!x.trim()||x.length>160))throw Error('Supply 1–12 literal keywords');
 const normalize=s=>String(s).normalize('NFKC').toLocaleLowerCase();
 const terms=kws.map(normalize),mode=args.mode==='all'?'all':'any';
 const exclude=args.exclude??[];
 if(!Array.isArray(exclude)||exclude.length>12||exclude.some(x=>typeof x!=='string'||!x.trim()||x.length>160))throw Error('Invalid exclusion terms');
 const negatives=exclude.map(normalize);
 if(args.fields!==undefined&&(!Array.isArray(args.fields)||args.fields.length>20||args.fields.some(x=>typeof x!=='string'||x.length>120)))throw Error('Invalid field projection');
 const scanned=entry.rows.filter(row=>{const s=normalize(Object.values(row).join('\n'));return (mode==='all'?terms.every(t=>s.includes(t)):terms.some(t=>s.includes(t)))&&!negatives.some(t=>s.includes(t));});
 const unique=new Map();for(const row of scanned){const k=canonicalRow(row);if(!unique.has(k))unique.set(k,row)}
 const rows=args.deduplicate===false?scanned:[...unique.values()];
 const fields=args.fields?.length?entry.fields.filter(x=>args.fields.includes(x)):entry.fields;
 const offset=Number(args.offset??0),limit=Number(args.limit??20);
 if(!Number.isSafeInteger(offset)||offset<0||offset>10000||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('Invalid offset or limit');
 const sample=[];let size=0;
 for(const r of rows.slice(offset,offset+limit)){
   const record=Object.fromEntries(fields.filter(k=>Object.hasOwn(r,k)).map(k=>[k,typeof r[k]==='string'?r[k].slice(0,1800):r[k]]));
   size+=JSON.stringify(record).length;if(size>50000)break;sample.push(record);
 }
 const byKeyword=Object.fromEntries(kws.map((k,i)=>[k,rows.filter(r=>normalize(Object.values(r).join('\n')).includes(terms[i])).length]));
 return {matched:rows.length,matchedBeforeDedup:scanned.length,exactDuplicateCount:scanned.length-unique.size,totalCached:entry.rows.length,sourceRows:entry.matchedRows,captureTruncated:entry.truncated,offset,returned:sample.length,nextOffset:offset+sample.length<rows.length&&sample.length?offset+sample.length:null,byKeyword,fields,records:sample};
}
export async function captureJson(cdp,root,descendants,args){
 const p=args.path,op=args.operation;validateCapture(p,op);
 const origin=args.origin;if(!origin||!/^https?:\/\//.test(origin))throw Error('Validated response origin required');
 const timeout=Math.min(25000,Math.max(2000,Number(args.timeout)||12000));
 const requests=new Map();const enabled=new Set();
 let resolve,finished=false;const result=new Promise(r=>resolve=r);
 const done=v=>{if(!finished){finished=true;resolve(v)}};
 async function enable(s){if(enabled.has(s))return;enabled.add(s);try{await cdp.send('Network.enable',{maxTotalBufferSize:MAX_BODY,maxResourceBufferSize:MAX_BODY,maxPostDataSize:250000},s,2500)}catch{}}
 const listener=m=>{
   const s=m.sessionId;
   if(m.method==='Target.attachedToTarget'&&m.params?.targetInfo?.type==='iframe'&&descendants(cdp,root).includes(s))enable(m.params.sessionId);
   if(!s||!descendants(cdp,root).includes(s)||finished)return;
   const a=m.params||{},key=s+'|'+a.requestId;
   if(m.method==='Network.requestWillBeSent'){requests.delete(key);if(['Fetch','XHR'].includes(a.type)&&matchesOperation(a.request||{},p,op,origin)&&requests.size<128)requests.set(key,{session:s,requestId:a.requestId,eligible:false});}
   if(m.method==='Network.responseReceived'&&requests.has(key)){
     const r=requests.get(key);let finalOrigin;try{finalOrigin=new URL(a.response?.url).origin}catch{};r.eligible=finalOrigin===origin&&a.response?.status>=200&&a.response?.status<300&&/(?:application\/(?:[^;]+\+)?json|text\/plain)/i.test(a.response?.mimeType||'');
   }
   if(m.method==='Network.loadingFinished'&&requests.get(key)?.eligible){
     requests.delete(key);
     if(a.encodedDataLength>MAX_BODY){done({error:'Selected response exceeds 8 MiB capture limit'});return}
     cdp.send('Network.getResponseBody',{requestId:a.requestId},s,5000).then(r=>{
       let raw=r.body||'';
       if(r.base64Encoded){if(raw.length>MAX_BODY*1.5){done({error:'Response too large'});return}raw=Buffer.from(raw,'base64').toString('utf8')}
       if(Buffer.byteLength(raw,'utf8')>MAX_BODY){done({error:'Response too large'});return}
       const records=extractRows(raw);if(!records){done({error:'Selected response is not a supported JSON payload'});return}
       done({records});
     }).catch(e=>done({error:'Response body unavailable: '+String(e.message).slice(0,120)}))
   }
 };
 cdp.events.add(listener);let timer;
 try{
   await Promise.all(descendants(cdp,root).map(enable));
   timer=setTimeout(()=>done({error:'No matching readable JSON response observed before timeout (request may have occurred before capture or have a different path/operation)'}),timeout);
   if(args.reload===true)await cdp.send('Page.reload',{ignoreCache:false},root,4500);
   return await result
 }finally{clearTimeout(timer);cdp.events.delete(listener);await Promise.all([...enabled].map(s=>cdp.send('Network.disable',{},s,1000).catch(()=>{})))}
}

