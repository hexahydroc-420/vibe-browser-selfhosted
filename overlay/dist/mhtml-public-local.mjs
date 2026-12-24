import {lookup} from 'node:dns/promises';
import {publicUrl,publicIPv4} from './research-public.bundle.mjs';
import {options} from './mhtml-archive.mjs';
async function browserCapture(){if(!process.env.VIBE_ARCHIVE_LOCAL_MODULE)throw Error('Optional ArchiveLocal module not configured (set VIBE_ARCHIVE_LOCAL_MODULE)');const m=await import(process.env.VIBE_ARCHIVE_LOCAL_MODULE);return m.browserCapture(...arguments);}
export const publicArchiveSchema={name:'research_mhtml_public',description:'LOCAL ONLY: capture 1–6 explicit public HTTP(S) URLs in a separate non-login Edge profile, compress and save MHTML. No authenticated tabs. Not exposed by the remote OAuth allowlist.',inputSchema:{type:'object',properties:{urls:{type:'array',items:{type:'string'},minItems:1,maxItems:6},compression:{type:'string',enum:['zstd','gzip','brotli','none'],default:'zstd'},level:{type:'integer'}},required:['urls'],additionalProperties:false}};
let busy=false;
export async function runPublicArchive(a){
 if(busy)throw Error('Public archive capture already running');
 if(!Array.isArray(a.urls)||a.urls.length<1||a.urls.length>6||new Set(a.urls).size!==a.urls.length||a.urls.some(u=>!publicUrl(u)))throw Error('1–6 distinct public URLs required');
 options(a);busy=true;
 try{for(const u of a.urls){let timer;const addresses=await Promise.race([lookup(new URL(u).hostname,{family:4,all:true}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Public URL DNS timeout')),3000)})]).finally(()=>clearTimeout(timer));if(!addresses.length||addresses.some(x=>!publicIPv4(x.address)))throw Error('Public URL DNS policy denied');}
 const rows=await browserCapture(a.urls.map((u,i)=>['page-'+(i+1),u]),false,{compression:a.compression,level:a.level},false);
 return {content:[{type:'text',text:JSON.stringify({source:'isolated-local-edge',results:rows.map(x=>x.error?{name:x.name,error:x.error}:{name:x.name,title:x.title,navMs:x.navMs,captureMs:x.captureMs,receipt:x.receipt})})}],isError:rows.every(x=>x.error)};
 }finally{busy=false;}
}
