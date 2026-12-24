// Response shaping: remove only the extension-generated tab overview, not target DOM.
const ACTIONS=new Set(['new_page','navigate_page','switch_to_page','click','fill','fill_form','type_text','press_key','hover','drag','scroll_page','resize_page','close_page']);
const normal=n=>String(n).toLowerCase().replace(/-/g,'_');
export function responseModeSupported(n){return ACTIONS.has(normal(n));}
export function withResponseSchema(tool){if(!responseModeSupported(tool.name))return tool;return {...tool,inputSchema:{...tool.inputSchema,properties:{...tool.inputSchema?.properties,responseMode:{type:'string',enum:['compact','full','minimal'],default:'compact',description:'Compact preserves target-page content and action refs but omits unrelated tab overview. Full preserves legacy output. Minimal suppresses automatic snapshots; use take_snapshot separately.'}}}};}
export function prepareResponseArgs(name,args){const copy={...args};const mode=responseModeSupported(name)?copy.responseMode??'compact':'full';delete copy.responseMode;if(!['compact','full','minimal'].includes(mode))throw Error('Invalid responseMode');if(mode==='minimal'){delete copy.pageStateFormat;delete copy.page_state_format;}return {args:copy,mode};}
export function stripTabOverview(t){
 // Extension-generated section has a fixed heading, count, numbered entries, and optional target block.
 const start=t.indexOf('\n---\n# Current browser state:\n\nBrowser tabs (');
 if(start<0)return t;
 const from=start+'\n---\n# Current browser state:\n\n'.length;
 const tail=t.slice(from);
 const first=/^Browser tabs \((\d+) total(?:; showing \d+; use list_pages for full list)?\):\r?\n/.exec(tail);
 if(!first)return t;
 const end=tail.search(/\r?\n(?:Tab ID: \d+\r?\n|Page State Format:|# Markdown Snapshot:|# Accessibility Snapshot:)/);
 const prefix=end>=0?tail.slice(first[0].length,end):tail.slice(first[0].length);
 // Fail closed on unexpected layout; only remove numbered tab summary and URL lines.
 if(!prefix.trim()||prefix.split(/\r?\n/).some(line=>line.trim()&&!/^\s*\d+\.\s+Tab \d+(?: \[ACTIVE\])?: /.test(line)&&!/^\s+URL: /.test(line)))return t;
 return t.slice(0,start)+'\n\n[Browser tab overview omitted; '+first[1]+' total. Use list_pages for full list.]'+(end>=0?'\n'+tail.slice(end).trimStart():'');
}
export function shapeResponse(name,mode,result){
 if(mode==='full'||!responseModeSupported(name)||result?.isError)return result;
 return {...result,content:(result?.content??[]).map(c=>c?.type==='text'&&typeof c.text==='string'?{...c,text:stripTabOverview(c.text)}:c)};
}
