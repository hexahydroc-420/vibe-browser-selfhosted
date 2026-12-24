/** Recover openInNewTab on cross-window Edge profiles without editing the signed extension. */
const textOf = result => result?.content?.filter(x => x?.type === 'text').map(x => x.text).join('\n') || '';

function linkForUid(snapshot, uid) {
  if (!/^[AM]\d+$/i.test(String(uid))) return null;
  for (const line of snapshot.split('\n')) {
    const marker = new RegExp('\\buid=' + String(uid).toUpperCase() + '(?![0-9])');
    if (!marker.test(line)) continue;
    const match = /\]\((https?:\/\/[^\n]+?)\)\s+uid=[AM]\d+/.exec(line);
    if (match) {
      try {
        const url=new URL(match[1]);
        if (['https:','http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
      } catch { /* ignore malformed snapshot link */ }
    }
  }
  return null;
}

export async function openLinkNewTabIfRequested(name,args,{callTool,findTool,timeoutMs=45000}) {
  if (String(name).toLowerCase().replace(/-/g,'_') !== 'click' || args?.openInNewTab !== true) return null;
  const sourceTab=args.tabId ?? args.pageId;
  if (!Number.isSafeInteger(sourceTab) || sourceTab<=0) return null;
  const snapshotTool=findTool('take_snapshot');
  const createTool=findTool('new_page');
  if (!snapshotTool || !createTool) return null;
  try {
    const snapshot=await callTool(snapshotTool.name,{pageId:sourceTab,format:'markdown'},timeoutMs);
    if (snapshot?.isError) return null;
    const url=linkForUid(textOf(snapshot),args.uid);
    if (!url) return null;
    const result=await callTool(createTool.name,{url,focus:false,waitForReady:true},timeoutMs);
    if (result?.isError) return result;
    return {content:[{type:'text',text:`Opened link in a new background tab from ${sourceTab}: ${url}\n${textOf(result)}`}],isError:false};
  } catch (e) {
    return {content:[{type:'text',text:'New-tab recovery failed: '+String(e?.message||e).slice(0,300)}],isError:true};
  }
}
