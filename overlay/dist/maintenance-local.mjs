import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const EXT=process.env.VIBE_EXT_DIR||path.join(process.cwd(),'extension'),EXT_ID=process.env.VIBE_EXT_ID||'',REV='selfhosted-maint',TICKET=path.join(EXT,'maintenance-ticket.json');
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),internal=new Set(['maintenance_extension_status','maintenance_extension_reload']);
export const isInternalMaintenance=n=>internal.has(n);
export const maintenanceSchema={name:'maintenance_vibe',description:'LOCAL OPERATOR ONLY. Read health, refresh extension schema, or reload the Vibe extension (requires confirm=true). No browser restart, arbitrary commands, or debug approval. Reload verifies reconnect and original tab IDs. Remote OAuth policy denies this tool.',inputSchema:{type:'object',properties:{action:{type:'string',enum:['status','refresh_tools','reload_extension'],default:'status'},confirm:{type:'boolean',default:false}},additionalProperties:false}};
const text=r=>(r?.content??[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');
const parse=r=>{if(r?.isError){const msg=text(r);const known=['Local maintenance ticket missing','Invalid or expired local maintenance ticket','Operation already consumed','Reload cooldown','Reload already pending','Browser operation in progress','Invalid operation ID'];throw Error('Extension call failed'+(known.find(x=>msg.includes(x))?': '+known.find(x=>msg.includes(x)):''));}return JSON.parse(text(r));};
export function tabState(r){if(r?.isError)throw Error('Tab inventory unavailable');const t=text(r),m=/^Found (\d+) page\(s\):/m.exec(t);const rows=[...t.matchAll(/^Page (\d+)( \[ACTIVE\])?:[^\r\n]*$/gm)].map(x=>({id:Number(x[1]),active:!!x[2],line:x[0]}));if(!m||Number(m[1])!==rows.length||!rows.length||new Set(rows.map(x=>x.id)).size!==rows.length)throw Error('Cannot prove tab inventory');return rows;}
export function checkPreserved(before,after){const a=new Set(after.map(x=>x.id));return {before:before.length,after:after.length,missing:before.filter(x=>!a.has(x.id)).length,activePreserved:before.filter(x=>x.active).every(x=>after.some(y=>y.id===x.id&&y.active))};}
let busy=false,last=null,busySince=0;
export const maintenanceStatus=()=>({busy,last,busySince});
export function validateMaintenance(a){if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!['action','confirm'].includes(k)))throw Error('Invalid maintenance arguments');const action=a.action??'status';if(!['status','refresh_tools','reload_extension'].includes(action)||a.confirm!==undefined&&typeof a.confirm!=='boolean')throw Error('Invalid maintenance action');if(action==='reload_extension'&&a.confirm!==true)throw Error('Explicit confirm=true required');return action;}
export async function runMaintenance(a,bridge,scheduler,opts={}){
 const action=validateMaintenance(a);
 const tools=()=>bridge.getTools();
 const has=n=>tools().some(t=>t.name===n);
 const native=async()=>has('maintenance_extension_status')?parse(await bridge.callTool('maintenance_extension_status',{},3000)):null;
 if(action==='status')return {connected:bridge.isConnected(),extensionTools:tools().length,native:await native().catch(()=>null),maintenance:maintenanceStatus(),scheduler:scheduler.status()};
 if(busy)throw Error('Maintenance already running');
 busy=true;const started=Date.now();busySince=started;let gate=false,op,ticketOwned=false,createdId=null,before,after;
 try{
  // This call runs outside the tab scheduler. Freeze admissions, wait only for actual in-flight operations.
  scheduler.pause();gate=true;
  const end=Date.now()+15000;while(scheduler.status().active>0&&Date.now()<end)await sleep(100);
  if(scheduler.status().active>0)throw Error('Active browser operations did not drain; nothing reloaded');
  await bridge.refreshTools(3500);
  if(action==='refresh_tools'){await bridge.notify();return {action,ok:true,extensionTools:tools().length,native:await native().catch(()=>null),elapsedMs:Date.now()-started};}
  before=tabState(await bridge.callTool('list_pages',{},5000));const old=await native().catch(()=>null);
  op=randomUUID();const now=Date.now();
  await fs.writeFile(TICKET,JSON.stringify({id:op,extensionId:EXT_ID,action:'reload',issuedAt:now,expiresAt:now+55000}),{flag:'wx'});ticketOwned=true;
  const url='chrome-extension://'+EXT_ID+'/maintenance.html?operation='+op;
  let route;
  if(old?.revision===REV&&has('maintenance_extension_reload')){
   route='native';const ack=parse(await bridge.callTool('maintenance_extension_reload',{operationId:op},5000));if(ack.accepted!==true||ack.id!==op)throw Error('Extension did not accept reload');
  }else{
   route='bootstrap';const r=await bridge.callTool('new_page',{url,focus:false,waitForReady:false},8000);
   if(r?.isError)throw Error('Extension bootstrap page unavailable; use normal Edge extension reload once');
   const m=/Successfully created new background(?: blank)? page \(ID:\s*(\d+)\)/i.exec(text(r));if(m&&!before.some(x=>x.id===Number(m[1])))createdId=Number(m[1]);
  }
  let state=null;
  const deadline=Date.now()+40000;
  await sleep(2500);
  while(Date.now()<deadline){
   try{state=await bridge.recover(op,EXT_ID,old?.boot,REV);if(state?.extensionId===EXT_ID&&state?.revision===REV&&state.lastReload?.id===op&&(!old||state.boot!==old.boot))break;}catch{}
   await sleep(500);
  }
  if(!state||state.lastReload?.id!==op||state.revision!==REV||old&&state.boot===old.boot)throw Error('Reload completion not verified; inspect extension status, do not retry automatically');
  await bridge.notify();
  after=tabState(await bridge.callTool('list_pages',{},5000));
  if(route==='bootstrap'){
   const candidate=after.find(x=>x.id===createdId&&x.line.includes(url))??after.find(x=>!before.some(b=>b.id===x.id)&&x.line.includes(url));
   // Only close proven newly created exact maintenance URL, never an arbitrary browser tab.
   if(candidate){await bridge.callTool('close_page',{pageId:candidate.id},5000);after=tabState(await bridge.callTool('list_pages',{},5000));}
  }
  const preserved=checkPreserved(before,after);
  const result={action,ok:preserved.missing===0&&preserved.activePreserved,route,revision:state.revision,extensionTools:tools().length,nativeMhtml:tools().some(t=>t.name==='research_capture'&&t.inputSchema?.properties?.mode?.enum?.includes('mhtml')),nativeWebp:tools().some(t=>['research_capture','take_screenshot'].includes(t.name)&&t.inputSchema?.properties?.format?.enum?.includes('webp')),tabs:preserved,elapsedMs:Date.now()-started};
  last={...result,at:new Date().toISOString()};return result;
 }catch(e){last={action,ok:false,error:String(e.message).slice(0,200),at:new Date().toISOString()};throw e;}
 finally{if(ticketOwned)await fs.rm(TICKET,{force:true}).catch(()=>{});if(gate)scheduler.resume();busy=false;busySince=0;}
}
