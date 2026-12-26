import {ENGINES,buildUrl,normalizeUrl,classify,extractSnapshot,mergeResults,inventory} from './search-core.mjs';
import {publicResearch,publicUrl} from './research-public.bundle.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
const LOCAL_SEARCH_MODE=(()=>{const m=String(process.env.VIBE_LOCAL_SEARCH_MODE??'enabled').trim().toLowerCase();return ['enabled','fallback','disabled'].includes(m)?m:'enabled'})();
const FALLBACK_REASONS=['external_unavailable','external_insufficient','serp_verification','regional_exact'];
const baseDesc='Search up to four public search engines with one or two explicit public queries using owned background tabs; merge deduplicated result URLs with provenance. Brave displayed URLs are separately verified by anonymous HTTP; no account-specific result search or challenge bypass. No existing tabs are read or changed.';
export const multiSearchSchema={name:'research_multi_search',description:LOCAL_SEARCH_MODE==='fallback'?'[DEPRECATED / FALLBACK ONLY] Prefer integrated external search MCPs (e.g. keenable_search_web_pages, tinyfish_search) first. Pass fallbackReason when external search is unavailable/insufficient or multi-engine SERP verification is required. '+baseDesc:LOCAL_SEARCH_MODE==='disabled'?'[DISABLED BY VIBE_LOCAL_SEARCH_MODE=disabled] Use external search MCPs instead. '+baseDesc:baseDesc,inputSchema:{type:'object',additionalProperties:false,required:['queries'],properties:{queries:{type:'array',minItems:1,maxItems:2,items:{type:'string',minLength:1,maxLength:300}},engines:{type:'array',minItems:1,maxItems:4,uniqueItems:true,items:{type:'string',enum:['google','bing','brave','startpage','yahoo']}},maxPerEngine:{type:'integer',minimum:1,maximum:8,default:5},maxChars:{type:'integer',minimum:2000,maximum:24000,default:12000},fallbackReason:{type:'string',enum:FALLBACK_REASONS,description:'Required when VIBE_LOCAL_SEARCH_MODE=fallback: explain why external search MCP could not be used.'}}},annotations:{title:'Research Multi Search',readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true}};
const stats={calls:0,completed:0,failed:0,opened:0,closed:0,challengeClosed:0,braveVerified:0,braveRejected:0,guardRetries:0,braveConversationNormalized:0,cacheHits:0,coalesced:0,queuedTotal:0,queuePeak:0,queueTimeouts:0,queueRejected:0,identityReasons:{}};let busy=false;
const SEARCH_CACHE_TTL_MS=60000,SEARCH_CACHE_MAX=24,SEARCH_QUEUE_MAX=4,SEARCH_QUEUE_WAIT_MS=40000;
const searchCache=new Map(),inflightSearches=new Map(),waitQueue=[];
function searchCacheKey({queries,engines,max,cap}){return JSON.stringify([queries.map(q=>q.trim()),[...engines].sort(),max,cap]);}
function pruneSearchCache(now=Date.now()){for(const [k,v] of searchCache)if(v.until<=now)searchCache.delete(k);}
export const searchStatus=()=>({...stats,localSearchMode:LOCAL_SEARCH_MODE,identityReasons:{...stats.identityReasons},busy,queued:waitQueue.length,cacheEntries:searchCache.size,cacheTtlMs:SEARCH_CACHE_TTL_MS,maxQueue:SEARCH_QUEUE_MAX});
export function _resetSearchStateForTest(){searchCache.clear();inflightSearches.clear();while(waitQueue.length){const w=waitQueue.shift();clearTimeout(w.timer);w.reject(Error('RESET'));}busy=false;}
function acquireSearchSlot(timeoutMs=SEARCH_QUEUE_WAIT_MS){
 if(!busy){busy=true;return Promise.resolve(0);}
 if(waitQueue.length>=SEARCH_QUEUE_MAX){stats.queueRejected++;return Promise.reject(Error('MULTI_SEARCH_BUSY'));}
 stats.queuedTotal++;
 const queuedAt=Date.now();
 return new Promise((resolve,reject)=>{
  const entry={resolve:()=>resolve(Date.now()-queuedAt),reject,timer:null};
  entry.timer=setTimeout(()=>{
   const i=waitQueue.indexOf(entry);if(i>=0)waitQueue.splice(i,1);
   stats.queueTimeouts++;
   reject(Error('MULTI_SEARCH_BUSY'));
  },Math.max(100,timeoutMs));
  waitQueue.push(entry);
  if(waitQueue.length>stats.queuePeak)stats.queuePeak=waitQueue.length;
 });
}
function releaseSearchSlot(){
 if(waitQueue.length>0){
  const next=waitQueue.shift();
  clearTimeout(next.timer);
  next.resolve();
 }else{
  busy=false;
 }
}
const recordIdentityReason=r=>{stats.identityReasons[r]=(stats.identityReasons[r]??0)+1};
const clip=(s,n=300)=>String(s??'').replace(/\s+/g,' ').trim().slice(0,n);
const props=multiSearchSchema.inputSchema.properties;
export function validateSearch(a){
 if(LOCAL_SEARCH_MODE==='disabled')throw Error('LOCAL_SEARCH_DISABLED: Use external search MCP (keenable_search_web_pages / tinyfish_search) or set VIBE_LOCAL_SEARCH_MODE=fallback');
 if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!Object.hasOwn(props,k))||!Array.isArray(a.queries)||a.queries.length<1||a.queries.length>2||a.queries.some(q=>typeof q!=='string'||!q.trim()||q.length>300||/[\x00-\x1f]/.test(q)))throw Error('INVALID_SEARCH_OPTIONS');
 if(a.fallbackReason!==undefined&&!FALLBACK_REASONS.includes(a.fallbackReason))throw Error('INVALID_FALLBACK_REASON');
 if(LOCAL_SEARCH_MODE==='fallback'&&!a.fallbackReason)throw Error('LOCAL_SEARCH_FALLBACK_REQUIRED: research_multi_search is deprecated while external search MCPs (keenable_search_web_pages / tinyfish_search) are available. Use external search first, or retry with fallbackReason: '+FALLBACK_REASONS.join('|'));
 const engines=a.engines??['google','bing','brave'];
 if(!Array.isArray(engines)||engines.length<1||engines.length>4||new Set(engines).size!==engines.length||engines.some(x=>!props.engines.items.enum.includes(x)))throw Error('INVALID_SEARCH_ENGINES');
 for(const [k,lo,hi] of [['maxPerEngine',1,8],['maxChars',2000,24000]])if(a[k]!==undefined&&(!Number.isInteger(a[k])||a[k]<lo||a[k]>hi))throw Error('INVALID_SEARCH_BUDGET');
 return {queries:a.queries,engines,max:a.maxPerEngine??5,cap:a.maxChars??12000,fallbackReason:a.fallbackReason??null}
}
export function braveBreadcrumbs(snapshot,max=8,query=''){
 const lines=String(snapshot??'').split('\n');const result=[],seen=new Set();
 const scopes=[...String(query).matchAll(/(?:^|\s)site:([a-z0-9.-]+)(?:\/[^\s]*)?/gi)].map(m=>m[1].toLowerCase());
 for(let i=0;i<lines.length&&result.length<max;i++){
  if(/^-\s*contentinfo|^---|^# Current browser state/.test(lines[i]))break;
  if(!/^\[🌐 .+\]\(https:\/\/search\.brave\.com\/go\/v1#[^\s)]+\)\s+uid=/.test(lines[i]))continue;
  const l=lines[i+2]?.trim()??'',title=clip(lines[i+3]);if(!l.includes('https://')||!title||title.startsWith('[')||/…|\.\.\./.test(l))continue;
  const at=l.indexOf('https://'),parts=l.slice(at).split(/\s*›\s*/);
  if(!/^https:\/\/[a-z0-9.-]+\/?$/i.test(parts[0])||parts.length>20||parts.slice(1).some(x=>!x||!/^[a-z0-9._~%+-]+$/i.test(x)||x==='.'||x==='..'||/%(?:2f|5c|00|2e)/i.test(x)))continue;
  const url=normalizeUrl(parts[0].replace(/\/$/,'')+'/'+parts.slice(1).join('/'));
  if(!url||!publicUrl(url)||seen.has(url)||new URL(url).search||scopes.length&&!scopes.some(x=>new URL(url).hostname===x||new URL(url).hostname.endsWith('.'+x)))continue;
  seen.add(url);result.push({title,url,rank:result.length+1,method:'breadcrumb_candidate'});
 }
 return result
}
const nt=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu,'');
const canonHost=h=>String(h??'').toLowerCase().replace(/^www\./,'');
function bigramOverlap(x,y){
 if(x.length<8||y.length<8)return 0;
 const g=s=>{const set=new Set();for(let i=0;i<s.length-1;i++)set.add(s.slice(i,i+2));return set};
 const a=g(x),b=g(y),small=a.size<=b.size?a:b,large=a.size<=b.size?b:a;
 let hit=0;for(const k of small)if(large.has(k))hit++;
 return small.size?hit/small.size:0;
}
function titleMatch(a,b){const x=nt(a),y=nt(b);if(x.length<5||y.length<5)return false;if(x.includes(y)||y.includes(x)||x.slice(0,12)===y.slice(0,12))return true;const tokens=String(a).toLowerCase().match(/[a-z0-9]{3,}/g)??[];if(tokens.length>=2&&tokens.filter(t=>String(b).toLowerCase().includes(t)).length>=Math.ceil(tokens.length*.65))return true;return tokens.length<2&&bigramOverlap(x,y)>=0.72}
export async function verifyBrave(rows,{get=publicResearch,deadline=Date.now()+12000,concurrency=3}={}){
 const limit=Math.max(1,Math.min(3,concurrency)),results=new Array(rows.length);
 let next=0;
 async function worker(){
  while(next<rows.length){
   const idx=next++,x=rows[idx],left=deadline-Date.now();
   if(left<300)continue;
   let p;try{p=await get({url:x.url},{timeoutMs:Math.min(3500,left),media:false})}catch{}
   let ok=false,finalUrl=x.url;
   try{
    finalUrl=p?.final_url??x.url;
    ok=p?.ok===true&&publicUrl(finalUrl)&&canonHost(new URL(finalUrl).hostname)===canonHost(new URL(x.url).hostname)&&titleMatch(x.title,p.title);
   }catch{}
   results[idx]={x,p,ok,finalUrl,attempted:true};
  }
 }
 await Promise.all(Array.from({length:Math.min(limit,rows.length)},worker));
 const out=[],seen=new Set();
 for(const r of results){
  if(!r?.attempted)continue;
  if(r.ok&&!seen.has(r.finalUrl)){seen.add(r.finalUrl);out.push({...r.x,url:r.finalUrl,title:clip(r.p.title||r.x.title),method:'display_url_verified',rank:out.length+1});stats.braveVerified++}
  else stats.braveRejected++;
 }
 return out
}
function textOf(r){if(r?.isError)throw Error('BROWSER_TOOL_FAILED');return (r.content??[]).filter(x=>x.type==='text').map(x=>x.text).join('\n')}
function resultOf(r){const t=textOf(r);try{const j=JSON.parse(t.split('\n---')[0]);if(j.success===false)throw Error();return j.result??j}catch{throw Error('BROWSER_STATE_UNAVAILABLE')}}
function ownedId(t){const x=Number(/(?:ID:|Tab ID:|Page ID:)\s*(\d+)/i.exec(t)?.[1]);return Number.isSafeInteger(x)&&x>0?x:null}
const stateExpr='()=>({host:location.hostname,hidden:document.hidden,url:location.href,origin:performance.timeOrigin,ready:document.readyState})';
const BRAVE_CONV_RE=/^[0-9a-f]{24,64}$/i;
// Brave may append a single hex conversation token via history.replaceState after render.
// Strip only that proven token when comparing document identity; keep origin, path, q, hidden and timeOrigin strict.
export function canonicalDocUrl(raw,engine){
 try{
  const u=new URL(raw);
  if(engine==='brave'&&u.searchParams.getAll('conversation').length===1&&BRAVE_CONV_RE.test(u.searchParams.get('conversation'))){
   u.searchParams.delete('conversation');
  }
  return u.href;
 }catch{return String(raw??'')}
}
export function safeState(s,engine,query){try{const base=new URL(ENGINES[engine].base),u=new URL(s.url);return s?.hidden===true&&s.ready==='complete'&&s.host===base.hostname&&Number.isFinite(s.origin)&&s.origin>0&&!u.username&&!u.password&&u.origin===base.origin&&u.pathname===base.pathname&&u.searchParams.getAll(ENGINES[engine].param).length===1&&u.searchParams.get(ENGINES[engine].param)===query}catch{return false}}
// Bind snapshots and cleanup to the first guardable document, not just the
// hostname or two matching samples taken *after* a same-URL replacement.
function docMismatchReason(tab,state){
 try{
  const base=new URL(ENGINES[tab.engine].base),u=new URL(state.url);
  if(state.host!==base.hostname)return 'host_mismatch';
  if(!Number.isFinite(state.origin)||state.origin<=0)return 'invalid_time_origin';
  if(u.username||u.password)return 'credentials_in_url';
  if(u.origin!==base.origin)return 'origin_mismatch';
  if(u.pathname!==base.pathname)return 'path_mismatch';
  if(u.searchParams.getAll(ENGINES[tab.engine].param).length!==1)return 'param_count';
  if(u.searchParams.get(ENGINES[tab.engine].param)!==tab.query)return 'param_value';
  if(tab.first){
   if(state.origin!==tab.first.origin)return 'time_origin_changed';
   if(canonicalDocUrl(state.url,tab.engine)!==canonicalDocUrl(tab.first.url,tab.engine))return 'url_changed';
  }
  return null;
 }catch{return 'invalid_url'}
}
function identityReason(tab,state){
 if(!state||typeof state!=='object')return 'invalid_state';
 if(state.hidden!==true)return 'not_hidden';
 const mismatch=docMismatchReason(tab,state);
 if(state.ready!=='complete')return mismatch?`not_ready_${mismatch}`:'not_ready';
 return mismatch;
}
export function isKnownSearchChallenge(engine,state){
 try{
  if(!state||typeof state!=='object'||state.hidden!==true)return false;
  const u=new URL(state.url);
  if(u.protocol!=='https:')return false;
  const h=u.hostname.toLowerCase(),p=u.pathname.toLowerCase();
  if(engine==='google'&&(h==='www.google.com'||h==='google.com')&&p.startsWith('/sorry'))return true;
  if(engine==='bing'&&(h==='www.bing.com'||h==='bing.com')&&(p.startsWith('/ck/')||p.includes('captcha')||p.includes('challenge')))return true;
  if(engine==='brave'&&h==='search.brave.com'&&(p.includes('captcha')||p.includes('challenge')))return true;
  if(engine==='startpage'&&(h==='www.startpage.com'||h==='startpage.com')&&(p.includes('captcha')||p.includes('challenge')||p.includes('/sp/search')))return false;
  if(engine==='yahoo'&&h.endsWith('.yahoo.co.jp')&&(p.includes('captcha')||p.includes('sorry')))return true;
  return false;
 }catch{return false}
}
function matchesDocument(tab,state){
 if(!safeState(state,tab.engine,tab.query))return false;
 if(!tab.first)return true;
 if(state.origin!==tab.first.origin)return false;
 const cur=canonicalDocUrl(state.url,tab.engine),orig=canonicalDocUrl(tab.first.url,tab.engine);
 if(cur!==orig)return false;
 if(tab.engine==='brave'&&!tab.convNormalized&&cur!==state.url){tab.convNormalized=true;stats.braveConversationNormalized++}
 return true;
}
export function fitSearchBudget(out,cap){
 out.truncated=false;
 const oversized=()=>JSON.stringify(out).length>cap;
 if(!oversized())return out;
 out.truncated=true;
 while(oversized()){
  const g=[...out.queries].sort((x,y)=>y.results.length-x.results.length)[0];
  if(!g?.results.length)break;
  g.results.pop();
 }
 if(oversized())for(const q of out.queries)for(const engine of q.engines)delete engine.elapsedMs;
 // Two 300-character queries may need 1200 bytes of escaped JSON even
 // without a single result. Never drop cleanup or restriction outcomes.
 if(oversized())out.queries.forEach((q,i)=>{q.queryIndex=i;q.queryTruncated=true;q.query=[...q.query].slice(0,120).join('')});
 if(oversized())for(const q of out.queries)delete q.query;
 if(oversized())throw Error('SEARCH_RESULT_BUDGET');
 return out;
}
export async function multiSearchNative(a,call,{get=publicResearch,useCache=true,queueWaitMs=SEARCH_QUEUE_WAIT_MS}={}){
 const parsed=validateSearch(a);
 const {queries,engines,max,cap}=parsed;
 const key=searchCacheKey(parsed);
 if(useCache){
  pruneSearchCache();
  const cached=searchCache.get(key);
  if(cached&&cached.until>Date.now()){
   stats.cacheHits++;
   return {...JSON.parse(cached.json),cacheStatus:'hit'};
  }
  const existing=inflightSearches.get(key);
  if(existing){
   stats.coalesced++;
   const res=await existing;
   return {...JSON.parse(JSON.stringify(res)),cacheStatus:'coalesced'};
  }
 }
 const runJob=(async()=>{
  const waitedMs=await acquireSearchSlot(queueWaitMs);
  stats.calls++;
  const start=Date.now(),deadline=start+50000,cleanupDeadline=deadline+6000,MAX_OWNED=2;const owned=new Map(),runs=[],cleanupReasons=new Map();let peakOwned=0,created=0;let baseline,cleanupDone=false;
  const bounded=async(n,x,ms,until)=>{const remaining=until-Date.now();if(remaining<=0)throw Error('SEARCH_DEADLINE');return call(n,x,Math.min(ms,remaining))};
  const invoke=(n,x,ms=10000)=>bounded(n,x,ms,deadline);
  const cleanupCall=(n,x,ms)=>bounded(n,x,ms,cleanupDeadline);
  const list=async()=>inventory(textOf(await call('list_pages',{},7000)));
  async function closeOwned(id){
   const ownedTab=owned.get(id);if(!ownedTab||baseline?.has(id))return false;
   const {engine,query}=ownedTab;
   if(cleanupReasons.get(id)==='guard_denied'||cleanupReasons.get(id)==='identity_changed')return false;
   try{
    // Never close a tab after user activation, query/navigation change or lost ownership.
    // Exception: known search-engine challenge redirects (e.g. Google /sorry/index) on an
    // AI-owned, still-hidden background tab are safe to close so zombie challenge tabs never leak.
    const state=resultOf(await cleanupCall('evaluate_script',{tabId:id,function:stateExpr},5000));
    const isChallenge=!matchesDocument(ownedTab,state)&&isKnownSearchChallenge(engine,state);
    if(!matchesDocument(ownedTab,state)&&!isChallenge){
     const r=identityReason(ownedTab,state);
     if(ownedTab.first||state.hidden!==true||state.ready==='complete')recordIdentityReason(`${engine}:close_${r??'unknown'}`);
     cleanupReasons.set(id,ownedTab.first||state.hidden!==true||state.ready==='complete'?'identity_changed':'not_ready');
     return false;
    }
    const guard=resultOf(await cleanupCall('virtual_input',{tabId:id,engine:'dom',steps:[{action:'wait',ms:1}]},5000));
    if(guard.ok!==true){cleanupReasons.set(id,'guard_denied');return false;}
    const after=resultOf(await cleanupCall('evaluate_script',{tabId:id,function:stateExpr},5000));
    const afterValid=isChallenge?(isKnownSearchChallenge(engine,after)&&after.origin===state.origin):(matchesDocument(ownedTab,after)&&after.origin===state.origin&&canonicalDocUrl(after.url,engine)===canonicalDocUrl(state.url,engine));
    if(!afterValid){cleanupReasons.set(id,'identity_changed');return false;}
    await cleanupCall('close_page',{pageId:id,responseMode:'minimal'},7000).then(textOf);
    owned.delete(id);cleanupReasons.delete(id);stats.closed++;if(isChallenge)stats.challengeClosed++;return true
   }catch(e){cleanupReasons.set(id,/guard|ownership/i.test(String(e.message))?'guard_denied':'state_unavailable');return false}
  }
 try{
  baseline=await list();
  let next=0;const jobs=engines.flatMap(engine=>queries.map((query,queryIndex)=>({engine,query,queryIndex})));
  const disabled=new Set();
  async function worker(){
   while(next<jobs.length&&Date.now()<deadline){
    const job=jobs[next++],{engine,query,queryIndex}=job,t=Date.now();let id,results=[],status='error';
    try{
     if(disabled.has(engine)){status='skipped_restriction';continue}
     if(owned.size>=MAX_OWNED){status='skipped_owned_tab_budget';continue}
     const opened=textOf(await invoke('new_page',{url:buildUrl(engine,query),focus:false,waitForReady:engine==='startpage',responseMode:'minimal'},10000));
     id=ownedId(opened);if(!id||baseline.has(id)||owned.has(id))throw Error('TAB_OWNERSHIP_UNVERIFIED');
     owned.set(id,{engine,query});created++;stats.opened++;peakOwned=Math.max(peakOwned,owned.size);
     let snap='',state=null;
     const tab=owned.get(id);
     const inspect=async()=>resultOf(await invoke('evaluate_script',{tabId:id,function:stateExpr},5000));
     const abort=reason=>{cleanupReasons.set(id,reason);results=[];snap='';status=reason};
     const isSameDocNotReady=s=>!!tab.first&&identityReason(tab,s)==='not_ready';
     const MAX_POLL=6,LAST_POLL=MAX_POLL-1;
     for(let i=0;i<MAX_POLL&&Date.now()<deadline;i++){
      try{
       state=await inspect();
       if(!matchesDocument(tab,state)){
        const reason=identityReason(tab,state);
        // Same-document readyState flicker (e.g., Startpage dropping to 'interactive' after tab.first)
        // is transient readiness, not identity change, as long as hidden/origin/url/timeOrigin still match.
        if(isSameDocNotReady(state)&&i<LAST_POLL&&Date.now()+600<deadline){
         recordIdentityReason(`${tab.engine}:retry_not_ready`);
         await sleep(400);continue;
        }
        if(state.hidden!==true||tab.first||(state.ready==='complete'&&state.url!=='about:blank')){recordIdentityReason(`${tab.engine}:${isSameDocNotReady(state)?'not_ready_exhausted':(reason??'unknown')}`);abort('identity_changed');break}
        throw Error('PAGE_NOT_READY');
       }
       tab.first??={url:state.url,origin:state.origin};
       const guard=await invoke('virtual_input',{tabId:id,engine:'dom',steps:[{action:'wait',ms:1}]},5000)
        .then(resultOf).catch(()=>null);
       if(guard?.ok!==true){
        if(i<LAST_POLL&&Date.now()+600<deadline){stats.guardRetries++;await sleep(500);continue}
        abort('guard_denied');break
       }
       const postGuard=await inspect();
       if(!matchesDocument(tab,postGuard)){
        if(isSameDocNotReady(postGuard)&&i<LAST_POLL&&Date.now()+600<deadline){recordIdentityReason(`${tab.engine}:retry_post_guard_not_ready`);await sleep(400);continue}
        recordIdentityReason(`${tab.engine}:${isSameDocNotReady(postGuard)?'post_guard_not_ready_exhausted':(identityReason(tab,postGuard)??'unknown')}`);abort('identity_changed');break
       }
       const candidate=textOf(await invoke('take_snapshot',{pageId:id,format:'markdown',responseMode:'minimal'},10000)).split('\n---')[0];
       const postSnap=await inspect();
       if(!matchesDocument(tab,postSnap)){
        if(isSameDocNotReady(postSnap)&&i<LAST_POLL&&Date.now()+600<deadline){recordIdentityReason(`${tab.engine}:retry_post_snap_not_ready`);await sleep(400);continue}
        recordIdentityReason(`${tab.engine}:${isSameDocNotReady(postSnap)?'post_snap_not_ready_exhausted':(identityReason(tab,postSnap)??'unknown')}`);abort('identity_changed');break
       }
       snap=candidate;
      }catch{
       if(tab.first){abort('state_unavailable');break}
       if(i<LAST_POLL)await sleep(400);
       continue;
      }
      status=classify(snap);
      if(status!=='unknown'){if(['challenge','region_unavailable','login_or_quota'].includes(status))disabled.add(engine);break}
      if(engine==='brave'){if(braveBreadcrumbs(snap,max,query).length)break}
      else{results=extractSnapshot(snap,[],engine,max,query);if(results.length>=Math.min(3,max))break}
      if(i<LAST_POLL)await sleep(500)
     }
     if(status==='unknown'){
      if(engine==='brave'){
       // Public displayed candidates, not the hidden redirect token; verify each destination independently.
       const b=braveBreadcrumbs(snap,max,query);results=await verifyBrave(b,{get,deadline:Math.min(deadline,Date.now()+12000)});
       const seen=new Set(results.map(x=>x.url));
       const direct=extractSnapshot(snap,[],engine,max,query).filter(x=>!seen.has(x.url)&&x.method==='heading');
       results=[...results,...direct].slice(0,max).map((x,i)=>({...x,rank:i+1}));
      }else results=extractSnapshot(snap,[],engine,max,query);
      status=results.length?'ok':'no_usable_results'
     }
    }catch{status='error'}
    finally{if(id)await closeOwned(id);runs.push({engine,queryIndex,status,resultCount:results.length,results,elapsedMs:Date.now()-t})}
   }
  }
  // Sequential queries within each engine avoid duplicate challenge attempts. Max two owned tabs.
  await worker();
  const grouped=queries.map((query,i)=>{const rows=runs.filter(x=>x.queryIndex===i);return {query,engines:rows.map(({results,...x})=>x),results:mergeResults(rows)}});
  for(const wait of [600,1000,1500]){const pending=[...owned.keys()].filter(id=>!['guard_denied','identity_changed'].includes(cleanupReasons.get(id)));if(!pending.length||Date.now()+wait+1000>=deadline)break;await sleep(wait);for(const id of pending){if(Date.now()>=deadline)break;await closeOwned(id);}}
  cleanupDone=true;const cleanup={created,unclosed:owned.size,...(owned.size?{pending:[...owned].map(([id,v])=>({engine:v.engine,reason:cleanupReasons.get(id)??'unverified'}))}:{})};
  const out={version:'1.0',route:'owned_background_multi_search',elapsedMs:Date.now()-start,...(waitedMs>0?{queueWaitMs:waitedMs}:{}),peakOwnedTabs:peakOwned,queries:grouped,cleanup,partial:runs.length<jobs.length||runs.some(x=>x.status!=='ok')};
  const reply=fitSearchBudget(out,cap);
  if(useCache&&!reply.partial&&reply.cleanup?.unclosed===0&&reply.queries.some(q=>q.results.length>0)){
   pruneSearchCache();
   if(searchCache.size>=SEARCH_CACHE_MAX)searchCache.delete(searchCache.keys().next().value);
   searchCache.set(key,{until:Date.now()+SEARCH_CACHE_TTL_MS,json:JSON.stringify(reply)});
  }
  stats.completed++;return reply;
 }catch(e){stats.failed++;throw e}finally{if(!cleanupDone){for(const id of [...owned.keys()]){if(Date.now()>deadline+6000)break;await closeOwned(id)}}releaseSearchSlot()}
 })();
 if(useCache&&inflightSearches.size<8){
  inflightSearches.set(key,runJob);
  try{return await runJob}finally{if(inflightSearches.get(key)===runJob)inflightSearches.delete(key)}
 }
 return runJob;
}
export async function runMultiSearch(a,call){try{const v=await multiSearchNative(a,call);return {content:[{type:'text',text:JSON.stringify(v)}],isError:!v.queries.some(q=>q.results.length)}}catch(e){return {isError:true,content:[{type:'text',text:String(e.message).slice(0,160)}]}}}
