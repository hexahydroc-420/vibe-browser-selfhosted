// Public YouTube watch-page reader. No login cookies, video playback or reply expansion.
// Extracts metadata, description, chapters, storyboard URL, captions/transcript (via InnerTube ANDROID)
// and first-page public top comments in one bounded anonymous request.
const WATCH = 'https://www.youtube.com/watch?v=';
const NEXT = 'https://www.youtube.com/youtubei/v1/next?prettyPrint=false';
const PLAYER = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
const VID = /^[A-Za-z0-9_-]{11}$/;
const CID = /^[A-Za-z0-9_-]{1,200}$/;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
const ANDROID_CLIENT = { clientName: 'ANDROID', clientVersion: '20.10.38', hl: 'ja', gl: 'JP' };
const CACHE_TTL_MS = 120000;
const CACHE_MAX = 32;

export function youtubeVideoId(raw) {
 try {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  const u = new URL(raw);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.port) return null;
  let id = null;
  if (u.hostname === 'youtu.be') id = u.pathname.replace(/^\/|\/$/g, '');
  else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(u.hostname)) {
   if (u.pathname === '/watch') id = u.searchParams.get('v');
   else id = u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)\/?$/)?.[1];
  }
  return VID.test(id ?? '') ? id : null;
 } catch { return null; }
}

function* walk(v, depth = 0) {
 if (depth > 128 || !v || typeof v !== 'object') return;
 if (!Array.isArray(v)) yield v;
 for (const x of Object.values(v)) yield* walk(x, depth + 1);
}

export function embedded(html, name) {
 const re = new RegExp('(?:\\b' + name + '|window\\[[\\x22\\x27]' + name + '[\\x22\\x27]\\])\\s*=\\s*');
 const m = re.exec(html);
 if (!m) return {};
 const start = m.index + m[0].length;
 if (html[start] !== '{') return {};
 let level = 0, str = false, escape = false;
 for (let i = start; i < html.length; i++) {
  const c = html[i];
  if (str) {
   if (escape) escape = false;
   else if (c === '\\') escape = true;
   else if (c === '"') str = false;
   continue;
  }
  if (c === '"') { str = true; continue; }
  if (c === '{') level++;
  else if (c === '}' && !--level) {
   try { return JSON.parse(html.slice(start, i + 1)); } catch { return {}; }
  }
 }
 return {};
}

const txt = v => typeof v === 'string' ? v : (v?.simpleText ?? v?.content ?? v?.runs?.map(r => r.text ?? '').join('') ?? '');

export function commentToken(data) {
 const sections = [...walk(data)].map(x => x.itemSectionRenderer).filter(Boolean);
 for (const target of ['comments-section', 'engagement-panel-comments-section']) {
  for (const s of sections) {
   if (s.targetId === target) {
    for (const x of walk(s.contents)) if (x.continuationCommand?.token) return x.continuationCommand.token;
   }
  }
 }
 return null;
}

export function parseTopComments(data, vid, limit = 20) {
 const entities = new Map(), out = [], seen = new Set();
 for (const x of walk(data)) {
  const e = x.commentEntityPayload, id = e?.properties?.commentId;
  if (CID.test(id ?? '')) entities.set(id, e);
 }
 for (const x of walk(data)) {
  const thread = x.commentThreadRenderer;
  if (!thread) continue;
  const vm = thread.commentViewModel?.commentViewModel ?? {}, old = thread.comment?.commentRenderer ?? {}, id = vm.commentId ?? old.commentId ?? '';
  if (!CID.test(id) || seen.has(id)) continue;
  const p = entities.get(id)?.properties, a = entities.get(id)?.author ?? {};
  if (p?.replyLevel > 0) continue;
  const text = txt(p?.content ?? old.contentText);
  if (!text) continue;
  out.push({
   id,
   url: WATCH + vid + '&lc=' + id,
   rank: out.length + 1,
   pinned: !!(vm.pinnedText || old.pinnedCommentBadge || thread.renderingPriority === 'RENDERING_PRIORITY_PINNED_COMMENT'),
   creator: !!(a.isCreator || old.authorIsChannelOwner),
   author: String(a.displayName ?? txt(old.authorText)).slice(0, 500),
   authorId: String(a.channelId ?? old.authorEndpoint?.browseEndpoint?.browseId ?? '').slice(0, 100),
   text: text.slice(0, 4000),
   textTruncated: text.length > 4000,
   publishedText: String(p?.publishedTime ?? txt(old.publishedTimeText)).slice(0, 100)
  });
  seen.add(id);
  if (out.length >= limit) break;
 }
 return out;
}

