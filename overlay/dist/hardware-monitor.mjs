import http from 'node:http';
const definitions={
 get_hardware_info:['Read Windows hardware inventory; no serial numbers or credentials.','hardware'],
 get_hardware_metrics:['Read cached Windows CPU, RAM, GPU, disk, network and hardware sensors.','metrics'],
 get_browser_metrics:['Read Edge Beta process resource totals, GPU engine utilization and sanitized gateway state.','browser'],
 get_gpu_status:['Read NVIDIA NVML, AMD and NVIDIA PDH adapter/engine metrics and hardware sensors.','gpu'],
 get_resource_headroom:['Read instantaneous CPU, RAM and NVIDIA VRAM headroom.','headroom'],
 get_performance_history:['Read up to 90 minutes of sampled resource history.','history'],
 diagnose_bottleneck:['Read heuristic resource pressure assessment; not proof of causal bottlenecks.','metrics'],
 get_media_metrics:['Read GPU video engine utilization; host-wide not per tab.','gpu'],
 get_cpu_sensors:['Read CPU temperature, package power, clocks and per-core PDH data.','cpu'],
 get_storage_metrics:['Read physical disk latency, IOPS, capacity and SMART sensors.','storage'],
 get_cloud_resources:['Read resource headroom on an optional remote VPS over fixed authenticated SSH probe. No VM creation.','cloud'],
 get_compute_route:['Select eligible local/remote target from live capacity and declared requirements. Advisory, no execution.','route']
};
const routeProps={cpu_threads:{type:'number',minimum:0,maximum:128,default:1},ram_mib:{type:'number',minimum:0,maximum:1048576,default:512},vram_mib:{type:'number',minimum:0,maximum:1048576,default:0},disk_mib:{type:'number',minimum:0,maximum:10485760,default:0},prefer:{type:'string',enum:['local','cloud'],default:'local'}};
export const hwSchemas=Object.entries(definitions).map(([name,[description]])=>({name,description,inputSchema:{type:'object',additionalProperties:false,properties:name==='get_performance_history'?{seconds:{type:'integer',minimum:3,maximum:5400,default:300}}:name==='get_compute_route'?routeProps:{}}}));
function fetchLocal(path){return new Promise((resolve,reject)=>{const q=http.get({host:'127.0.0.1',port:17656,path:'/api/'+path,timeout:/^(cloud|route)/.test(path)?9500:2500},r=>{let s='',size=0;r.on('data',b=>{size+=b.length;if(size>2e6){q.destroy(Error('response limit'));return}s+=b});r.on('end',()=>{try{if(r.statusCode!==200)throw Error('local status '+r.statusCode);resolve(JSON.parse(s))}catch(e){reject(e)}})});q.on('timeout',()=>q.destroy(Error('local timeout')));q.on('error',reject)})}
export async function runHardware(name,args,context){try{
 let path=definitions[name][1];
 if(name==='get_performance_history'){const n=args.seconds??300;if(!Number.isInteger(n)||n<3||n>5400)throw Error('seconds must be integer 3–5400');path+='?seconds='+n;}
 if(name==='get_compute_route'){const p=new URLSearchParams();for(const [k,s] of Object.entries(routeProps)){if(args[k]===undefined)continue;const x=args[k];if(s.type==='number'&&(typeof x!=='number'||!Number.isFinite(x)||x<s.minimum||x>s.maximum)||s.enum&&!s.enum.includes(x))throw Error('invalid '+k);p.set(k,String(x));}path+='?'+p.toString();}
 let v=await fetchLocal(path);if(v.error)throw Error('collector unavailable: '+v.error);
 if(v.timestamp&&Date.now()/1000-v.timestamp>(name==='get_cloud_resources'?45:15))throw Error('collector sample stale');
 if(name==='get_browser_metrics')v.gateway=context;
 if(name==='get_media_metrics')v={timestamp:v.timestamp,gpu:v.gpu.map(x=>({name:x.name,encoder_pct:x.encoder_pct,decoder_pct:x.decoder_pct})),adapters:(v.adapters||[]).map(a=>({name:a.name,host_video_engines:Object.fromEntries(Object.entries(a.engines_pct).filter(([k])=>/video/i.test(k))),edge_video_engines:Object.fromEntries(Object.entries(a.edge_engines_pct).filter(([k])=>/video/i.test(k)))})),scope:'host and Edge process aggregate; not tab-specific'};
 if(name==='diagnose_bottleneck'){const flags=[];if(v.cpu.pct>=85)flags.push('high CPU usage');if(v.ram.used_pct>=90)flags.push('high RAM usage');
 for(const s of v.cpu.hardware_sensors||[])if(s.temp_c>=90)flags.push('high CPU temperature: '+s.name);
 for(const g of v.gpu){if(g.gpu_pct>=90)flags.push('high GPU usage: '+g.name);if(g.vram_used_mib/g.vram_total_mib>=.9)flags.push('high VRAM usage: '+g.name);}
 for(const g of v.pdh?.gpu_adapters||[])if(g.vendor_id!==4318&&g.max_engine_pct>=90)flags.push('high GPU engine usage: '+g.name);
 for(const d of v.disk.physical_disks||[])if(d.instance!=='_Total'&&((d.read_iops>=10&&d.read_latency_ms>=30)||(d.write_iops>=10&&d.write_latency_ms>=30)))flags.push('disk latency pressure: '+d.instance);
 v={timestamp:v.timestamp,flags,assessment:flags.length?'resource pressure detected; inspect workload and history':'no threshold exceeded in instantaneous sample',thresholds:{cpu:85,ram:90,gpu:90,vram:90,cpu_temp_c:90,disk_latency_ms:30,disk_min_iops:10},limitations:'heuristic, not causal; not per-tab OS attribution',metrics:v};}
 return {content:[{type:'text',text:JSON.stringify(v)}]};
}catch(e){return {isError:true,content:[{type:'text',text:'Hardware monitor: '+e.message}]}}}

