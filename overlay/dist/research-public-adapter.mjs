import path from 'node:path';
import os from 'node:os';
import {publicUrl,publicResearch,persistPublic,wire} from './research-public.bundle.mjs';
const ARCHIVE=process.env.VIBE_EVIDENCE_DIR||path.join(os.tmpdir(),'vibe-research-evidence');
export function isPublicNewsUrl(raw){if(!publicUrl(raw))return false;const u=new URL(raw);return /\/(?:articles?|news)\//i.test(u.pathname)||/\/20\d{2}\/(?:\d{2}|[a-z]{3})\/\d{1,2}\//i.test(u.pathname)||/\/\d{4}\/\d{2}\/news\d+/i.test(u.pathname)||/\/news\d+(?:_\d+)?\.html$/i.test(u.pathname);}
export async function tryPublicNews(name,args,deps={}){
 if(String(name).toLowerCase().replace(/-/g,'_')!=='web_fetch'||args?.pageStateFormat||!isPublicNewsUrl(args?.url))return null;
 const get=deps.get??publicResearch,save=deps.save??persistPublic;let r;try{r=await get(args);}catch{return null;}
 if(!r.ok){
  // An explicit upstream refusal or safety failure is not a reason to replay through an authenticated tab.
  if(/^(HTTP_(401|403|404|429)|URL_POLICY_DENIED|DNS_POLICY_DENIED|REDIRECT_(POLICY_DENIED|DOWNGRADE|LIMIT)|CHALLENGE|PREVIEW_OR_LOGIN)$/.test(r.errorCode??'')){
   return {content:[{type:'text',text:'Public research fetch: '+JSON.stringify({schema:'vibe.public.article.v1',ok:false,errorCode:r.errorCode,status:r.status??null,retry_after:r.retry_after??null,method:r.method??'pinned_http',hint:'Use a permitted public alternate source; no automatic authenticated replay.'})}],isError:true};
  }return null;
 }
 if(!r.article_root||r.quality!=='usable')return null;
 try{r.archive=await save(r,ARCHIVE);}catch{r.archive={saved:false,reason:'archive_write_failed'};}
 return {content:[{type:'text',text:wire(r,args)}],isError:false};
}
