import os from 'node:os';
import * as z from 'node:zlib';
import {promisify} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
export const STORE=process.env.VIBE_ARCHIVE_DIR||path.join(os.tmpdir(),'vibe-mhtml-archives');
export const MAX_RAW=64*1024*1024; const MAX_NATIVE=12*1024*1024;
const levels={zstd:[1,3,5,9],gzip:[1,6,9],brotli:[1,4,6,9],none:[0]},defaults={zstd:3,gzip:6,brotli:4,none:0},ext={zstd:'.mhtml.zst',gzip:'.mhtml.gz',brotli:'.mhtml.br',none:'.mhtml'};
const sha=b=>createHash('sha256').update(b).digest('hex'),p=promisify;
export function validateMhtml(b){
 if(!Buffer.isBuffer(b)||b.length<64||b.length>MAX_RAW)throw Error('MHTML byte limit exceeded or empty');
 const h=b.subarray(0,65536).toString('utf8').split(/\r?\n\r?\n/,1)[0];
 if(!/^MIME-Version:\s*1\.0\s*$/im.test(h)||!/^Content-Type:\s*multipart\/related\b/im.test(h))throw Error('Not a Chromium MHTML multipart archive');return b;
}
export function options(a={}){const codec=a.compression??'zstd',level=a.level??defaults[codec];if(!Object.hasOwn(levels,codec)||!levels[codec].includes(level))throw Error('Unsupported compression or level');return {codec,level};}
export async function compress(b,codec,level){const c=z.constants;switch(codec){
 case 'zstd':return p(z.zstdCompress)(b,{params:{[c.ZSTD_c_compressionLevel]:level,[c.ZSTD_c_checksumFlag]:1},pledgedSrcSize:b.length});
 case 'gzip':return p(z.gzip)(b,{level});
 case 'brotli':return p(z.brotliCompress)(b,{params:{[c.BROTLI_PARAM_QUALITY]:level,[c.BROTLI_PARAM_SIZE_HINT]:b.length}});
 case 'none':return b;default:throw Error('Unknown compression');}}
