// Bounded image policy, native capture preferred. No caller-provided command line.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {acquire,publicUrl} from './research-public.bundle.mjs';
const FF=process.env.VIBE_FFMPEG_PATH||'ffmpeg';
const NAMES=new Set(['take_screenshot','research_capture']);
const FORMATS=['webp','webp-lossless','png','jpeg','original','auto'];
const norm=n=>String(n).toLowerCase().replace(/-/g,'_');
export function imageTool(n){return NAMES.has(norm(n));}
export function withImageSchema(t){
 if(!imageTool(t.name))return t;
 const props={...t.inputSchema.properties,format:{type:'string',enum:FORMATS,default:'webp',description:'WebP Q92 default; true lossless WebP from PNG, optimized PNG, JPEG; original only for research_capture image mode.'},quality:{type:'integer',minimum:10,maximum:100,default:92},detail:{type:'string',enum:['low','high'],default:'high'},maxWidth:{type:'integer',minimum:320,maximum:8192,description:'Optional explicit downscale; otherwise native resolution.'},maxHeight:{type:'integer',minimum:320,maximum:8192},maxPixels:{type:'integer',minimum:100000,maximum:16000000},grayscale:{type:'boolean',default:false}};
 if(norm(t.name)==='take_screenshot')props.allowActivation={type:'boolean',default:true,description:'Permit temporary activation only when background capture fails; restore prior tab when safe.'};
 if(norm(t.name)==='research_capture'){props.mode={type:'string',enum:['viewport','full','region','element','image','image_url'],default:'viewport'};props.imageUrl={type:'string',maxLength:4096,description:'Explicit public HTTP(S) image URL for image_url mode; DNS pinned, no credentials.'};props.scrollRegion={type:'boolean',default:false,description:'Explicit opt-in for one viewport-sized document region in an owned hidden tab. Temporarily scroll and verify restoration; no activation. Scroll events may change page content.'};}
 return {...t,inputSchema:{...t.inputSchema,properties:props}};
}
export function prepareImage(name,args){
 if(!imageTool(name))return null;
 const f=args.format??'webp';if(!FORMATS.includes(f))throw Error('Unsupported image format');
 if(f==='original'&&(norm(name)!=='research_capture'||!['image','image_url'].includes(args.mode)))throw Error('Original format requires image or image_url mode');
 if(args.mode==='image_url'&&!publicUrl(args.imageUrl))throw Error('Public image URL policy denied');
 if(!Number.isSafeInteger(args.tabId)||args.tabId<0)throw Error('Explicit tabId required');
 for(const [key,min,max] of [['quality',10,100],['maxWidth',320,8192],['maxHeight',320,8192],['maxPixels',100000,16000000]])if(args[key]!==undefined&&(!Number.isInteger(args[key])||args[key]<min||args[key]>max))throw Error('Invalid '+key);
 if(args.allowActivation!==undefined&&typeof args.allowActivation!=='boolean')throw Error('Invalid allowActivation');
 if(args.scrollRegion!==undefined&&(typeof args.scrollRegion!=='boolean'||args.scrollRegion&&!(norm(name)==='research_capture'&&args.mode==='region'&&[args.x,args.y,args.width,args.height].every(Number.isFinite)&&args.x>=0&&args.y>=0&&args.width>0&&args.height>0)))throw Error('scrollRegion requires valid region capture');
 const a={...args,format:['webp-lossless','auto'].includes(f)?'png':f};if(norm(name)==='take_screenshot')a.allowActivation=args.allowActivation!==false;else a.allowActivation=false;delete a.pageStateFormat;delete a.page_state_format;return {format:f,args:a};
}
export function inspectImage(b){
 if(b.length<16)throw Error('Invalid image');
 if(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&b.length>=24)return {mime:'image/png',width:b.readUInt32BE(16),height:b.readUInt32BE(20)};
 if(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'){
   let p=12;while(p+8<=b.length){const tag=b.toString('ascii',p,p+4),n=b.readUInt32LE(p+4),o=p+8;if(o+n>b.length)break;
   if(tag==='VP8X'&&n>=10)return {mime:'image/webp',width:1+b.readUIntLE(o+4,3),height:1+b.readUIntLE(o+7,3)};
   if(tag==='VP8L'&&n>=5&&b[o]===0x2f){const v=b.readUInt32LE(o+1);return {mime:'image/webp',width:(v&0x3fff)+1,height:((v>>>14)&0x3fff)+1};}
   if(tag==='VP8 '&&n>=10&&b[o+3]===0x9d&&b[o+4]===1&&b[o+5]===0x2a)return {mime:'image/webp',width:b.readUInt16LE(o+6)&0x3fff,height:b.readUInt16LE(o+8)&0x3fff};
   p=o+n+(n&1);}
 }
 if(b[0]===255&&b[1]===216){let p=2;while(p+4<=b.length){if(b[p++]!==255)break;while(b[p]===255)p++;const m=b[p++];if(m===0xda||m===0xd9)break;if(m===1||(m>=0xd0&&m<=0xd7))continue;if(p+2>b.length)break;const n=b.readUInt16BE(p);if(n<2||p+n>b.length)break;if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(m)&&n>=7)return {mime:'image/jpeg',height:b.readUInt16BE(p+3),width:b.readUInt16BE(p+5)};p+=n;}}
 if(['GIF87a','GIF89a'].includes(b.toString('ascii',0,6)))return {mime:'image/gif',width:b.readUInt16LE(6),height:b.readUInt16LE(8)};
 throw Error('Unsupported or malformed image');
}
export async function encode(b,format,options={}){
 const exe=options.exe??process.env.VIBE_PYTHON_PATH??'python';
 const script=fileURLToPath(new URL('./image-codec.py',import.meta.url));
 const a=options.args??{},params=[script,format,String(a.quality??92),String(a.maxWidth??8192),String(a.maxHeight??8192),String(a.maxPixels??16000000),a.grayscale?'1':'0',a.detail==='low'?'1':'0',...(options.crop??[]).map(String)];
 return new Promise((resolve,reject)=>{const p=spawn(exe,params,{windowsHide:true,stdio:['pipe','pipe','pipe']});let chunks=[],size=0,done=false;const finish=(e,v)=>{if(done)return;done=true;clearTimeout(timer);e?reject(e):resolve(v)};const timer=setTimeout(()=>{p.kill();finish(Error('Image encoder timeout'))},20000);p.stdout.on('data',x=>{size+=x.length;if(size>6000000){p.kill();finish(Error('Encoded image exceeds byte budget'))}else chunks.push(x)});p.stderr.resume();p.stdin.on('error',()=>{});p.on('error',e=>finish(e));p.on('close',code=>code===0&&size?finish(null,Buffer.concat(chunks)):finish(Error('Image encoding failed (unsupported, animated, oversized, or pixel verification failed)')));p.stdin.end(b);});
}
function bound(info){if(!info.width||!info.height||info.width>8192||info.height>8192||info.width*info.height>16000000)throw Error('Image dimensions exceed limit; select region or explicit downscale');}
async function sourceInfo(b,mime){
 if(mime==='image/avif'){
  if(b.length<16||b.toString('ascii',4,8)!=='ftyp')throw Error('Invalid AVIF');
  const d=JSON.parse((await encode(b,'inspect')).toString());if(d.format!=='AVIF')throw Error('Image MIME mismatch');return {mime,width:d.width,height:d.height};
 }
 return inspectImage(b);
}
async function convert(b,target,args,info){
 if(target==='original')return b;
 if(target==='auto'){
  const lossy=await encode(b,'webp',{args});
  const lossless=await encode(b,'webp-lossless',{args}).catch(()=>null);
  return lossless&&lossless.length<=lossy.length?lossless:lossy;
 }
 return encode(b,target,{args});
}
export async function finishImage(result,plan){
 if(result?.isError)return result;
 const blocks=result?.content??[];if(!blocks.some(x=>x.type==='image'))throw Error('Capture returned no image');
 const content=[];for(const x of blocks){if(x.type!=='image'){content.push(x);continue;}
 if(typeof x.data!=='string'||x.data.length>8000100)throw Error('Image exceeds byte budget');
 let b=Buffer.from(x.data,'base64'),info=await sourceInfo(b,x.mimeType);const originalBytes=b;bound(info);
 if(info.mime!==x.mimeType)throw Error('Image MIME mismatch');
 const sourceMime=info.mime,sourceWidth=info.width,sourceHeight=info.height,target=plan.format;
 const original=target==='original';
 if(original&&sourceMime==='image/avif')throw Error('AVIF original is not advertised as an AI-compatible image; select webp or png');
 if(plan.legacy&&['webp-lossless','png','auto'].includes(target))throw Error('True lossless screenshot requires extension reload; current source is JPEG');
 if(!original){
  if(plan.convert||plan.legacy||['webp-lossless','auto'].includes(target)||target==='png'){
   if(!plan.legacy&&!plan.convert&&['webp-lossless','auto','png'].includes(target)&&sourceMime!=='image/png')throw Error('Lossless mode requires original PNG capture');
   const v=await convert(b,target,plan.convert||plan.legacy?plan.args:{quality:plan.args?.quality??92},info);
   const q=inspectImage(v);bound(q);
   if(!plan.convert&&!plan.legacy&&(q.width!==info.width||q.height!==info.height))throw Error('Encoder changed dimensions');
   if(target!=='png'||plan.convert||plan.legacy||v.length<b.length){b=v;info=q;}
  }else if(info.mime!=='image/'+target)throw Error('Requested image format not returned');
 }
 const lossless=target==='webp-lossless'||target==='png'||(target==='auto'&&losslessWebp(b));
 content.push({...x,data:b===originalBytes?x.data:b.toString('base64'),mimeType:info.mime});
 content.push({type:'text',text:JSON.stringify({image:{width:info.width,height:info.height,bytes:b.length,mimeType:info.mime,format:target,sourceMimeType:sourceMime,sourceWidth,sourceHeight,nativeCapture:plan.publicSource?null:!plan.legacy,source:plan.publicSource?'public-pinned-http':plan.legacy?'legacy-browser':'native-browser',losslessPixels:original?null:lossless,...(plan.legacy?{sourceQuality:90,activationFallback:!!plan.activationFallback,note:'Legacy extension uses JPEG capture; no claim of source losslessness. Native WebP requires extension reload.'}:{})}})});
 }return {...result,content};
}
export async function runImageCapture(name,plan,bridge,tool){
 const a=plan.args;
 if(a.mode==='image_url'){
  const r=await acquire(a.imageUrl,{timeoutMs:15000});
  const mime=String(r.headers['content-type']??'').split(';')[0].trim().toLowerCase();
  if(r.status!==200||!['image/png','image/jpeg','image/webp','image/gif','image/avif'].includes(mime)||!r.bytes?.length)throw Error('Public image unavailable or unsupported MIME');
  return finishImage({content:[{type:'image',data:r.bytes.toString('base64'),mimeType:mime}]},{...plan,publicSource:true,convert:plan.format!=='original'});
 }
 const native=tool?.inputSchema?.properties?.format?.enum?.includes('webp')===true;
 if(a.scrollRegion===true&&!native)throw Error('Native capture required for guarded scrolling');
 if(native){
  if(name==='research_capture'&&a.mode==='region'&&[a.x,a.y,a.width,a.height].every(Number.isFinite)&&a.x>=0&&a.y>=0&&a.width>0&&a.height>0){
   const read=async()=>{const r=await bridge('evaluate_script',{tabId:a.tabId,function:'()=>[innerWidth,innerHeight,scrollX,scrollY,devicePixelRatio,performance.timeOrigin,document.visibilityState]'},5000);if(r?.isError)throw Error('Viewport unavailable');const x=JSON.parse(r.content.find(c=>c.type==='text').text.split('\n---')[0]);return x.result??x;};
   const initial=await read();const [iw,ih,ix,iy]=initial;
   const inside=v=>Array.isArray(v)&&v[0]>0&&v[1]>0&&a.x>=v[2]&&a.y>=v[3]&&a.x+a.width<=v[2]+v[0]&&a.y+a.height<=v[3]+v[1];
   if(plan.requireViewport&&!inside(initial))throw Error('Revealed viewport changed');
   if(a.scrollRegion===true&&!inside(initial)){
    const stateCode='[innerWidth,innerHeight,scrollX,scrollY,devicePixelRatio,performance.timeOrigin,document.visibilityState,location.href,document.readyState,document.scrollingElement?.scrollWidth,document.scrollingElement?.scrollHeight]';
    const evaluate=async function(fn){const r=await bridge('evaluate_script',{tabId:a.tabId,function:fn},5000);if(r?.isError)throw Error('Region guard evaluation failed');const x=JSON.parse(r.content.find(c=>c.type==='text').text.split('\n---')[0]);if(x.success===false)throw Error('Region guard evaluation failed');return x.result??x;};
    const guard=async()=>{const r=await bridge('virtual_input',{tabId:a.tabId,engine:'dom',steps:[{action:'wait',ms:1}]},5000);if(r?.isError)throw Error('Region ownership guard denied');const x=JSON.parse(r.content.find(c=>c.type==='text').text.split('\n---')[0]);if((x.result??x).ok!==true)throw Error('Region ownership guard denied');};
    const state=()=>evaluate('()=>'+stateCode),same=(x,y)=>JSON.stringify(x)===JSON.stringify(y),identity=v=>[v[0],v[1],...v.slice(4)];
    await guard();const origin=await state();if(!same(origin.slice(0,7),initial)||origin[6]!=='hidden'||origin[8]!=='complete'||!Number.isFinite(origin[9])||!Number.isFinite(origin[10])||a.width>iw||a.height>ih||a.x+a.width>origin[9]+1||a.y+a.height>origin[10]+1)throw Error('Region is not safely scrollable');
    const move=async(expected,x,y)=>evaluate('()=>{if(JSON.stringify('+stateCode+')!==JSON.stringify('+JSON.stringify(expected)+'))return null;window.scrollTo({left:'+JSON.stringify(x)+',top:'+JSON.stringify(y)+',behavior:"instant"});return '+stateCode+';}');
    const targetX=Math.max(0,Math.min(a.x-Math.min(16,Math.max(0,iw-a.width)),origin[9]-iw)),targetY=Math.max(0,Math.min(a.y-Math.min(16,Math.max(0,ih-a.height)),origin[10]-ih));
    let moved=null,restored=false,result,captureErr=null;try{
     moved=await move(origin,targetX,targetY);
     if(!moved||!same(identity(moved),identity(origin))||!inside(moved))throw Error('Region reveal failed or document changed');
     if(!same(moved,await state()))throw Error('Region changed after reveal');
     result=await runImageCapture(name,{...plan,requireViewport:true,args:{...a,scrollRegion:false}},bridge,tool);
     if(!same(moved,await state()))throw Error('Region changed during capture');
    }catch(e){
     captureErr=e;
    }finally{
     if(moved&&same(identity(moved),identity(origin))){try{await guard();if(same(moved,await state())){const end=await move(moved,origin[2],origin[3]);restored=same(end,origin)&&same(await state(),origin);}}catch{}}
    }
    if(moved&&!restored)throw Error('Region scroll restoration not verified; no image returned');
    if(captureErr)throw captureErr;
    if(result?.isError)return result;
    return {...result,content:[...result.content,{type:'text',text:JSON.stringify({scrollRegion:{temporary:true,restored:true,original:[ix,iy],capture:[moved[2],moved[3]],documentIdentityVerified:true}})}]};
   }
   const before=initial;const [w,h,sx,sy]=before;
   // region coordinates are document CSS pixels; only handle regions entirely inside current viewport.
   if(Array.isArray(before)&&Number.isFinite(sx)&&Number.isFinite(sy)&&w>0&&h>0&&a.x>=sx&&a.y>=sy&&a.x+a.width<=sx+w&&a.y+a.height<=sy+h){
    const lossless=['png','webp-lossless','auto'].includes(plan.format);
    const request={tabId:a.tabId,mode:'viewport',format:lossless?'png':'webp',quality:100,dexterQuick:true,allowActivation:false};
    // A caller timeout is not proof the browser command was cancelled.
    // Give the single 3s preflight + 12s raw command transport headroom.
    const raw=await bridge('research_capture',request,20000);
    if(raw?.isError)return raw;
    const block=raw.content?.find(c=>c.type==='image');if(!block||block.data.length>8000100)throw Error('Capture unavailable');
    const b=Buffer.from(block.data,'base64'),info=inspectImage(b);bound(info);
    if((lossless&&info.mime!=='image/png')||(!lossless&&!['image/webp','image/png'].includes(info.mime))||Math.abs(info.width/info.height/(w/h)-1)>.02)throw Error('Viewport geometry mismatch');
    if(JSON.stringify(before)!==JSON.stringify(await read()))throw Error('Viewport changed');
    const box=[Math.floor((a.x-sx)*info.width/w),Math.floor((a.y-sy)*info.height/h),Math.ceil((a.x+a.width-sx)*info.width/w),Math.ceil((a.y+a.height-sy)*info.height/h)];
    const target=plan.format==='auto'?'webp-lossless':plan.format;
    const encoded=await encode(b,target,{args:a,crop:box}),out=inspectImage(encoded);bound(out);
    return {content:[{type:'image',data:encoded.toString('base64'),mimeType:out.mime},{type:'text',text:JSON.stringify({image:{width:out.width,height:out.height,bytes:encoded.length,mimeType:out.mime,source:'viewport-local-crop',cssRegion:[a.x,a.y,a.width,a.height],losslessPixels:lossless&&['png','webp-lossless'].includes(target),sourceMimeType:info.mime}})}]};
   }
  }
  const {scrollRegion,...nativeArgs}=a;const r=await bridge(name,nativeArgs,45000);return finishImage(r,plan);
 }
 if(a.mode==='image'||plan.format==='original'||['webp-lossless','png','auto'].includes(plan.format))throw Error('Native image/lossless capture requires Vibe extension reload; public image_url mode remains available');
 const legacy={tabId:a.tabId,mode:name==='take_screenshot'?'viewport':a.mode??'viewport',quality:90};
 for(const k of ['x','y','width','height','selector'])if(a[k]!==undefined)legacy[k]=a[k];
 let r;try{r=await bridge('research_capture',legacy,45000);}catch(e){r={isError:true,content:[{type:'text',text:String(e.message??e)}]};}
 if(r?.isError&&name==='take_screenshot'&&a.allowActivation!==false){const alt=await legacyVisibleCapture(a,bridge);if(alt)return finishImage(alt,{...plan,legacy:true,activationFallback:true});}
 return finishImage(r,{...plan,legacy:true});
}

function losslessWebp(b){if(b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WEBP')return false;for(let p=12;p+8<=b.length;){const n=b.readUInt32LE(p+4),tag=b.toString('ascii',p,p+4);if(p+8+n>b.length)return false;if(tag==='VP8L')return true;if(tag==='VP8 ')return false;p+=8+n+(n&1);}return false;}
function activeId(r){if(r?.isError)return null;const text=(r?.content??[]).filter(c=>c.type==='text').map(c=>c.text).join('\n');const a=[...text.matchAll(/^Page (\d+) \[ACTIVE\]:/gm)];return a.length===1?Number(a[0][1]):null;}
async function legacyVisibleCapture(a,bridge){
 const prior=activeId(await bridge('list_pages',{},5000));if(!prior)return null;
 let out;
 try{
  out=await bridge('take_screenshot',{tabId:a.tabId,quality:90,maxWidth:2048,detail:'high',grayscale:false},15000);
  const current=activeId(await bridge('list_pages',{},5000));
  if(current!==a.tabId)return null;
  return out;
 }finally{try{if(prior!==a.tabId&&activeId(await bridge('list_pages',{},5000))===a.tabId)await bridge('switch_to_page',{pageId:prior,waitForReady:false},5000);}catch{}}
}
