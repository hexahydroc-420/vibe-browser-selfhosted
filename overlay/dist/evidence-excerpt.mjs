const norm=s=>String(s??'').normalize('NFKC').toLowerCase();
const stop=new Set('the a an of to and or is are in on by for with as at from what how why does do can be this that when which where it you your を は が の に で と も する こと について です ます 何 どの なぜ'.split(' '));
const segmenter=new Intl.Segmenter(['ja','en'],{granularity:'word'});
export function queryTerms(question){return [...new Set([...segmenter.segment(norm(question))].filter(x=>x.isWordLike).map(x=>x.segment).filter(x=>x.length>=2&&!stop.has(x)))].slice(0,24)}
function units(s){const out=[];let offset=0;for(const line of s.split('\n')){for(let pos=0;pos<line.length;){let end=Math.min(line.length,pos+650);if(end<line.length){const slice=line.slice(pos,end);const k=Math.max(slice.lastIndexOf('。')+1,slice.lastIndexOf('. ')+1,slice.lastIndexOf(' '));if(k>380)end=pos+k}if(end<line.length&&/[\uD800-\uDBFF]/.test(line[end-1]))end--;const text=line.slice(pos,end).trim();if(text)out.push({text,at:offset+pos,fold:norm(text)});pos=end}offset+=line.length+1;if(out.length>=20000)break}return out}
const estimate=s=>Math.ceil([...s].reduce((n,ch)=>n+(/[\u3000-\u9fff\uac00-\ud7af]/u.test(ch)?1:/[\x00-\x7f]/u.test(ch)?.27:.7),0));
const omission='\n[… omitted …]\n';
function intact(s,start,end){
 if(start&&/[\uDC00-\uDFFF]/.test(s[start]))start++;
 if(end<s.length&&/[\uD800-\uDBFF]/.test(s[end-1]))end--;
 return end>start?s.slice(start,end):'';
}
// Literal-only fallback when the per-source budget cannot fit a full
// evidence unit. Work in source offsets, even for compatibility expansions.
function literalWindows(s,terms,cap){
 if(!terms.length||!cap)return null;
 const folded=norm(s),spans=[];
 function bound(offset){
  let lo=0,hi=s.length;
  while(lo<hi){
   const m=(lo+hi)>>1;
   if(norm(s.slice(0,m)).length<offset)lo=m+1;else hi=m;
  }
  return lo;
 }
 for(const term of new Set(terms)){
  const index=folded.indexOf(term);if(index<0)continue;
  let left=index,right=index+term.length;
  if(norm(s.slice(left,right))!==term){
   // Fast path for compatibility expansions preceding an ordinary literal.
   // Verify its normalized position before trusting the raw coordinates.
   const raw=s.toLowerCase().indexOf(term);
   if(raw>=0&&norm(s.slice(0,raw)).length===index&&norm(s.slice(raw,raw+term.length))===term){
    left=raw;right=raw+term.length;
   }else{left=Math.max(0,bound(index+1)-1);right=bound(index+term.length)}
   // Include trailing combining marks stripped by prefix-length mapping.
   while(right<s.length&&/\p{M}/u.test(s[right]))right++;
   if(left&&/[\uDC00-\uDFFF]/.test(s[left]))left--;
   if(/[\uD800-\uDBFF]/.test(s[right-1]))right++;
  }
  if(right-left>cap||!norm(s.slice(left,right)).includes(term))continue;
  if(spans.some(w=>w.left<=left&&w.right>=right))continue;
  const join=spans.find(w=>Math.max(w.right,right)-Math.min(w.left,left)<=Math.min(cap,48+Math.max(right-left,w.right-w.left)));
  if(join){
   const growth=Math.max(0,right-join.right)+Math.max(0,join.left-left);
   if(growth+spans.reduce((sum,w)=>sum+w.right-w.left,0)+omission.length*(spans.length-1)<=cap){
    join.left=Math.min(join.left,left);join.right=Math.max(join.right,right);
   }
  }else{
   const minimum=spans.reduce((n,w)=>n+Math.max(30,w.right-w.left),0)+omission.length*spans.length;
   if(!spans.length||minimum+Math.max(30,right-left)<=cap)spans.push({left,right});
  }
  if(spans.length>=6)break;
 }
 if(!spans.length)return null;
 spans.sort((a,b)=>a.left-b.left);
 // If two requested ranges touch, emit a single source window, not a fake gap.
 const groups=[];
 for(const span of spans){
  const prev=groups.at(-1);
  if(prev&&span.left-prev.right<=omission.length)prev.right=Math.max(prev.right,span.right);
  else groups.push({...span});
 }
 const room=cap-omission.length*(groups.length-1);
 const extra=room-groups.reduce((n,r)=>n+r.right-r.left,0);
 if(extra<0)return null;
 const parts=groups.map(({left,right},i)=>{
  const width=right-left+Math.floor(extra/groups.length)+(i<extra%groups.length?1:0);
  const a=i?Math.floor((groups[i-1].right+left)/2):0;
  const b=i+1<groups.length?Math.floor((right+groups[i+1].left)/2):s.length;
  const from=Math.max(a,Math.min(b-width,left-Math.floor((width-(right-left))*.33)));
  return intact(s,from,Math.min(b,from+width));
 });
 return {parts,text:parts.join(omission)};
}
function countTerm(haystack,needle){
 if(!needle)return 0;
 let n=0,pos=0;
 while(n<12){
  const at=haystack.indexOf(needle,pos);
  if(at<0)break;
  n++;pos=at+needle.length;
 }
 return n;
}
const QUANT_RE=/\b(?:price|pricing|cost|latency|ttft|tps|throughput|benchmark|score|tokens?|context|window|percent|rate|speed|compare|comparison)\b|価格|料金|単価|遅延|速度|性能|ベンチ|比較|トークン|スコア|割合/i;
const STRUCT_RE=/^(?:#{1,4}\s|\|.*\|)/;
export function evidenceExcerpt(source,anchors,question,cap){
 const s=String(source??'');const terms=queryTerms(question);const aa=[...new Set(anchors.map(norm).filter(Boolean))];const anchorSet=new Set(aa);const all=[...new Set([...aa,...terms])];const n=Math.max(0,Math.floor(cap));
 if(!n)return {text:'',coverage:{terms:all.length,matched:0,estimatedTokens:0,method:'bm25_lexical_evidence_v2',budgetChars:n}};
 const summarize=(text,parts,evidence=text)=>{
  const search=norm(evidence),missing=all.filter(t=>!search.includes(t));
  return {text,coverage:{terms:all.length,matched:all.length-missing.length,missing:missing.slice(0,12),estimatedTokens:estimate(text),tokenMethod:'approx: ASCII 0.27, CJK 1, other 0.7 per codepoint',method:'bm25_lexical_evidence_v2',budgetChars:n,passages:parts}};
 };
 if(s.length<=n)return summarize(s,1);
 const rows=units(s),seen=new Set(),uniqueIndices=[];
 const windows=keys=>{
  const group=literalWindows(s,keys,n);
  return group?summarize(group.text,group.parts.length,group.parts.join('\u0000')):null;
 };
 const fallback=()=>windows(aa)??windows(terms)??summarize(intact(s,0,n),1);
 // Deduplicate exact normalized units for DF statistics so boilerplate repetition does not skew IDF.
 let totalLen=0;
 for(let i=0;i<rows.length;i++){
  const t=rows[i].fold;
  if(seen.has(t))continue;
  seen.add(t);uniqueIndices.push(i);totalLen+=t.length;
 }
 const N=uniqueIndices.length||1,avgdl=(totalLen/N)||1,k1=1.2,b=0.75;
 const df=new Map(all.map(k=>[k,0]));
 const unitHits=[];
 for(const i of uniqueIndices){
  const t=rows[i].fold;
  const hits=all.filter(k=>t.includes(k));
  if(!hits.length)continue;
  for(const k of hits)df.set(k,df.get(k)+1);
  unitHits.push({i,hits});
 }
 if(!unitHits.length)return fallback();
 const idf=new Map(all.map(k=>{const f=df.get(k);return [k,Math.log(1+(N-f+0.5)/(f+0.5))]}));
 const wantQuant=QUANT_RE.test(norm(question));
 const pool=unitHits.map(({i,hits})=>{
  const v=rows[i],t=v.fold,dl=t.length||1,lenNorm=k1*(1-b+b*dl/avgdl);
  let bm25=0,anchorHits=0;
  for(const k of hits){
   const tf=countTerm(t,k);
   const termScore=idf.get(k)*(tf*(k1+1))/(tf+lenNorm);
   if(anchorSet.has(k)){anchorHits++;bm25+=termScore*1.5}
   else bm25+=termScore;
  }
  const structBonus=STRUCT_RE.test(v.text)?0.5:0;
  const quantBonus=wantQuant&&/\d/.test(v.text)?0.4:0;
  return {i,hits,score:bm25+anchorHits*4+structBonus+quantBonus+Math.min(0.4,v.text.length/500)};
 });
 const selected=new Set(),covered=new Set(),available=new Set(pool.flatMap(v=>v.hits));let used=0;
 // Stop when all concepts actually present in the retrieved text are covered.
 // Missing-from-source terms should trigger another source, not redundant excerpts.
 // Only exact normalized duplicates are suppressed; near-duplicates may differ
 // in a negation, numeric value or exception and must not be dropped heuristically.
 const canonical=i=>rows[i].fold.replace(/\s+/g,' ').trim();
 const chosenText=new Set();
 const redundant=i=>chosenText.has(canonical(i));
 const add=i=>{if(i<0||i>=rows.length||selected.has(i))return false;const cost=rows[i].text.length+20;if(used+cost>n)return false;selected.add(i);chosenText.add(canonical(i));used+=cost;for(const t of all)if(rows[i].fold.includes(t))covered.add(t);return true};
 // Greedily cover distinct rare/high-IDF concepts and explicit anchors first.
 for(let k=0;k<Math.min(12,pool.length);k++){
  let best=null,value=-1;
  for(const v of pool){
   if(selected.has(v.i))continue;
   const novel=v.hits.filter(t=>!covered.has(t));
   if(!novel.length&&redundant(v.i))continue;
   const novelWeight=novel.reduce((sum,t)=>sum+idf.get(t)*6+(anchorSet.has(t)?5:0),0);
   const score=v.score+novelWeight;
   if(score>value){value=score;best=v}
  }
  if(!best)break;
  if(!add(best.i)){pool.splice(pool.indexOf(best),1);continue}
  if(covered.size===available.size&&used>n*.32)break;
 }
 // Keep adjacent conditions, qualifiers, headings, and table headers/rows without filling blindly.
 const SEP_RE=/^\|(?:\s*:?-{3,}:?\s*\|)+$/;
 for(const i of [...selected]){
  if(/^\|.*\|$/.test(rows[i].text)&&used<n*.85){
   let h=i-1;
   while(h>=0&&h>=i-12&&/^\|.*\|$/.test(rows[h].text))h--;
   if(h+1<i&&/^\|.*\|$/.test(rows[h+1].text)&&!redundant(h+1)){
    add(h+1);
    if(h+2<i&&SEP_RE.test(rows[h+2].text)&&!redundant(h+2))add(h+2);
   }
   // If a table header/top row matched directly, retain separator + up to 5 data rows
   // so column-header queries include actual values instead of empty headers.
   if(i<=h+2||SEP_RE.test(rows[i+1]?.text??'')){
    let kept=0;
    for(let r=i+1;r<rows.length&&kept<5&&used<n*.85;r++){
     if(!/^\|.*\|$/.test(rows[r].text))break;
     if(!redundant(r))add(r);
     if(!SEP_RE.test(rows[r].text))kept++;
    }
   }
  }
  for(const j of [i-1,i+1]){
   if(j<0||j>=rows.length||used>=n*.85||redundant(j))continue;
   const t=rows[j].text,near=rows[j].fold;
   if(all.some(k=>near.includes(k))||(j===i-1&&/^#{1,4}\s/.test(t))||/^(?:however|unless|except|otherwise|if |when |in this case|alternatively|note|the following|ただし|なお|一方|例外|この場合)/i.test(t))add(j)
  }
 }
 if(!selected.size)return fallback();
 if(aa.length&&!aa.some(t=>covered.has(t))){
  const focused=windows(aa);if(focused)return focused;
 }
 let prior=-2;const parts=[];for(const i of [...selected].sort((a,b)=>a-b)){if(prior>=0&&i!==prior+1)parts.push('[… omitted …]');parts.push(rows[i].text);prior=i}
 return summarize(intact(parts.join('\n'),0,n),selected.size,[...selected].map(i=>rows[i].text).join('\u0000'))
}
