// Recover only through public DNS-pinned HTTP. No implicit authenticated-tab replay.
import {publicUrl,publicResearch} from './research-public.bundle.mjs';
function textOf(value){if(typeof value==='string')return value;return (value?.content??[]).filter(x=>x?.type==='text'&&typeof x.text==='string').map(x=>x.text).join('\n');}
function errorResult(message){return {content:[{type:'text',text:message}],isError:true};}
function looksLikeBinaryImage(s){
 if(!s||s.length<12)return false;
 const head=s.slice(0,64);
 if((head.includes('JFIF')||head.includes('Exif'))&&head.slice(0,4).includes('\uFFFD')||head.startsWith('\uFFFD\uFFFD\uFFFD')||head.startsWith('\u0089PNG')||head.startsWith('\uFFFDPNG')||/^GIF8[79]a/.test(head)||(head.startsWith('RIFF')&&head.slice(8,12)==='WEBP'))return true;
 const sample=s.slice(0,256);
 let bad=0;
 for(let i=0;i<sample.length;i++){const c=sample.charCodeAt(i);if(c===0xFFFD||c===0||(c<32&&c!==9&&c!==10&&c!==13))bad++;}
 return sample.length>=32&&bad/sample.length>0.15;
}
export async function recoverWebFetch(name,args,result,{timeoutMs=15000,publicFetch=publicResearch}={}){
 if(String(name).toLowerCase().replace(/-/g,'_')!=='web_fetch'||result?.isError)return result;
 const raw=textOf(result).trim();
 if(raw&&looksLikeBinaryImage(raw.replace(/^Fetched \S+\s*/,''))){
  if(publicUrl(args?.url)){
   try{
    const p=await publicFetch({url:args.url},{media:true,timeoutMs:Math.min(12000,timeoutMs)});
    if(p.ok&&p.method==='media_metadata')return {content:[{type:'text',text:JSON.stringify({url:p.final_url??args.url,quality:'metadata_only',media:p.media,note:'Binary image suppressed; use research_media_inspect(mode="ocr") or web_fetch(extract="OCR") to extract text.'})}]};
   }catch{}
  }
  return errorResult('web_fetch: binary image response suppressed; use research_media_inspect(mode="ocr") or web_fetch(extract="OCR") to inspect text.');
 }
 if(raw){let p;try{p=JSON.parse(raw);}catch{return result;}
 if(p?.success===true&&typeof p.content==='string'&&p.content.trim())return {content:[{type:'text',text:'Fetched '+(typeof p.url==='string'?p.url:args?.url)+'\n\n'+p.content}]};
 if(p?.success===false)return errorResult('web_fetch: upstream reported failure; use explicit page navigation if appropriate.');
 if(p?.success!==true)return result;}
 if(!publicUrl(args?.url))return errorResult('web_fetch: no usable content; public URL policy denied fallback.');
 try{const p=await publicFetch({url:args.url},{timeoutMs:Math.min(15000,timeoutMs)});if(p.ok&&p.text?.trim())return {content:[{type:'text',text:'Fetched '+(p.final_url??args.url)+' (pinned public HTTP fallback)\n\n'+p.text.slice(0,15000)}]};}catch{}
 return errorResult('web_fetch: no usable public content; use explicit page navigation if appropriate.');
}