export function decodeEntities(s) {
 return String(s ?? '')
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => { const n = parseInt(h, 16); return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; })
  .replace(/&#(\d+);/g, (_, d) => { const n = parseInt(d, 10); return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; })
  .replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&');
}

export function formatTimestamp(ms) {
 const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
 const h = Math.floor(total / 3600);
 const m = Math.floor((total % 3600) / 60);
 const s = total % 60;
 const pad = n => String(n).padStart(2, '0');
 return h > 0 ? `[${h}:${pad(m)}:${pad(s)}]` : `[${pad(m)}:${pad(s)}]`;
}

export function formatDuration(seconds) {
 const total = Number(seconds);
 if (!Number.isFinite(total) || total < 0) return null;
 const h = Math.floor(total / 3600);
 const m = Math.floor((total % 3600) / 60);
 const s = Math.floor(total % 60);
 const pad = n => String(n).padStart(2, '0');
 return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function parseTimedText(raw, timestamps = true) {
 const body = String(raw ?? '').trim();
 if (!body) return { text: '', segmentCount: 0 };
 const segments = [];
 if (body.startsWith('{')) {
  try {
   const j = JSON.parse(body);
   for (const ev of j.events ?? []) {
    if (!Array.isArray(ev?.segs)) continue;
    const line = ev.segs.map(s => s?.utf8 ?? '').join('').replace(/\s+/g, ' ').trim();
    if (!line) continue;
    segments.push({ startMs: Number(ev.tStartMs) || 0, text: line });
   }
  } catch { return { text: '', segmentCount: 0 }; }
 } else {
  // Format-3 timedtext: <p t="ms" d="ms"><s>word</s>...</p>
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let m;
  while ((m = pRe.exec(body)) !== null) {
   const attrs = m[1], inner = m[2];
   const tMatch = /\bt="(\d+)"/.exec(attrs);
   const startMs = tMatch ? Number(tMatch[1]) : 0;
   const plain = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
   if (plain) segments.push({ startMs, text: plain });
  }
  // Legacy timedtext: <text start="sec" dur="sec">...</text>
  if (!segments.length) {
   const tRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
   while ((m = tRe.exec(body)) !== null) {
    const attrs = m[1], inner = m[2];
    const sMatch = /\bstart="([\d.]+)"/.exec(attrs);
    const startMs = sMatch ? Math.round(Number(sMatch[1]) * 1000) : 0;
    const plain = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (plain) segments.push({ startMs, text: plain });
   }
  }
 }
 if (!segments.length) return { text: '', segmentCount: 0 };
 // Collapse exact consecutive duplicates sometimes emitted by ASR rolling cues
 const cleaned = [];
 for (const seg of segments) {
  if (cleaned.length && cleaned[cleaned.length - 1].text === seg.text) continue;
  cleaned.push(seg);
 }
 const text = timestamps
  ? cleaned.map(s => `${formatTimestamp(s.startMs)} ${s.text}`).join('\n')
  : cleaned.map(s => s.text).join(' ');
 return { text, segmentCount: cleaned.length };
}

export function extractStoryboardUrl(player) {
 const spec = player?.storyboards?.playerStoryboardSpecRenderer?.spec;
 if (typeof spec !== 'string' || !spec.includes('|')) return null;
 const parts = spec.split('|');
 const template = parts[0];
 const levelIdx = parts.length > 2 ? 1 : 0; // L1 when available, else L0
 const url = template.replace('$L', String(levelIdx)).replace('$N', 'M0');
 try {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !/(?:^|\.)ytimg\.com$/i.test(u.hostname)) return null;
  // Also preserve explicit storyboard level marker check
  return u.href;
 } catch { return null; }
}

export function extractChapters(description) {
 const lines = String(description ?? '').split(/\r?\n/);
 const chapters = [];
 const re = /^\s*((?:\d{1,2}:)?\d{1,2}:\d{2})\s+[-–—:]?\s*(.+?)\s*$/;
 for (const line of lines) {
  const m = re.exec(line);
  if (m && m[2]) chapters.push({ time: m[1], title: m[2].slice(0, 160) });
  if (chapters.length >= 60) break;
 }
 return chapters;
}

