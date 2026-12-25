import test from 'node:test';
import assert from 'node:assert/strict';
import {names,allowedTool,rejectCall,safePredicate,filterToolResponse,nativeAudioRequest,nativeAudioResponse} from '../src/tool-policy.js';
test('71 allowed tools including 8 frame tools, old blocked names and unadvertised aliases rejected',()=>{
 assert.equal(names.length,76);
 assert.equal(names.filter(n=>n.startsWith('frame_')).length,8);
 for(const n of ['evaluate_script','set_remote','upload_file','secrets_manager','eval','EVALUATE-SCRIPT','inject_js','unknown'])assert.equal(allowedTool(n),false);
 for(const n of names)assert.equal(rejectCall({method:'tools/call',params:{name:n,arguments:n==='wait_for_condition'?{expression:'document.title.includes("test")'}:n==='virtual_input'?{tabId:1,steps:[{action:'key',key:'Enter'}]}:n==='virtual_audio'?{tabId:1,action:'status'}:n==='ntt_check_batch'?{requests:[{}]}:n==='research_media_inspect'?{url:'https://example.com/x.mp4'}:n==='research_multi_search'?{queries:['test']}:n==='dexter_visual'?{action:'status'}:n==='research_action_sequence'?{tabId:1,operationId:'12345678-1234-4234-8234-123456789abc',execute:true,steps:[{action:'assert_text',text:'Ready'}]}:n==='research_efficient_read'?{entries:[{url:'https://example.com/'}]}:n==='research_archive_lookup'?{url:'https://example.com/'}:n==='research_archive_read'?{url:'https://example.com/'}:n==='research_archive_diff'?{url:'https://example.com/',before:'2024-01-01'}:n==='research_archive_local'?{action:'list'}:{}}}),false)
});
test('literal-only conditions',()=>{
 for(const e of ['document.title.includes("案件")','location.href === "https://example.com"','document.body.innerText.includes("Copilot")'])assert.equal(safePredicate(e),true);
 for(const e of ['fetch("x")','document.body.innerText.includes("x") || fetch("x")','document.title.includes("x");alert(1)','document.title == "x")'])assert.equal(safePredicate(e),false)
});
test('JSON and SSE lists preserve metadata and filter unknown tools; bad upstream SSE fails closed',()=>{
 const data={jsonrpc:'2.0',id:1,result:{tools:[{name:'take_snapshot',inputSchema:{type:'object'}},{name:'frame_json_search',description:'new',annotations:{readOnlyHint:true}},{name:'evaluate_script'},{name:'unknown'}]}};
 const j=JSON.parse(filterToolResponse(JSON.stringify(data),'application/json'));assert.deepEqual(j.result.tools.map(t=>t.name),['frame_json_search','take_snapshot']);assert.equal(j.result.tools[0].annotations.readOnlyHint,true);
 const s=filterToolResponse('event: message\r\ndata: '+JSON.stringify(data)+'\r\n\r\n','text/event-stream');assert.match(s,/frame_json_search/);assert.doesNotMatch(s,/evaluate_script/);assert.throws(()=>filterToolResponse('data: {broken\n\n','text/event-stream'));
});