export const tabMetricsSchema={name:'get_tab_metrics',description:'Read explicit tab performance timing, JS heap and media frame metrics. No URLs or titles.',inputSchema:{type:'object',additionalProperties:false,required:['tabId'],properties:{tabId:{type:'integer',minimum:1}}}};
const tabProbe=()=>{const p=performance,n=p.getEntriesByType('navigation')[0],m=p.memory;return {timestamp:Date.now()/1000,visibility:document.visibilityState,ready_state:document.readyState,heap_bytes:m?{used:m.usedJSHeapSize,total:m.totalJSHeapSize,limit:m.jsHeapSizeLimit}:null,navigation_ms:n?{duration:n.duration,dom_interactive:n.domInteractive,load_end:n.loadEventEnd,response_start:n.responseStart}:null,resource_count:p.getEntriesByType('resource').length,media:Array.from(document.querySelectorAll('video,audio')).slice(0,32).map(e=>{const q=e.getVideoPlaybackQuality?.();return {type:e.tagName.toLowerCase(),paused:e.paused,ready_state:e.readyState,width:e.videoWidth??null,height:e.videoHeight??null,total_frames:q?.totalVideoFrames??null,dropped_frames:q?.droppedVideoFrames??null}})}};
export async function readTabMetrics(args,call){try{if(!Number.isSafeInteger(args.tabId)||args.tabId<1)throw Error('Explicit tabId required');const r=await call({tabId:args.tabId,function:tabProbe.toString()});if(r?.isError)throw Error(r?.content?.find(x=>x.type==='text')?.text?.slice(0,120)||'evaluate_script failed');const raw=r?.content?.find(x=>x.type==='text')?.text;if(!raw)throw Error('No tab result');const head=raw.split(/\r?\n---/)[0].trim();const o=JSON.parse(head);if(o?.success===false)throw Error(String(o.error||'Tab probe failed').slice(0,120));const z=(o&&typeof o==='object'&&'result' in o)?o.result:o;if(!z||typeof z!=='object')throw Error('Tab probe unavailable');return {content:[{type:'text',text:JSON.stringify({tabId:args.tabId,...z,limitations:'Main document only; heap may be shared; no OS per-tab CPU or GPU attribution'})}]};}catch(e){return {isError:true,content:[{type:'text',text:'Tab metrics unavailable: '+String(e?.message||'unknown').slice(0,120)}]}}}
