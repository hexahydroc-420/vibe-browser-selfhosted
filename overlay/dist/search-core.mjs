export const ENGINES = Object.freeze({
 google:{label:'Google',base:'https://www.google.com/search',param:'q',family:'google'},
 bing:{label:'Bing',base:'https://www.bing.com/search',param:'q',family:'bing'},
 yahoo:{label:'Yahoo! JAPAN',base:'https://search.yahoo.co.jp/search',param:'p',family:'google'},
 brave:{label:'Brave Search',base:'https://search.brave.com/search',param:'q',family:'brave'},
 kagi:{label:'Kagi',base:'https://kagi.com/search',param:'q',family:'mixed',metered:true},
 startpage:{label:'Startpage',base:'https://www.startpage.com/sp/search',param:'query',family:'mixed'},
 duckduckgo:{label:'DuckDuckGo',base:'https://duckduckgo.com/',param:'q',family:'bing'},
 yep:{label:'Yep',base:'https://yep.com/web',param:'q',family:'ahrefs'},
 ecosia:{label:'Ecosia',base:'https://www.ecosia.org/search',param:'q',family:'mixed'},
});
export const PRESETS=Object.freeze({
 quick:['google','brave'],
 general:['google','brave','bing'],
 japan:['google','yahoo','brave'],
 news:['google','brave','startpage'],
 technical:['google','bing','brave','startpage'],
 academic:['google','brave','yep','startpage'],
 culture:['google','brave','bing','startpage'],
 independent:['google','brave','yep','bing'],
 quality:['google','kagi','brave'],
 all:['google','bing','yahoo','brave','startpage','duckduckgo','yep','ecosia'],
});
const clip=(v,n=400)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n);
export function buildUrl(engine,query){
 const spec=ENGINES[engine];if(!spec)throw Error('Unknown engine: '+engine);
 const u=new URL(spec.base);u.searchParams.set(spec.param,query);return u.href;
}
const isEngineHost=h=>/^(?:(?:www\.)?google\.(?:com|co\.jp)|(?:www\.)?bing\.com|search\.yahoo\.co\.jp|search\.brave\.com|(?:www\.)?kagi\.com|(?:www\.)?startpage\.com|(?:www\.)?duckduckgo\.com|(?:www\.)?yep\.com|(?:www\.)?ecosia\.org)$/i.test(h);
const TRACKING=/^(utm_.+|gclid|fbclid|msclkid|mc_cid|mc_eid|igshid|ref_src|ref_url)$/i;
export function normalizeUrl(raw){
 try{
  let u=new URL(raw);
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return null;
  if(isEngineHost(u.hostname)){
   let dest;
   if(/(^|\.)google\.(com|co\.jp)$/.test(u.hostname)&&u.pathname==='/url')dest=u.searchParams.get('q')||u.searchParams.get('url');
   if(u.hostname==='duckduckgo.com'&&u.pathname==='/l/')dest=u.searchParams.get('uddg');
   if(!dest)return null;u=new URL(dest);
   if(!['http:','https:'].includes(u.protocol)||u.username||u.password||isEngineHost(u.hostname))return null;
  }
  if(/(^|\.)(googleusercontent\.com|gstatic\.com|bing\.net|doubleclick\.net)$/.test(u.hostname))return null;
  if(/(^|\.)(localhost|local|internal)$/.test(u.hostname)||!u.hostname.includes('.')||/^\d+(\.\d+){3}$/.test(u.hostname)||u.hostname.includes(':'))return null;
  if([...u.searchParams.keys()].some(k=>/^(token|access_token|auth|api[_-]?key|signature|sig|session|password|code|credential|x-amz-.+)$/i.test(k)))return null;
  if(/(?:token|password|credential|signature|access_token)=/i.test(u.hash))return null;
  if(!/^#(?:\/|!)/.test(u.hash))u.hash='';for(const k of [...u.searchParams.keys()])if(TRACKING.test(k))u.searchParams.delete(k);
  u.searchParams.sort();return u.href.replace(/%[0-9a-f]{2}/gi,x=>x.toUpperCase());
 }catch{return null}
}
const scrub=s=>String(s??'').replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g,'[email omitted]');
const safeTitle=s=>clip(scrub(s),300).replace(/\s+uid=[A-Z]\d+.*$/,'');
const cleanTitle=s=>safeTitle(s).replace(/^#{1,6}\s+/,'').replace(/\s*\[PDF\]\s*/g,' ').trim();
const titleKey=s=>String(s??'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'').toLowerCase();
function matchTitle(a,b){
 const x=titleKey(a),y=titleKey(b);
 return x.length>=5&&y.length>=5&&(x.includes(y)||y.includes(x)||x.slice(0,24)===y.slice(0,24));
}
function parseLinks(line){
 const out=[]; const re=/\[((?:[^\[\]]|\[[^\]]*\])*)\]\((https?:\/\/[^\s]*?)\)(?=\s+uid=|\s*$|\s|\[)/g;
 for(const m of line.matchAll(re))out.push({title:safeTitle(m[1]),raw:m[2]});
 return out;
}
export function classify(snapshot){
 const s=String(snapshot??'');const first=s.slice(0,6000);
 if(/# (?:ボットでないことを確認|Verification required|Please confirm that you are not a robot)|異常なトラフィック|unusual traffic|Please complete the challenge|Verifying you.re human|Just a moment\.\.\.|認証する\] uid=|human verification/i.test(first))return 'challenge';
 if(/Service unavailable|not yet available in your country|この地域では利用/i.test(first))return 'region_unavailable';
 if(/There was a problem loading search results|検索結果の読み込みに失敗/i.test(s))return 'load_error';
 if(/(?:検索結果|に関する結果)は見つかりませんでした|No results found|No results for/i.test(s))return 'no_results';
 if(/sign in to (?:continue|search)|log in to search|free trial.*(?:ended|expired)|search limit reached/i.test(first))return 'login_or_quota';
 return 'unknown';
}
const skipHeading=/^(?:ウェブ検索結果|Web results|AI による概要|AI 概要|主なポイント|他の人はこちら|関連(?:キーワード|検索|する質問)|次へ|画像|動画|ニュース|アクセシビリティリンク|Build with these results|Navigation menu|Cookies help|検索結果|Search results|How Ecosia works|Support Links|Social Media Links|Help the planet)/i;
function linkTitleOk(s){return s.length>=4&&!/^(?:https?:\/\/|ファビコン|🌐|skip to|Google アカウント|Google アプリ|Google ホームへ|ユーザー補助ヘルプ|sign out|ログアウト)/i.test(s)&&!(/^(?:ログイン|sign in|privacy|設定|広告|support|画像|動画|ニュース|検索|次へ|help|ヘルプ|利用規約|プライバシー(?:ポリシー)?|Cookie(?: 設定)?|[0-9]+)$/i.test(s))}
export function extractSnapshot(snapshot,nativeLinks=[],engine='google',max=10,query=''){
 const lines=String(snapshot??'').split('\n');
 const all=lines.flatMap((line,i)=>parseLinks(line).map(x=>({...x,i,url:normalizeUrl(x.raw)})));
 const native=nativeLinks.map(x=>({title:safeTitle(x.text??x.title),raw:x.url,url:normalizeUrl(x.url)})).filter(x=>x.url&&linkTitleOk(x.title));
 const scopes=[...String(query).matchAll(/(?:^|\s)site:([a-z0-9.-]+)(?:\/[^\s]*)?/gi)].map(m=>m[1].toLowerCase());
 const braveRelevant=/\bbrave\b|ブレイブ|ブレーヴ/i.test(query)||scopes.some(s=>/(^|\.)brave\.(com|app)$/.test(s));
 const allowed=u=>{const x=new URL(u),h=x.hostname;if(scopes.length&&!scopes.some(scope=>h===scope||h.endsWith('.'+scope)))return false;
 // SERP chrome: only filter known Brave first-party navigation on unrelated Brave searches.
 if(engine==='brave'&&!braveRelevant){
  if(/(^|\.)brave\.(com|app)$/.test(h))return false;
  if(/^(www\.)?brave\.com$/.test(h)&&/^\/(?:transparency|download|wallet|search|premium|privacy|terms|about|support)(?:\/|$)/i.test(x.pathname))return false;
  if(h==='hackerone.com'&&/^\/brave(?:\/|$)/i.test(x.pathname))return false;
 }
 return true;};
 const seen=new Set(),result=[];
 const push=(title,url,method,snippet='')=>{if(!url||!allowed(url)||seen.has(url)||!linkTitleOk(title))return;seen.add(url);result.push({rank:result.length+1,title:cleanTitle(title),url,method,...(snippet?{snippet:clip(scrub(snippet),280)}:{})})};
 for(let i=0;i<lines.length&&result.length<max;i++){
  let m=/^#{2,4}\s+(.+)$/.exec(lines[i]);
  if(!m||skipHeading.test(m[1]))continue;
  let title=cleanTitle(m[1]);if(!linkTitleOk(title))continue;
  const nearby=all.filter(x=>x.url&&x.i>=i-3&&x.i<=i+4&&matchTitle(x.title,title));
  const matched=nearby[0]??native.find(x=>matchTitle(x.title,title));
  if(matched)push(title,matched.url,'heading',lines.slice(i+1,i+7).filter(l=>/^\s{2,}\S/.test(l)&&!l.trim().startsWith('[')&&!l.trim().startsWith('-')).join(' '));
 }
 // Brave often lacks headings; direct links and matching native DOM links are used as candidates.
 // Fallback positions are extraction order, not verified organic SERP positions.
 if(result.length<max){
  const candidates=engine==='brave'?[...all.filter(x=>x.url&&/^🌐/.test(x.title)),...native,...all.filter(x=>x.url)]:[...native,...all.filter(x=>x.url)];
  for(const x of candidates){
   if(result.length>=max)break;
   let t=x.title.replace(/^🌐\s*/,'');if(!linkTitleOk(t)||/^(?:ファビコン|https?:\/\/)/i.test(t))continue;
   if(/(?:google アカウント|\[email omitted\]|@[\w.-]+\.[a-z]{2,}|sign out|ログアウト)/i.test(t))continue;
   if(/^(?:www\.)?(?:help|support)\./.test(new URL(x.url).hostname)&&/^(?:help|support|ヘルプ)$/i.test(t))continue;
   push(t,x.url,'link_candidate');
  }
 }
 return result;
}
export function mergeResults(perEngine){
 const map=new Map();
 for(const e of perEngine)for(const r of e.results??[]){
  const key=r.url;const prev=map.get(key)??{title:r.title,url:key,engines:[],score:0,families:{},...(r.snippet?{snippet:r.snippet}:{})};
  if(!prev.engines.some(x=>x.engine===e.engine)){const family=ENGINES[e.engine]?.family??e.engine;const weight=(r.method==='heading'?1:0.65)/(60+r.rank);prev.engines.push({engine:e.engine,rank:r.rank,method:r.method});prev.score+=weight;prev.families[family]=Math.max(prev.families[family]??0,weight);}
  map.set(key,prev);
 }
 return [...map.values()].map(({score,families,...x})=>({...x,rrf:Number(score.toFixed(6)),familyScore:Number(Object.values(families).reduce((a,b)=>a+b,0).toFixed(6)),sourceFamilies:Object.keys(families)})).sort((a,b)=>b.familyScore-a.familyScore||b.rrf-a.rrf||a.url.localeCompare(b.url));
}
export function inventory(text){
 const expected=Number(/Found (\d+) page\(s\):/.exec(text)?.[1]);
 const ids=new Set([...String(text).matchAll(/^Page (\d+)(?: \[ACTIVE\])?:/gm)].map(m=>Number(m[1])));
 if(!Number.isSafeInteger(expected)||expected!==ids.size)throw Error('Cannot establish full tab inventory');return ids;
}
function createdId(text){
 const m=/^Successfully created new background(?: blank)? page \(ID:\s*(\d+)\)/i.exec(String(text).trim());
 const n=Number(m?.[1]);return Number.isSafeInteger(n)&&n>0?n:null;
}