export async function decompress(b,codec){const o={maxOutputLength:MAX_RAW};switch(codec){case 'zstd':return p(z.zstdDecompress)(b,o);case 'gzip':return p(z.gunzip)(b,o);case 'brotli':return p(z.brotliDecompress)(b,o);case 'none':if(b.length>MAX_RAW)throw Error('Raw byte limit');return b;default:throw Error('Unknown compression');}}
export async function measure(b,codec,level){validateMhtml(b);let t=performance.now();const data=await compress(b,codec,level),encodeMs=performance.now()-t;t=performance.now();const raw=await decompress(data,codec),decodeMs=performance.now()-t;if(!raw.equals(b))throw Error('Archive decompression mismatch');return {data,codec,level,rawBytes:b.length,compressedBytes:data.length,encodeMs:Math.round(encodeMs*10)/10,decodeMs:Math.round(decodeMs*10)/10,sha256:sha(b),compressedSha256:sha(data)};}
let queue=Promise.resolve();
export async function saveArchive(raw,a={},details={},store=STORE){
 const job=queue.catch(()=>{}).then(async()=>{
 const {codec,level}=options(a),m=await measure(raw,codec,level),data=m.data;delete m.data;
 await fs.mkdir(store,{recursive:true});const entries=await fs.readdir(store,{withFileTypes:true});let used=0;for(const e of entries){if(e.isFile())used+=(await fs.stat(path.join(store,e.name))).size;}
 if(entries.length>=2000||used+data.length+4096>1024**3)throw Error('Archive quota reached');
 const id=new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().replaceAll('-','').slice(0,12),file=id+ext[codec],dest=path.join(store,file),tmp=dest+'.tmp',meta=dest+'.json';
 const receipt={archiveId:id,file,format:'mhtml',...m,source:details.source??'browser',captureMs:details.captureMs??null,createdAt:new Date().toISOString(),verified:true};
 try{await fs.writeFile(tmp,data,{flag:'wx'});await fs.rename(tmp,dest);await fs.writeFile(meta,JSON.stringify(receipt,null,2),{flag:'wx'});}catch(e){await fs.rm(tmp,{force:true}).catch(()=>{});await fs.rm(dest,{force:true}).catch(()=>{});throw e;}return receipt;
 });queue=job;return job;
}
export async function restoreArchive(file,output,store=STORE){
 if(path.basename(file)!==file||!/^[0-9TZ-]+-(?:[a-f0-9]{12}|[a-f0-9]{8}-[a-f0-9]{3})\.mhtml(?:\.(?:zst|gz|br))?$/.test(file))throw Error('Invalid archive filename');
 const src=path.join(store,file),m=JSON.parse(await fs.readFile(src+'.json','utf8'));if((await fs.stat(src)).size>MAX_RAW+65536)throw Error('Compressed archive limit');
 const b=await fs.readFile(src);if(sha(b)!==m.compressedSha256)throw Error('Compressed SHA-256 mismatch');const raw=validateMhtml(await decompress(b,m.codec));if(sha(raw)!==m.sha256||raw.length!==m.rawBytes)throw Error('Restored archive SHA-256 mismatch');
 const dest=output??path.join(store,m.archiveId+'-restored.mhtml');await fs.writeFile(dest,raw,{flag:'wx'});return {file:dest,bytes:raw.length,sha256:m.sha256,verified:true};
}
export function withMhtmlSchema(t){if(t.name!=='research_capture')return t;const props={...t.inputSchema.properties};props.mode={...props.mode,enum:[...new Set([...(props.mode?.enum??[]),'mhtml'])],description:'Image capture or mhtml (local archive of explicit tab, metadata only).'};props.archiveEngine={type:'string',enum:['auto','cdp','pageCapture'],default:'auto',description:'Native engine selection; pageCapture requires optional user-granted permission.'};props.archiveSource={type:'string',enum:['auto','native','external'],default:'auto',description:'Auto uses native extension or an already approved local CDP connection. External explicitly requests a new approval if needed.'};props.compression={type:'string',enum:['zstd','gzip','brotli','none'],default:'zstd'};props.level={type:'integer',description:'zstd 1/3/5/9; gzip 1/6/9; brotli 1/4/6/9; none 0'};return {...t,inputSchema:{...t.inputSchema,properties:props}};}
export async function runMhtml(a,bridge,frame,tool){
 options(a);if(!Number.isSafeInteger(a.tabId)||a.tabId<=0)throw Error('Explicit Vibe tab ID required');
 const engine=a.archiveEngine??'auto';if(!['auto','cdp','pageCapture'].includes(engine))throw Error('Invalid archiveEngine');const route=a.archiveSource??'auto';if(!['auto','native','external'].includes(route))throw Error('Invalid archiveSource');
 const native=tool?.inputSchema?.properties?.mode?.enum?.includes('mhtml')===true;
 let raw,source;const t=performance.now();
 if(route!=='external'&&native){if(engine==='pageCapture'&&!tool.inputSchema.properties.archiveEngine)throw Error('Native pageCapture engine unavailable; reload extension');
 const r=await bridge.callTool('research_capture',{tabId:a.tabId,mode:'mhtml',...(tool.inputSchema.properties.archiveEngine?{archiveEngine:engine}:{})},45000);if(r?.isError)throw Error('Native MHTML capture failed');
 const d=JSON.parse(r.content?.filter(x=>x.type==='text').map(x=>x.text).join('\n'));
 if(d.kind!=='vibe-mhtml-gzip-v1'||typeof d.payload!=='string'||d.payload.length>16*1024*1024||!Number.isInteger(d.rawBytes)||d.rawBytes>MAX_NATIVE)throw Error('Invalid native archive response');
 raw=await p(z.gunzip)(Buffer.from(d.payload,'base64'),{maxOutputLength:MAX_NATIVE});if(raw.length!==d.rawBytes)throw Error('Native archive length mismatch');source=d.engine==='pageCapture'?'native-pageCapture':'native-extension-cdp';
 }else{if(engine==='pageCapture')throw Error('Native pageCapture engine unavailable');if(route==='native')throw Error('Native archive extension is not loaded; reload the Vibe extension normally');if(route==='auto'&&!frame.available())throw Error('Native archive extension is not loaded and no approved local CDP connection exists. Reload the extension, or explicitly select archiveSource=external to request approval.');raw=await frame.captureMhtml(a.tabId,bridge,route==='external');source='approved-local-cdp';}
 const receipt=await saveArchive(raw,a,{source,captureMs:Math.round((performance.now()-t)*10)/10});return {content:[{type:'text',text:JSON.stringify(receipt)}]};
}
