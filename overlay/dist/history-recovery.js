/**
 * MCP-owned navigation history fallback for Edge builds where chrome.tabs.goBack
 * rejects with the opposite-direction error. Only operations observed in this
 * server lifetime are tracked; it does not claim to recover browser history.
 */
const textOf = response => response?.content?.filter(x => x?.type === 'text').map(x => x.text).join('\n') || '';
const normal = value => String(value||'').replace(/-/g,'_').toLowerCase();
const validId = value => Number.isSafeInteger(value)&&value>0;

function tabUrl(listResult, id) {
  const regex = /^Page\s+(\d+)[^\n]*?\s+-\s+(https?:\/\/[^\r\n]+)$/gm;
  for (const match of textOf(listResult).matchAll(regex)) {
    if (Number(match[1])===id) return match[2].trim();
  }
  return null;
}
function pageIdFromResult(result) {
  const m = /(?:new background page \(ID:|Tab ID:)\s*(\d+)/i.exec(textOf(result));
  return m ? Number(m[1]) : null;
}

export class McpHistoryRecovery {
  constructor(){ this.tabs=new Map(); }
  seed(id,url){
    if (!validId(id) || !/^https?:\/\//.test(String(url||''))) return;
    if (!this.tabs.has(id)) this.tabs.set(id,{urls:[url],index:0});
  }
  remember(id,url){
    if (!validId(id) || !/^https?:\/\//.test(String(url||''))) return;
    const entry=this.tabs.get(id);
    if (!entry){this.seed(id,url);return;}
    if(entry.urls[entry.index]===url) return;
    entry.urls.splice(entry.index+1);
    entry.urls.push(url);
    if(entry.urls.length>20) entry.urls.shift();
    entry.index=entry.urls.length-1;
  }
  async before(name,args,{callTool,findTool,timeoutMs=10000}) {
    const id=args?.pageId ?? args?.tabId;
    const type=normal(name);
    if (!validId(id) || !['navigate_page','click'].includes(type) ||
        (type==='navigate_page' && args.type!=='url') || args.openInNewTab===true) return;
    if (this.tabs.has(id)) return;
    const listTool=findTool('list_pages');
    if(!listTool)return;
    try{this.seed(id,tabUrl(await callTool(listTool.name,{},timeoutMs),id));}catch{/* best effort */}
  }
  async after(name,args,result,{callTool,findTool,timeoutMs=45000}) {
    const type=normal(name),id=args?.pageId ?? args?.tabId;
    if(type==='close_page'){
      if(validId(id)) this.tabs.delete(id);
      return result;
    }
    if(type==='new_page' || (type==='click' && args?.openInNewTab===true)){
      if(!result?.isError) this.seed(pageIdFromResult(result),args?.url ?? (/Opened link in a new background tab[^:]+: (https?:\/\/[^\s]+)/.exec(textOf(result))||[])[1]);
      return result;
    }
    if(type==='navigate_page' && validId(id)){
      if(args.type==='url'){
        if(!result?.isError) this.remember(id,/Current URL:\s*(https?:\/\/[^\s]+)/.exec(textOf(result))?.[1] ?? args.url);
        return result;
      }
      if(args.type==='back'||args.type==='forward'){
        const entry=this.tabs.get(id);
        if(!entry)return result;
        const delta=args.type==='back'?-1:1;
        const next=entry.index+delta;
        if(next<0||next>=entry.urls.length)return result;
        const failed=result?.isError || /Cannot find a (?:next|previous) page in history|No (?:previous|forward) page in history/i.test(textOf(result));
        if(!failed){entry.index=next;return result;}
        const goTool=findTool('navigate_page');
        if(!goTool)return result;
        try{
          const target=entry.urls[next];
          const recovered=await callTool(goTool.name,{type:'url',pageId:id,url:target},timeoutMs);
          if(recovered?.isError)return result;
          entry.index=next;
          return {content:[{type:'text',text:`Navigated ${args.type} by MCP history fallback to ${target}\n${textOf(recovered)}`}],isError:false};
        }catch{return result;}
      }
    }
    if(type==='click' && validId(id) && !result?.isError && args?.openInNewTab!==true){
      const listTool=findTool('list_pages');
      if(!listTool)return result;
      try{this.remember(id,tabUrl(await callTool(listTool.name,{},Math.min(timeoutMs,8000)),id));}catch{/* best effort */}
    }
    return result;
  }
}