test('isolated tools reject CDP mode, conflicting IDs, missing tab and experimental playback',()=>{for(const [name,args] of [['virtual_input',{tabId:1,engine:'cdp',frameId:2,steps:[{}]}],['virtual_input',{tabId:1,pageId:2,steps:[{}]}],['virtual_audio',{tabId:1,action:'play'}],['virtual_audio',{tabId:1,action:'stream_read'}],['virtual_audio',{action:'extract'}]])assert.equal(rejectCall({method:'tools/call',params:{name,arguments:args}}),true)});
test('native audio transforms only explicit bounded WAV request and preserves metadata',()=>{
 const req={jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'virtual_audio',arguments:{tabId:1,action:'extract',delivery:'audio'}}};
 assert.equal(JSON.parse(nativeAudioRequest(req).body).params.arguments.delivery,'base64');
 assert.equal(nativeAudioRequest({...req,params:{...req.params,arguments:{tabId:1,action:'extract'}}}),null);
 const b=Buffer.alloc(44);b.write('RIFF',0);b.write('WAVE',8);
 const result={jsonrpc:'2.0',id:7,result:{content:[{type:'text',text:JSON.stringify({source:'direct-offline',mimeType:'audio/wav',encoding:'base64',bytes:b.length,data:b.toString('base64')})}]}};
 const out=JSON.parse(nativeAudioResponse(JSON.stringify(result),'application/json',7));
 assert.equal(out.result.content[1].type,'audio');assert.equal(out.result.content[1].data,b.toString('base64'));
 assert.equal(JSON.parse(out.result.content[0].text).data,undefined);
 const s=nativeAudioResponse('event: message\r\ndata: '+JSON.stringify(result)+'\r\n\r\n','text/event-stream',7);assert.match(s,/"type":"audio"/);
 assert.throws(()=>nativeAudioResponse(JSON.stringify(result).replace('audio/wav','text/html'),'application/json',7));
});
test('codec parameters are bounded and native Opus response retains its MIME type',()=>{
 const args={tabId:1,action:'extract',codec:'opus',profile:'music',bitrate:96,channels:2,sampleRate:48000,delivery:'audio'};
 const call=a=>({method:'tools/call',params:{name:'virtual_audio',arguments:a}});
 assert.equal(rejectCall(call(args)),false);
 for(const bad of [{codec:'exe'},{bitrate:1000},{sampleRate:96000},{channels:6},{bitrateMode:'wrong'}])assert.equal(rejectCall(call({...args,...bad})),true);
 const b=Buffer.from('OggS000000000000000000000000000OpusHead');
 const reply={jsonrpc:'2.0',id:9,result:{content:[{type:'text',text:JSON.stringify({source:'direct-offline',codec:'opus',mimeType:'audio/ogg',encoding:'base64',bytes:b.length,data:b.toString('base64')})}]}};
 const o=JSON.parse(nativeAudioResponse(JSON.stringify(reply),'application/json',9));assert.equal(o.result.content[1].mimeType,'audio/ogg');assert.equal(o.result.content[1].data,b.toString('base64'));
 assert.throws(()=>nativeAudioResponse(JSON.stringify(reply).replace('audio/ogg','audio/wav'),'application/json',9));
});
test('bounded streaming and explicit CDP are available, but unmute and native CDP right click are blocked',()=>{
 const f=(name,args)=>rejectCall({method:'tools/call',params:{name,arguments:args}});
 assert.equal(f('virtual_audio',{tabId:1,action:'stream_start',bitrate:48}),false);
 assert.equal(f('virtual_audio',{tabId:1,action:'record',delivery:'audio'}),false);
 assert.equal(f('virtual_audio',{tabId:1,action:'stream_read',streamId:'12345678-1234-1234-1234-123456789abc'}),false);
 assert.equal(f('virtual_audio',{tabId:1,action:'stream_start',codec:'mp3'}),true);
 assert.equal(f('virtual_input',{tabId:1,engine:'cdp',steps:[{action:'click',button:'left'}]}),false);
 assert.equal(f('virtual_input',{tabId:1,engine:'cdp',steps:[{action:'click',button:'right'}]}),true);
 assert.equal(f('virtual_audio',{tabId:1,action:'extract',targetBytes:12000}),false);
 assert.equal(f('virtual_audio',{tabId:1,action:'record',targetBytes:12000}),true);
});
test('efficient read public-only, bounded arguments and no browser fallback parameters',()=>{
 const call=arguments_=>rejectCall({method:'tools/call',params:{name:'research_efficient_read',arguments:arguments_}});
 assert.equal(call({entries:[{url:'https://example.com/',anchor:'Example Domain'}],totalChars:12000}),false);
 for(const a of [{entries:[{url:'http://127.0.0.1/'}]},{entries:[{url:'https://example.com/?token=x'}]},{entries:[{url:'https://example.com/',extra:true}]},{entries:[{url:'https://example.com/'}],mode:'rendered'},{entries:[{url:'https://example.com/'}],maxChars:50000},{entries:Array(13).fill({url:'https://example.com/'})}])assert.equal(call(a),true);
});