export function selectCaptionTrack(tracks, preferredLang) {
 if (!Array.isArray(tracks) || !tracks.length) return null;
 const usable = tracks.filter(t => typeof t?.baseUrl === 'string' && isAllowedCaptionUrl(t.baseUrl));
 if (!usable.length) return null;
 const pick = code => {
  const norm = String(code ?? '').toLowerCase();
  return usable.find(t => t.languageCode?.toLowerCase() === norm && t.kind !== 'asr')
   ?? usable.find(t => t.languageCode?.toLowerCase() === norm)
   ?? usable.find(t => t.languageCode?.toLowerCase().startsWith(norm + '-') && t.kind !== 'asr')
   ?? usable.find(t => t.languageCode?.toLowerCase().startsWith(norm + '-'));
 };
 if (preferredLang) {
  const exact = pick(preferredLang);
  if (exact) return exact;
 }
 return pick('ja') ?? pick('en') ?? usable.find(t => t.kind !== 'asr') ?? usable[0];
}

function isAllowedCaptionUrl(raw) {
 try {
  const u = new URL(raw);
  return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
   (u.hostname === 'youtube.com' || u.hostname.endsWith('.youtube.com'));
 } catch { return false; }
}

async function bounded(fetchImpl, url, opt, cap, signal) {
 const response = await fetchImpl(url, { ...opt, credentials: 'omit', redirect: 'error', signal });
 if (!response.ok) throw Error(response.status === 429 ? 'RATE_LIMITED' : response.status === 401 || response.status === 403 ? 'ACCESS_DENIED' : 'HTTP_' + response.status);
 if (!response.body?.getReader) {
  const txtBody = await response.text();
  if (Buffer.byteLength(txtBody, 'utf8') > cap) throw Error('RESPONSE_LIMIT');
  return txtBody;
 }
 const reader = response.body.getReader(), parts = [];
 let length = 0;
 try {
  for (;;) {
   const r = await reader.read();
   if (r.done) break;
   length += r.value.byteLength;
   if (length > cap) throw Error('RESPONSE_LIMIT');
   parts.push(r.value);
  }
 } finally {
  await reader.cancel().catch(() => {});
  reader.releaseLock();
 }
 const bytes = new Uint8Array(length);
 let pos = 0;
 for (const part of parts) { bytes.set(part, pos); pos += part.byteLength; }
 return new TextDecoder().decode(bytes);
}

export async function fetchYouTubeCaptions(vid, apiKey, options = {}) {
 if (!VID.test(vid ?? '')) return { status: 'invalid_video_id', language: null, kind: null, tracks: [], text: '', segmentCount: 0 };
 const fetchImpl = options.fetchImpl ?? fetch;
 const signal = options.signal ?? AbortSignal.timeout(12000);
 const timestamps = options.timestamps !== false;
 const preferredLang = typeof options.lang === 'string' && options.lang.trim() ? options.lang.trim() : null;
 const headers = { 'Accept-Language': 'ja-JP,ja;q=0.9,en;q=0.8', 'User-Agent': UA };
 let tracks = [];
 try {
  const endpoint = apiKey ? `${PLAYER}&key=${encodeURIComponent(apiKey)}` : PLAYER;
  const rawPlayer = await bounded(fetchImpl, endpoint, {
   method: 'POST',
   headers: { ...headers, 'Content-Type': 'application/json' },
   body: JSON.stringify({ videoId: vid, context: { client: ANDROID_CLIENT } })
  }, 4 * 1024 * 1024, signal);
  const player = JSON.parse(rawPlayer);
  tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
 } catch (e) {
  return {
   status: signal.aborted ? 'timeout' : e.message === 'RATE_LIMITED' ? 'rate_limited' : e.message === 'ACCESS_DENIED' ? 'access_denied' : 'unavailable',
   language: null,
   kind: null,
   tracks: [],
   text: '',
   segmentCount: 0
  };
 }
 const trackMeta = tracks.map(t => ({
  lang: String(t.languageCode ?? '').slice(0, 20),
  kind: t.kind === 'asr' ? 'asr' : 'manual',
  name: txt(t.name).slice(0, 80)
 }));
 const chosen = selectCaptionTrack(tracks, preferredLang);
 if (!chosen) return { status: 'no_tracks', language: null, kind: null, tracks: trackMeta, text: '', segmentCount: 0 };
 try {
  const rawTrack = await bounded(fetchImpl, chosen.baseUrl, { method: 'GET', headers }, 4 * 1024 * 1024, signal);
  const parsed = parseTimedText(rawTrack, timestamps);
  if (!parsed.text) return { status: 'empty', language: chosen.languageCode ?? null, kind: chosen.kind === 'asr' ? 'asr' : 'manual', tracks: trackMeta, text: '', segmentCount: 0 };
  return {
   status: 'ok',
   language: chosen.languageCode ?? null,
   kind: chosen.kind === 'asr' ? 'asr' : 'manual',
   tracks: trackMeta,
   text: parsed.text,
   segmentCount: parsed.segmentCount
  };
 } catch (e) {
  return {
   status: signal.aborted ? 'timeout' : e.message === 'RATE_LIMITED' ? 'rate_limited' : e.message === 'ACCESS_DENIED' ? 'access_denied' : 'unavailable',
   language: chosen.languageCode ?? null,
   kind: chosen.kind === 'asr' ? 'asr' : 'manual',
   tracks: trackMeta,
   text: '',
   segmentCount: 0
  };
 }
}

