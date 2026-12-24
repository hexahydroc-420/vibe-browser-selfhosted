/**
 * Read-only fallback for wait_for_condition. In the OAuth gateway, arbitrary
 * JavaScript evaluation must stay disabled; only a narrow title/URL predicate
 * subset is supported using browser-tab metadata.
 */
const textOf = r => r?.content?.filter(part => part?.type === 'text').map(part => part.text).join('\n') || '';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function parsePredicate(expression) {
  if(typeof expression!=='string'||expression.length>500) return null;
  const expr=expression.trim();
  const m=/^(?:document\.title|(?:window\.)?location\.href|document\.URL)\s*(===|==|\.includes\s*\()\s*(['"])([^'"\\]*)\2\s*(\))?\s*$/.exec(expr);
  if(!m) return null;
  const field=expr.startsWith('document.title')?'title':'url';
  if(m[1].startsWith('.includes')!==Boolean(m[4]))return null;
  return {field,operation:m[4]?'includes':'equals',target:m[3]};
}
function tabInfo(text,id) {
  for(const line of text.split(/\r?\n/)) {
    const match=/^Page (\d+)(?: \[ACTIVE\])?: "(.*)" - (\S+)\s*$/.exec(line);
    if(match && Number(match[1])===id)return {title:match[2],url:match[3]};
  }
  return null;
}
export async function evaluateSafeCondition(name,args,{callTool,findTool,timeoutMs=45000}={}) {
  if(String(name).toLowerCase().replace(/-/g,'_')!=='wait_for_condition')return null;
  const predicate=parsePredicate(args?.expression);
  if(!predicate)return null;
  const tabId=args?.tabId??args?.pageId;
  if(!Number.isSafeInteger(tabId)||tabId<=0)return null;
  const tool=findTool?.('list_pages');
  if(!tool)return null;
  const timeout=Math.min(45000,Math.max(500,Number(args.timeout)||15000),timeoutMs);
  const poll=Math.min(5000,Math.max(50,Number(args.pollMs)||250));
  const started=Date.now();
  do{
    try{
      const response=await callTool(tool.name,{},Math.min(timeoutMs,7000));
      const tab=tabInfo(textOf(response),tabId);
      if(!tab)return {content:[{type:'text',text:`Safe condition check: tab ${tabId} not found`}],isError:true};
      const current=tab[predicate.field];
      const matched=predicate.operation==='includes'?current.includes(predicate.target):current===predicate.target;
      if(matched)return {content:[{type:'text',text:`Condition "${args.expression}" became true after ${Date.now()-started}ms (read-only tab metadata)`}]};
    }catch(error){return {content:[{type:'text',text:'Safe condition metadata lookup failed: '+String(error?.message||error).slice(0,150)}],isError:true}}
    const left=timeout-(Date.now()-started);
    if(left<=0)break;
    await sleep(Math.min(poll,left));
  }while(Date.now()-started<timeout);
  return {content:[{type:'text',text:`Timed out after ${timeout}ms waiting for condition "${args.expression}" to become true.`}],isError:true};
}