test('r11 strict remote media search and visual policy',()=>{
 const c=(name,arguments_)=>rejectCall({method:'tools/call',params:{name,arguments:arguments_}});
 assert.equal(c('research_media_inspect',{url:'https://example.com/movie.mp4',mode:'transcript',startSeconds:60,durationSeconds:3}),false);
 for(const a of [{url:'https://example.com/movie.mp4?token=x'},{url:'http://example.com/x.mp4'},{url:'https://127.0.0.1/x.mp4'},{url:'https://example.com/x.mp4',mode:'transcript',startSeconds:1,durationSeconds:31},{url:'https://example.com/x.mp4',subtitleUrl:'https://example.com/x.vtt'}])assert.equal(c('research_media_inspect',a),true);
 assert.equal(c('research_multi_search',{queries:['日本語','test'],engines:['google','bing'],maxPerEngine:3}),false);
 for(const a of [{queries:['x'],engines:['x']},{queries:['a','b','c']},{queries:['a'],maxChars:24001}])assert.equal(c('research_multi_search',a),true);
 const a={action:'click',backend:'auto',tabId:1,target:'Continue',execute:true,expectedText:'Done'};
 assert.equal(c('dexter_visual',a),false);
 for(const x of [{...a,localGuard:true},{...a,action:'drag'},{...a,backend:'cuda'},{...a,expectedText:''},{...a,bounds:[0,0,9000,1]},{action:'unload'}])assert.equal(c('dexter_visual',x),true)
})
test('r14 question and multiple anchors validated and MP3 approximate explicit only',()=>{
 const c=(name,arguments_)=>rejectCall({method:'tools/call',params:{name,arguments:arguments_}});
 const q={url:'https://example.com/',anchors:['a','b'],question:'質問'};
 assert.equal(c('research_efficient_read',{entries:[q]}),false);
 for(const a of [{anchors:[]},{anchors:Array(7).fill('x')},{question:'x'.repeat(501)},{anchors:[2]},{question:' '},{url:'https://example.com/?token=x'}])assert.equal(c('research_efficient_read',{entries:[{...q,...a}]}),true);
 const m={url:'https://example.com/a.mp3',mode:'transcript',startSeconds:45,durationSeconds:3,allowApproximateSeek:true};
 assert.equal(c('research_media_inspect',m),false);
 for(const a of [{url:'https://example.com/a.mp4'},{allowApproximateSeek:'true'},{mode:'metadata'},{startSeconds:undefined}])assert.equal(c('research_media_inspect',{...m,...a}),true)
});
test('r17 native batch and explicit subtitle track selection policy',()=>{
 const c=a=>rejectCall({method:'tools/call',params:{name:'research_media_inspect',arguments:a}});
 const a={url:'https://example.com/a.mp3',mode:'transcript',language:'ja',intervals:[{startSeconds:30,durationSeconds:3},{startSeconds:36,durationSeconds:3}],subtitleCandidates:[{url:'https://example.com/ja.vtt',language:'ja',default:true}]};
 assert.equal(c(a),false);
 for(const v of [{startSeconds:0},{mode:'sample'},{intervals:[{startSeconds:0,durationSeconds:31},{startSeconds:30,durationSeconds:30}]},{intervals:[{startSeconds:0,durationSeconds:30},{startSeconds:30,durationSeconds:30},{startSeconds:60,durationSeconds:1}]},{subtitleCandidates:[{url:'https://example.com/a.vtt?secret=1',language:'ja'}]},{subtitleCandidates:[{url:'https://127.0.0.1/a.vtt',language:'ja'}]},{subtitleCandidates:[{url:'https://example.com/a.vtt',language:'ja',default:'yes'}]},{subtitleUrl:'https://example.com/a.vtt'}])assert.equal(c({...a,...v}),true)
});
test('r27 research_multi_search fallbackReason accepted and invalid rejected',()=>{
 const c=a=>rejectCall({method:'tools/call',params:{name:'research_multi_search',arguments:a}});
 assert.equal(c({queries:['test'],fallbackReason:'external_unavailable'}),false);
 assert.equal(c({queries:['test'],fallbackReason:'serp_verification'}),false);
 assert.equal(c({queries:['test'],fallbackReason:'bad_reason'}),true);
});
test('r28 dexter_visual advertised schema strips scrollToTarget to match validDexter',()=>{
 const data={jsonrpc:'2.0',id:1,result:{tools:[{name:'dexter_visual',inputSchema:{type:'object',properties:{action:{type:'string'},backend:{type:'string'},localGuard:{type:'boolean'},destination:{type:'string'},scrollToTarget:{type:'boolean'},tabId:{type:'integer'}}}}]}};
 const out=JSON.parse(filterToolResponse(JSON.stringify(data),'application/json'));
 const props=out.result.tools[0].inputSchema.properties;
 assert.equal(props.localGuard,undefined);
 assert.equal(props.destination,undefined);
 assert.equal(props.scrollToTarget,undefined);
});
test('r29 archive & budget tools policy: public-only SSRF guards, read-only local archive projection, archiveFallback',()=>{
 const c=(name,arguments_)=>rejectCall({method:'tools/call',params:{name,arguments:arguments_}});
 assert.equal(c('research_budget_status',{fresh:true}),false);
 assert.equal(c('research_budget_status',{extra:1}),true);
 assert.equal(c('research_archive_lookup',{url:'https://example.com/',target:'2024-06-01',providers:'auto',maxResults:10}),false);
 for(const bad of [{url:'http://127.0.0.1/'},{url:'file:///etc/passwd'},{url:'https://example.com/?token=abc'},{url:'https://example.com/',maxResults:50}])assert.equal(c('research_archive_lookup',bad),true);
 assert.equal(c('research_archive_read',{url:'https://example.com/',matchMode:'section',maxChars:8000,offset:100}),false);
 assert.equal(c('research_archive_read',{archiveUrl:'https://web.archive.org/web/20240101000000id_/https://example.com/'}),false);
 assert.equal(c('research_archive_read',{renderMode:'auto'}),true);
 assert.equal(c('research_archive_diff',{url:'https://example.com/',before:'2023-01-01',after:'live'}),false);
 assert.equal(c('research_archive_diff',{url:'http://127.0.0.1/',before:'2023-01-01'}),true);
 assert.equal(c('research_efficient_read',{entries:[{url:'https://example.com/'}],archiveFallback:true}),false);
 for(const okAct of [{action:'list'},{action:'search',query:'test'},{action:'read',archiveId:'abc'},{action:'diff',archiveId:'abc',url:'https://example.com/'}])assert.equal(c('research_archive_local',okAct),false);
 for(const badAct of [{action:'save_public',urls:['https://example.com/']},{action:'save_wayback',url:'https://example.com/'},{action:'index_sync'},{action:'diff',archiveId:'abc',url:'http://127.0.0.1/'}])assert.equal(c('research_archive_local',badAct),true);
 const schemaResp={jsonrpc:'2.0',id:1,result:{tools:[{name:'research_archive_local',inputSchema:{type:'object',properties:{action:{type:'string',enum:['list','index_sync','search','read','diff','save_public','save_wayback']},urls:{type:'array'},compression:{type:'string'},level:{type:'integer'},query:{type:'string'}}}}]}};
 const projected=JSON.parse(filterToolResponse(JSON.stringify(schemaResp),'application/json'));
 const lp=projected.result.tools[0].inputSchema.properties;
 assert.deepEqual(lp.action.enum,['list','search','read','diff']);
 assert.equal(lp.urls,undefined);assert.equal(lp.compression,undefined);assert.equal(lp.level,undefined);
});