const bundleCache = new Map();
const ytCacheStats = { hits: 0, sharedHits: 0, misses: 0 };
export function youtubeCacheStatus() { return { entries: bundleCache.size, maxEntries: CACHE_MAX, ttlMs: CACHE_TTL_MS, ...ytCacheStats }; }
function cacheKey(vid, lang, timestamps, includeCaptions, includeComments) {
 return `${vid}|${lang ?? ''}|${timestamps ? 1 : 0}|${includeCaptions ? 1 : 0}|${includeComments ? 1 : 0}`;
}

export async function fetchYouTubePublic(url, extract, dependencies = {}) {
 const vid = youtubeVideoId(url);
 if (!vid) return null;
 const lang = typeof dependencies.lang === 'string' && dependencies.lang.trim() ? dependencies.lang.trim() : null;
 const timestamps = dependencies.timestamps !== false;
 const includeCaptions = dependencies.includeCaptions !== false;
 const includeComments = dependencies.includeComments !== false;
 const useCache = !dependencies.fetchImpl && !dependencies.bypassCache;
 const key = cacheKey(vid, lang, timestamps, includeCaptions, includeComments);
 const now = Date.now();
 if (useCache) {
  const prior = bundleCache.get(key);
  if (prior && prior.until > now) { ytCacheStats.hits++; return prior.promise; }
  // Reuse an already-fetched superset bundle (e.g. web_fetch -> get_yt_captions)
  if (!includeComments && includeCaptions) {
   const superset = bundleCache.get(cacheKey(vid, lang, timestamps, true, true));
   if (superset && superset.until > now) { ytCacheStats.sharedHits++; return superset.promise; }
  }
  if (!includeCaptions && includeComments) {
   const superset = bundleCache.get(cacheKey(vid, lang, timestamps, true, true));
   if (superset && superset.until > now) { ytCacheStats.sharedHits++; return superset.promise; }
  }
  // When lang is omitted, reuse any fresh ja/en bundle if it already satisfies caption+comment request
  if (lang === null && includeCaptions) {
   for (const [k, entry] of bundleCache.entries()) {
    if (entry.until > now && k.startsWith(`${vid}|`) && k.endsWith(`|${timestamps ? 1 : 0}|1|1`) && (includeComments === false || k.endsWith('|1|1'))) {
     if (k !== key) { ytCacheStats.sharedHits++; return entry.promise; }
    }
   }
  }
  // Also reuse a fresh auto-language superset bundle when caller asks for a specific lang that matched it
  if (lang !== null && includeCaptions) {
   const autoSup = bundleCache.get(cacheKey(vid, null, timestamps, true, true));
   if (autoSup && autoSup.until > now && autoSup.resolvedLang && autoSup.resolvedLang.toLowerCase() === lang.toLowerCase()) {
    ytCacheStats.sharedHits++;
    return autoSup.promise;
   }
  }
  ytCacheStats.misses++;
 }
 const job = _fetchYouTubePublicUncached(vid, extract, { ...dependencies, lang, timestamps, includeCaptions, includeComments });
 if (useCache) {
  if (bundleCache.size >= CACHE_MAX) bundleCache.delete(bundleCache.keys().next().value);
  const rec = { until: now + CACHE_TTL_MS, promise: job, resolvedLang: null };
  bundleCache.set(key, rec);
  job.then(r => { if (r?.captionLanguage) rec.resolvedLang = r.captionLanguage; }).catch(() => { if (bundleCache.get(key)?.promise === job) bundleCache.delete(key); });
 }
 return job;
}

