import http from 'node:http';
import https from 'node:https';
// Each agent is isolated by exact origin and freshly validated pinned IP.
// No credentials, cookies, DNS cache or cross-origin connection sharing.
export class PinnedAgentPool{
 constructor({maxEntries=48,idleMs=60000,maxSockets=4}={}){this.maxEntries=maxEntries;this.idleMs=idleMs;this.maxSockets=maxSockets;this.entries=new Map();this.reused=0;this.fresh=0;this.fallback=0;this.evicted=0;this.timer=null;}
 prune(now=Date.now()){for(const [k,e] of this.entries)if(!e.active&&now-e.last>=this.idleMs){e.agent.destroy();this.entries.delete(k);this.evicted++;}}
 schedule(){clearTimeout(this.timer);this.timer=null;const idle=[...this.entries.values()].filter(e=>!e.active);if(idle.length){this.timer=setTimeout(()=>{this.prune();this.schedule()},Math.max(1,Math.min(...idle.map(e=>e.last+this.idleMs-Date.now()))));this.timer.unref?.()}}
 lease(u,address){
  const url=new URL(u),key=JSON.stringify([url.origin,address]);this.prune();let e=this.entries.get(key);
  if(!e){
   if(this.entries.size>=this.maxEntries){const oldest=[...this.entries].filter(([,v])=>!v.active).sort((a,b)=>a[1].last-b[1].last)[0];if(oldest){oldest[1].agent.destroy();this.entries.delete(oldest[0]);this.evicted++;}else{this.fallback++;return {agent:false,release(){}};}}
   const Agent=url.protocol==='https:'?https.Agent:http.Agent;
   e={agent:new Agent({keepAlive:true,maxSockets:this.maxSockets,maxFreeSockets:1,timeout:this.idleMs,scheduling:'lifo'}),active:0,last:Date.now()};this.entries.set(key,e);
  }
  e.active++;this.schedule();let released=false;
  return {agent:e.agent,release:()=>{if(released)return;released=true;e.active--;e.last=Date.now();this.schedule();}};
 }
 observe(reused){if(reused)this.reused++;else this.fresh++;}
 status(){this.prune();return {active:[...this.entries.values()].reduce((n,e)=>n+e.active,0),freeSockets:[...this.entries.values()].reduce((n,e)=>n+Object.values(e.agent.freeSockets).reduce((a,b)=>a+b.length,0),0),entries:this.entries.size,maxEntries:this.maxEntries,idleMs:this.idleMs,reused:this.reused,fresh:this.fresh,fallback:this.fallback,evicted:this.evicted};}
 close(){clearTimeout(this.timer);this.timer=null;for(const e of this.entries.values())e.agent.destroy();this.entries.clear();}
}
export const pinnedAgents=new PinnedAgentPool();
