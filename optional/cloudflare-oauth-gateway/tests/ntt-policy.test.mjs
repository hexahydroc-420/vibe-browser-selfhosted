import test from 'node:test';
import assert from 'node:assert/strict';
import {allowedTool,rejectCall,filterToolResponse} from '../src/tool-policy.js';
const scope=['mcp:access','ntt:research'];
const call=(name,args={})=>({method:'tools/call',params:{name,arguments:args}});
test('NTT old grants allow public lookup only, no history or jobs',()=>{
 for(const n of ['ntt_check','ntt_check_urls','ntt_check_tabs','ntt_resolve_postal','ntt_resolve_address','ntt_property_fetch'])assert.equal(rejectCall(call(n)),false);
 for(const n of ['ntt_job','ntt_job_status','ntt_job_list','ntt_recent','ntt_performance','ntt_worker_status']){assert.equal(rejectCall(call(n)),true);assert.equal(rejectCall(call(n),scope),false);}
 assert.equal(rejectCall(call('ntt_check_batch',{requests:[{}]})),false);
 assert.equal(rejectCall(call('ntt_check_batch',{requests:Array(9).fill({})})),true);
 assert.equal(rejectCall(call('ntt_check_batch',{requests:Array(9).fill({})}),scope),false);
 assert.equal(rejectCall(call('ntt_check_batch',{requests:[{}],job_id:'uuid'})),true);
 assert.equal(rejectCall(call('ntt_check',{execution_target:'instabox'})),true);
 assert.equal(rejectCall(call('ntt_check',{execution_target:'instabox'}),scope),false);
 assert.equal(rejectCall(call('ntt_check_batch',{requests:Array(101).fill({})}),scope),true);
 assert.equal(allowedTool('evaluate_script',scope),false);
});
test('NTT catalog projection matches scopes and limits',()=>{
 const input={jsonrpc:'2.0',id:1,result:{tools:[{name:'ntt_check_batch',inputSchema:{properties:{requests:{maxItems:100},job_id:{type:'string'},execution_target:{enum:['auto','windows','instabox']}}}},{name:'ntt_job_list'},{name:'ntt_worker_status'},{name:'take_snapshot'}]}};
 const out=JSON.parse(filterToolResponse(JSON.stringify(input),'application/json')).result.tools;
 assert.deepEqual(out.map(t=>t.name),['ntt_check_batch','take_snapshot']);
 assert.equal(out[0].inputSchema.properties.requests.maxItems,8);
 assert.equal(out[0].inputSchema.properties.job_id,undefined);
 assert.deepEqual(out[0].inputSchema.properties.execution_target.enum,['auto']);
 const full=JSON.parse(filterToolResponse(JSON.stringify(input),'application/json',scope)).result.tools;
 assert.equal(full.length,4);
 assert.equal(full[0].inputSchema.properties.requests.maxItems,100);
 assert.equal(full[0].inputSchema.properties.job_id.type,'string');
});