async function _fetchYouTubePublicUncached(vid, extract, dependencies) {
 const start = Date.now();
 const fetchImpl = dependencies.fetchImpl ?? fetch;
 const signal = dependencies.signal ?? AbortSignal.timeout(dependencies.timeoutMs ?? 15000);
 const maxChars = Number.isInteger(dependencies.maxChars) ? Math.max(2000, Math.min(48000, dependencies.maxChars)) : 24000;
 const canonical = WATCH + vid;
 const headers = { 'Accept-Language': 'ja-JP,ja;q=0.9,en;q=0.8', 'User-Agent': UA };
 let h;
 try {
  h = await bounded(fetchImpl, canonical, { method: 'GET', headers }, 8 * 1024 * 1024, signal);
 } catch (e) {
  throw Error('YOUTUBE_WATCH_' + (signal.aborted ? 'TIMEOUT' : e.message));
 }
 const data = embedded(h, 'ytInitialData'), player = embedded(h, 'ytInitialPlayerResponse');
 if (!Object.keys(data).length) throw Error('YOUTUBE_WATCH_DATA_UNAVAILABLE');
 const v = player.videoDetails ?? {}, status = player.playabilityStatus?.status ?? null, token = commentToken(data);
 if (['AGE_CHECK_REQUIRED', 'CONTENT_CHECK_REQUIRED'].includes(status) || (status === 'LOGIN_REQUIRED' && !token)) throw Error('YOUTUBE_ACCESS_DENIED');
 const video = {
  id: vid,
  url: canonical,
  title: v.title ?? '',
  author: v.author ?? '',
  channelId: v.channelId ?? '',
  description: v.shortDescription ?? '',
  playbackStatus: status,
  durationSeconds: Number.isFinite(Number(v.lengthSeconds)) ? Number(v.lengthSeconds) : null,
  views: v.viewCount ?? null,
  publishedText: null,
  storyboardUrl: extractStoryboardUrl(player)
 };
 for (const x of walk(data)) {
  const p = x.videoPrimaryInfoRenderer, o = x.videoOwnerRenderer, s = x.videoSecondaryInfoRenderer;
  if (p) {
   video.title ||= txt(p.title);
   video.views ??= p.viewCount?.videoViewCountRenderer?.originalViewCount ?? null;
   video.publishedText = txt(p.dateText) || video.publishedText;
  }
  if (o) {
   video.author ||= txt(o.title);
   video.channelId ||= o.navigationEndpoint?.browseEndpoint?.browseId ?? '';
  }
  if (s) video.description ||= txt(s.attributedDescription ?? s.description);
 }
 if (!video.title) throw Error('YOUTUBE_METADATA_UNAVAILABLE');
 const chapters = extractChapters(video.description);
 const version = h.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/)?.[1];
 const apiKey = h.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/)?.[1] ?? null;

 const commentsPromise = (dependencies.includeComments && token && version)
  ? bounded(fetchImpl, NEXT, {
     method: 'POST',
     headers: { ...headers, 'Content-Type': 'application/json' },
     body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: version, hl: 'ja', gl: 'JP' } }, continuation: token })
    }, 4 * 1024 * 1024, signal)
     .then(raw => {
      const comments = parseTopComments(JSON.parse(raw), vid, 20);
      return { comments, status: comments.length ? 'ok' : 'empty_or_unavailable' };
     })
     .catch(e => ({
      comments: [],
      status: signal.aborted ? 'timeout' : e.message === 'RATE_LIMITED' ? 'rate_limited' : e.message === 'ACCESS_DENIED' ? 'access_denied' : 'unavailable'
     }))
  : Promise.resolve({ comments: [], status: dependencies.includeComments ? 'continuation_missing' : 'skipped' });

 const captionsPromise = dependencies.includeCaptions
  ? fetchYouTubeCaptions(vid, apiKey, { fetchImpl, signal, lang: dependencies.lang, timestamps: dependencies.timestamps })
  : Promise.resolve({ status: 'skipped', language: null, kind: null, tracks: [], text: '', segmentCount: 0 });

 const [commentRes, captionRes] = await Promise.all([commentsPromise, captionsPromise]);
 const comments = commentRes.comments;
 const commentStatus = commentRes.status;
 const durationLabel = formatDuration(video.durationSeconds);

 const metaLines = [
  video.title,
  'Channel: ' + video.author + (video.channelId ? ' (' + video.channelId + ')' : ''),
  ...(durationLabel ? ['Duration: ' + durationLabel + ' (' + video.durationSeconds + 's)'] : []),
  ...(video.views ? ['Views: ' + video.views] : []),
  ...(video.publishedText ? ['Published: ' + video.publishedText] : []),
  ...(video.storyboardUrl ? ['Storyboard: ' + video.storyboardUrl] : []),
  ...(dependencies.includeCaptions ? ['Captions: ' + captionRes.status + (captionRes.language ? ' (' + captionRes.language + '/' + captionRes.kind + ', ' + captionRes.segmentCount + ' segments)' : '') + (captionRes.tracks.length ? ' | tracks: ' + captionRes.tracks.map(t => t.lang + ':' + t.kind).join(', ') : '')] : []),
  'Public top comments: ' + commentStatus + ' (' + comments.length + '; first page only)'
 ];

 const commentLines = [];
 for (const c of comments) {
  commentLines.push('[' + c.rank + '] ' + (c.pinned ? 'PINNED ' : '') + (c.creator ? 'CREATOR ' : '') + c.author + ' | ' + c.publishedText, c.text, c.url);
 }

 const chapterLines = chapters.length ? ['Chapters', ...chapters.map(c => `${c.time} ${c.title}`)] : [];

 // web_fetch format: metadata -> top comments (preserves compatibility) -> chapters -> description -> transcript
 const webText = [
  ...metaLines,
  ...commentLines,
  ...chapterLines,
  'Description',
  video.description,
  ...(captionRes.text ? ['Transcript (' + captionRes.language + '/' + captionRes.kind + ')', captionRes.text] : [])
 ].join('\n');

 // efficient_read format: metadata -> chapters -> description -> transcript -> top comments
 // Ensures even smaller maxChars budgets prioritize actual video content.
 const efficientText = [
  ...metaLines,
  ...chapterLines,
  'Description',
  video.description,
  ...(captionRes.text ? ['Transcript (' + captionRes.language + '/' + captionRes.kind + ')', captionRes.text] : []),
  ...(commentLines.length ? ['Top Comments', ...commentLines] : [])
 ].join('\n');

 const content = webText.slice(0, maxChars);
 return {
  success: true,
  url: canonical,
  video,
  chapters,
  storyboardUrl: video.storyboardUrl,
  content,
  efficientText,
  truncated: webText.length > content.length,
  originalLength: webText.length,
  duration: Date.now() - start,
  backend: 'youtube_public_watch',
  captionStatus: captionRes.status,
  captionLanguage: captionRes.language,
  captionKind: captionRes.kind,
  captionTracks: captionRes.tracks,
  transcript: captionRes.text,
  transcriptSegments: captionRes.segmentCount,
  commentStatus,
  commentCount: comments.length,
  comments,
  commentComplete: false,
  partial: commentStatus !== 'ok' || (dependencies.includeCaptions && captionRes.status !== 'ok'),
  hint: extract ? 'Look for: ' + extract : undefined
 };
}

