import os from 'node:os';
import {runHardware} from './hardware-monitor.mjs';
import {publicGate,browserFetchGate} from './transfer-efficiency.mjs';
export function chooseLimits(m,latency=0){
 if(!m?.ram||!m?.cpu)return {public:2,browser:1,reason:'telemetry_unavailable'};
 const cpu=m.cpu.pct,ram=m.ram.available_mib,used=m.ram.used_pct,net=m.network??{},gpu=m.gpu??[],adapters=m.browser?.gpu_adapters??[];
 const ramBad=ram<1800||used>=92,cpuBad=cpu>=90;
 const vramBad=gpu.some(g=>g.gpu_pct>=90||g.vram_total_mib-g.vram_used_mib<1200);
 const igpuBad=adapters.some(a=>a&&!a.software&&((a.edge_max_engine_pct??0)>=50||(a.max_engine_pct??0)>=65||(a.dedicated_mib>0&&a.dedicated_mib<=2048&&(a.dedicated_mib-(a.dedicated_used_mib??0))<96)));
 const netBusy=net.receive_mib_s>=25||net.send_mib_s>=.8;
 if(ramBad||cpuBad)return {public:1,browser:1,reason:'cpu_or_ram_pressure'};
 if(igpuBad)return {public:2,browser:1,reason:'igpu_pressure'};
 if(cpu>=75||ram<4000||used>=85||netBusy||latency>=3500)return {public:2,browser:1,reason:netBusy?'network_activity':'moderate_pressure'};
 return {public:4,browser:vramBad?1:Math.min(4,ram>=6000?3:2),reason:vramBad?'gpu_pressure':'headroom'};
}
let sampled=0,pending,last={public:2,browser:1,reason:'startup'},refreshes=0;
export function createReadLatency(clock=Date.now,ttlMs=120000){
 let value=0,at=null,samples=0;
 const current=()=>at!==null&&clock()-at<=ttlMs?value:0;
 return {observe(ms,ok=true){if(ok!==true||!Number.isFinite(ms)||ms<0)return;const old=current();value=old?old*.8+ms*.2:ms;at=clock();samples++;},current,status(){return {readEwmaMs:Math.round(current()),readSampleAgeMs:at===null?null:Math.max(0,clock()-at),readSamples:samples}}};
}
const reads=createReadLatency();
export function observeRead(ms,ok=true){reads.observe(ms,ok)}
export async function refreshAdaptive(){
 const free=os.freemem()/1048576;if(free<1800){publicGate.setLimit(1);browserFetchGate.setLimit(1);last={public:1,browser:1,reason:'immediate_ram_pressure'};sampled=0;return last}
 if(Date.now()-sampled<5000)return last;
 if(pending)return sampled?last:pending;
 pending=(async()=>{try{
  const r=await runHardware('get_hardware_metrics',{},{});const m=r.isError?null:JSON.parse(r.content[0].text);
  last=chooseLimits(m,reads.current());
 }catch{last={public:2,browser:1,reason:'telemetry_unavailable'}}
 if(os.freemem()<1800*1048576)last={public:1,browser:1,reason:'immediate_ram_pressure'};publicGate.setLimit(last.public);browserFetchGate.setLimit(last.browser);sampled=Date.now();refreshes++;return last;
 })().finally(()=>{pending=null});
 return sampled?last:pending;
}
export function adaptiveStatus(){return {...last,refreshes,sampleAgeMs:sampled?Date.now()-sampled:null,...reads.status(),logicalCpu:os.availableParallelism()};}