export async function tryPublicYouTube(name, args, deps = {}) {
 if (String(name).toLowerCase().replace(/[-\s]/g, '_') !== 'web_fetch' || args?.pageStateFormat || !youtubeVideoId(args?.url)) return null;
 try {
  const r = await fetchYouTubePublic(args.url, args.extract, deps);
  return {
   content: [{
    type: 'text',
    text: 'Fetched ' + r.url + '\n\n' + r.content + '\n\n[YouTube public captions: ' + r.captionStatus + (r.captionLanguage ? '/' + r.captionLanguage : '') + '; segments: ' + r.transcriptSegments + '; YouTube public comments: ' + r.commentStatus + '; returned ' + r.commentCount + '; first top page only; text truncated: ' + r.truncated + ']'
   }],
   isError: false
  };
 } catch (e) {
  return {
   content: [{ type: 'text', text: 'YouTube public fetch failed: ' + String(e.message).slice(0, 180) + '; no automatic authenticated replay.' }],
   isError: true
  };
 }
}

export async function tryPublicYouTubeCaptions(url, args = {}, deps = {}) {
 const vid = youtubeVideoId(url);
 if (!vid) return null;
 const lang = typeof args.lang === 'string' && args.lang.trim() ? args.lang.trim() : null;
 const timestamps = args.timestamps === true;
 try {
  const r = await fetchYouTubePublic(url, undefined, { ...deps, lang, timestamps, includeCaptions: true, includeComments: false });
  if (r.captionStatus === 'ok' && r.transcript) {
   const header = [
    r.video.title,
    'URL: ' + r.url,
    'Channel: ' + r.video.author + (r.video.durationSeconds ? ' | Duration: ' + formatDuration(r.video.durationSeconds) : ''),
    'Language: ' + r.captionLanguage + ' (' + r.captionKind + ', ' + r.transcriptSegments + ' segments) | Backend: youtube_public_innertube',
    ...(r.captionTracks.length ? ['Available tracks: ' + r.captionTracks.map(t => t.lang + ':' + t.kind).join(', ')] : []),
    ...(r.storyboardUrl ? ['Storyboard: ' + r.storyboardUrl] : []),
    '---'
   ].join('\n');
   const text = (header + '\n' + r.transcript).slice(0, 40000);
   return { content: [{ type: 'text', text }], isError: false };
  }
  return {
   content: [{ type: 'text', text: JSON.stringify({ ok: false, url: r.url, videoId: vid, captionStatus: r.captionStatus, tracks: r.captionTracks, backend: 'youtube_public_innertube' }) }],
   isError: true
  };
 } catch (e) {
  return {
   content: [{ type: 'text', text: 'YouTube public captions failed: ' + String(e.message).slice(0, 180) }],
   isError: true
  };
 }
}

const snapshots = new Map();
async function snapshotComments(url) {
 const id = youtubeVideoId(url);
 if (!id) return null;
 const now = Date.now(), prior = snapshots.get(id);
 if (prior && prior.until > now) return prior.promise;
 if (snapshots.size >= 32) snapshots.delete(snapshots.keys().next().value);
 const promise = fetchYouTubePublic(url, undefined, { includeCaptions: false }).catch(e => ({ success: false, commentStatus: 'unavailable', error: String(e.message).slice(0, 180) }));
 snapshots.set(id, { until: now + 120000, promise });
 return promise;
}

export async function appendYouTubeSnapshot(name, args, result) {
 const n = String(name).toLowerCase().replace(/[-\s]/g, '_');
 if (!result || result.isError || !Array.isArray(result.content) || args?.scopeSelector || args?.changedOnly) return result;
 const texts = result.content.filter(x => x.type === 'text').map(x => x.text).join('\n');
 let url = null;
 if (n === 'take_snapshot' && (!args?.format || args.format === 'markdown' || args.format === 'ai')) {
  const match = texts.match(/# Markdown Snapshot:[^\r\n]*\r?\nURL:\s*(https?:\/\/[^\s]+)/);
  url = match?.[1] ?? null;
 } else if ((n === 'new_page' || n === 'navigate_page') && args?.pageStateFormat === 'markdown' && youtubeVideoId(args.url)) {
  const id = youtubeVideoId(args.url);
  const urls = [...texts.matchAll(/^URL:\s*(https?:\/\/[^\s]+)/gm)];
  if (urls.some(m => youtubeVideoId(m[1]) === id)) url = args.url;
 }
 if (!youtubeVideoId(url) || texts.includes('Public top comments:')) return result;
 const read = await snapshotComments(url);
 if (!read) return result;
 const extra = read.success
  ? '\n\n## YouTube public top comments (separate public-page read)\n' + read.content + '\n[First top page only; comment status: ' + read.commentStatus + '; returned ' + read.commentCount + ']'
  : '\n\n[YouTube public comments unavailable: ' + read.error + ']';
 return { ...result, content: [...result.content, { type: 'text', text: extra }] };
}
