/**
 * Vibe Browser Web Archive Suite (Levels 1–4)
 * - Level 1: Multi-provider HTTP/API archive discovery, raw replay & WARC byte-range read, O(n log n) diff
 * - Level 2: Real-browser escalation for JS-heavy replays (with strict CAPTCHA/challenge clean-stop)
 * - Level 3: Local MHTML archive indexer, BM25 full-text search, reader & diff
 * - Level 4: Wayback Save Page Now 2 (SPN2) via optional Internet Archive S3 keys
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { publicUrl, publicIPv4, publicResearch } from './research-public.bundle.mjs';
import { evidenceExcerpt, queryTerms } from './evidence-excerpt.mjs';
import { STORE as MHTML_STORE, decompress as decompressMhtml } from './mhtml-archive.mjs';
import { runPublicArchive } from './mhtml-public-local.mjs';
import { diffArchivedTexts } from './archive-diff.mjs';

const gunzipAsync = promisify(zlib.gunzip);
const DEFAULT_SECRETS_FILE = path.join(os.homedir(), '.config', 'vibe-browser', 'research-providers.json');
const INDEX_FILENAME = 'archive-index.v1.json';
const USER_AGENT = 'VibeBrowser-Archive-MCP/1.0 (+local-research)';
const MAX_DOWNLOAD_BYTES = 6 * 1024 * 1024;
const MAX_LOCAL_READ_CHARS = 500_000;

const ALL_PROVIDERS = ['arquivo', 'wayback', 'commoncrawl', 'megalodon', 'ghostarchive'];
const FAST_PROVIDERS = ['arquivo', 'wayback'];
const AUTO_PROVIDERS = ['arquivo', 'wayback', 'commoncrawl'];

// ---------------------------------------------------------------------------
// Telemetry, Bounded LRU Caches, Per-Provider Concurrency Gates & Cooldowns
// ---------------------------------------------------------------------------
const stats = {
  lookups: 0,
  lookupCacheHits: 0,
  reads: 0,
  readCacheHits: 0,
  browserEscalations: 0,
  challengeStops: 0,
  diffs: 0,
  autoFallbacks: 0,
  autoFallbackHits: 0,
  localOps: 0,
  spnSaves: 0,
  providers: Object.fromEntries(ALL_PROVIDERS.map(p => [p, { calls: 0, ok: 0, errors: 0, cooldownHits: 0, lastLatencyMs: 0, lastError: null }]))
};

class LruCache {
  constructor(maxEntries, maxBytes, ttlMs) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.ttlMs = ttlMs;
    this.map = new Map();
    this.bytes = 0;
  }
  get(key) {
    const e = this.map.get(key);
    if (!e) return null;
    if (Date.now() - e.at > this.ttlMs) {
      this.delete(key);
      return null;
    }
    this.map.delete(key);
    this.map.set(key, e);
    return e.value;
  }
  set(key, value, sizeBytes) {
    this.delete(key);
    const sz = Math.max(1, sizeBytes || 1);
    while (this.map.size >= this.maxEntries || (this.bytes + sz > this.maxBytes && this.map.size > 0)) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
    this.map.set(key, { value, size: sz, at: Date.now() });
    this.bytes += sz;
  }
  delete(key) {
    const e = this.map.get(key);
    if (!e) return;
    this.bytes -= e.size;
    this.map.delete(key);
  }
  status() {
    return { entries: this.map.size, bytes: this.bytes, maxEntries: this.maxEntries, maxBytes: this.maxBytes, ttlMs: this.ttlMs };
  }
}

const lookupCache = new LruCache(128, 4 * 1024 * 1024, 10 * 60 * 1000);
const readCache = new LruCache(48, 16 * 1024 * 1024, 15 * 60 * 1000);
let ccCollectionsCache = { at: 0, items: null };

class ConcurrencyGate {
  constructor(limit) {
    this.limit = limit;
    this.active = 0;
    this.queue = [];
  }
  async run(fn) {
    if (this.active >= this.limit) {
      await new Promise(resolve => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

const providerGates = {
  arquivo: new ConcurrencyGate(3),
  wayback: new ConcurrencyGate(2),
  commoncrawl: new ConcurrencyGate(2),
  megalodon: new ConcurrencyGate(1),
  ghostarchive: new ConcurrencyGate(1)
};
const providerCooldownUntil = new Map();
const replayCooldownUntil = new Map();
const COOLDOWN_MS = { arquivo: 25_000, wayback: 45_000, commoncrawl: 60_000, megalodon: 60_000, ghostarchive: 60_000 };

function inCooldown(provider) {
  const until = providerCooldownUntil.get(provider) || 0;
  return Date.now() < until ? until - Date.now() : 0;
}
function tripCooldown(provider, reason) {
  const ms = COOLDOWN_MS[provider] || 45_000;
  providerCooldownUntil.set(provider, Date.now() + ms);
  if (stats.providers[provider]) stats.providers[provider].lastError = String(reason || 'cooldown').slice(0, 120);
}
function inReplayCooldown(provider) {
  const until = replayCooldownUntil.get(provider) || 0;
  return Date.now() < until ? until - Date.now() : 0;
}
function tripReplayCooldown(provider, reason) {
  const ms = COOLDOWN_MS[provider] || 45_000;
  replayCooldownUntil.set(provider, Date.now() + ms);
  if (stats.providers[provider]) stats.providers[provider].lastError = String(reason || 'replay_cooldown').slice(0, 120);
}

// ---------------------------------------------------------------------------
// Security: Strict Public URL + DNS Check & CAPTCHA/Challenge Detector
// ---------------------------------------------------------------------------
function isPrivateIpv6(ip) {
  const s = String(ip || '').toLowerCase();
  return (
    s === '::1' ||
    s === '::' ||
    s.startsWith('fc') ||
    s.startsWith('fd') ||
    /^fe[89ab][0-9a-f]:/.test(s) ||
    s.startsWith('::ffff:127.') ||
    s.startsWith('::ffff:10.') ||
    s.startsWith('::ffff:0.') ||
    s.startsWith('::ffff:169.254.') ||
    s.startsWith('::ffff:192.168.') ||
    /^::ffff:100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(s) ||
    /^::ffff:172\.(1[6-9]|2\d|3[01])\./.test(s)
  );
}

async function assertPublicHost(rawUrl) {
  if (!publicUrl(rawUrl)) throw Error('Only explicit public HTTP(S) URLs are allowed');
  const host = new URL(rawUrl).hostname;
  const addrs = await Promise.race([
    dnsLookup(host, { all: true }),
    new Promise((_, rej) => setTimeout(() => rej(Error('DNS_TIMEOUT')), 3000))
  ]);
  if (!addrs.length) throw Error('DNS_EMPTY');
  for (const a of addrs) {
    if (a.family === 4 && !publicIPv4(a.address)) throw Error('DNS_PRIVATE_IPV4_DENIED');
    if (a.family === 6 && isPrivateIpv6(a.address)) throw Error('DNS_PRIVATE_IPV6_DENIED');
  }
}

export function detectChallenge(html, status = 200, url = '') {
  const s = String(html || '').slice(0, 40000);
  const u = String(url || '');
  if (/\/sorry\/index\b/i.test(u)) return 'GOOGLE_SORRY_CAPTCHA';
  if (/cf-turnstile|challenges\.cloudflare\.com\/turnstile|cf_chl_opt|Checking your browser before accessing/i.test(s)) return 'CLOUDFLARE_CHALLENGE';
  if (/g-recaptcha|h-captcha|arkoselabs|funcaptcha/i.test(s) && s.length < 25000 && !/<article\b/i.test(s)) return 'INTERACTIVE_CAPTCHA';
  if (/archive\.(?:today|is|ph|li|vn|fo|md)/i.test(u) && /one more step|complete the security check|captcha/i.test(s)) return 'ARCHIVE_TODAY_CAPTCHA';
  if ((status === 403 || status === 503) && /just a moment|attention required|verify you are human|access denied/i.test(s)) return 'WAF_CHALLENGE';
  return null;
}

// ---------------------------------------------------------------------------
// Timestamp Helpers & Text Extraction / Slicing
// ---------------------------------------------------------------------------
function normalizeTargetTimestamp(target) {
  if (!target) return null;
  const digits = String(target).replace(/[^0-9]/g, '');
  if (digits.length < 4) return null;
  const y = digits.slice(0, 4);
  const mo = (digits.slice(4, 6) || '07').padStart(2, '0');
  const d = (digits.slice(6, 8) || '01').padStart(2, '0');
  const h = (digits.slice(8, 10) || '12').padStart(2, '0');
  const mi = (digits.slice(10, 12) || '00').padStart(2, '0');
  const s = (digits.slice(12, 14) || '00').padStart(2, '0');
  return `${y}${mo}${d}${h}${mi}${s}`;
}

function tsToIso(ts) {
  const d = String(ts || '').replace(/[^0-9]/g, '');
  if (d.length < 8) return null;
  const y = d.slice(0, 4), mo = d.slice(4, 6), day = d.slice(6, 8);
  const h = d.slice(8, 10) || '00', mi = d.slice(10, 12) || '00', s = d.slice(12, 14) || '00';
  return `${y}-${mo}-${day}T${h}:${mi}:${s}Z`;
}

function tsEpochMs(ts) {
  const iso = tsToIso(ts);
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    });
}

function extractCleanHtml(html) {
  let raw = String(html || '');
  // Strip Wayback Machine toolbar & injected wombat header blocks
  raw = raw.replace(/<!--\s*BEGIN WAYBACK TOOLBAR INSERT\s*-->[\s\S]*?<!--\s*END WAYBACK TOOLBAR INSERT\s*-->/gi, '');
  raw = raw.replace(/<!--\s*FILE ARCHIVED ON[\s\S]*?-->/gi, '');
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim()).slice(0, 300) : '';
  const descMatch = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,500})["']/i.exec(raw) || /<meta[^>]+content=["']([^"']{1,500})["'][^>]+name=["']description["']/i.exec(raw);
  const description = descMatch ? decodeHtmlEntities(descMatch[1].trim()) : '';

  // Prefer <main> or <article> when rich, otherwise full <body>
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(raw);
  let body = bodyMatch ? bodyMatch[1] : raw;
  const stripNoise = s => s
    .replace(/<(script|style|noscript|svg|template|iframe|canvas)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|h[1-6]|li|tr|blockquote|pre|br|hr|header|footer)>/gi, '\n')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<h([1-6])[^>]*>/gi, (_, lvl) => '\n' + '#'.repeat(Number(lvl)) + ' ')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<t[dh][^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ');

  const toText = s => decodeHtmlEntities(stripNoise(s))
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  let fullText = toText(body);
  // Check if <article> or <main> gives cleaner primary text
  const mainMatch = /<(?:article|main)[^>]*>([\s\S]*?)<\/(?:article|main)>/i.exec(body);
  let primaryText = mainMatch ? toText(mainMatch[1]) : '';
  if (primaryText.length >= 250 && primaryText.length >= fullText.length * 0.35) {
    return { title, description, text: primaryText, fullText };
  }
  return { title, description, text: fullText, fullText };
}

function sliceExtractedText(source, opts = {}) {
  const src = String(source || '');
  const maxChars = Math.max(256, Math.min(24000, Number(opts.maxChars) || 8000));
  const offset = Math.max(0, Math.min(MAX_LOCAL_READ_CHARS, Number(opts.offset) || 0));
  const query = typeof opts.query === 'string' && opts.query.trim() ? opts.query.trim() : '';
  const mode = opts.matchMode || (offset > 0 ? 'slice' : (query ? 'excerpt' : 'slice'));

  if (mode === 'excerpt' && query && src.length > maxChars) {
    const ev = evidenceExcerpt(src, [], query, maxChars);
    if (ev?.text && ev.coverage?.matched > 0) {
      return {
        text: ev.text,
        mode: 'excerpt',
        offset: 0,
        returnedChars: ev.text.length,
        sourceChars: src.length,
        truncated: ev.text.length < src.length,
        nextOffset: null,
        bm25: { matched: ev.coverage.matched, terms: ev.coverage.terms, passages: ev.coverage.passages }
      };
    }
  }

  let start = offset;
  let sectionMatched = false;
  if (mode === 'section' && query) {
    const low = src.toLowerCase();
    const terms = [query.toLowerCase(), ...queryTerms(query)];
    let bestPos = -1;
    for (const t of terms) {
      const idx = low.indexOf(t, offset);
      if (idx >= 0) { bestPos = idx; sectionMatched = true; break; }
    }
    if (bestPos >= 0) {
      const head = src.slice(Math.max(0, bestPos - 400), bestPos);
      const br = Math.max(head.lastIndexOf('\n#'), head.lastIndexOf('\n\n'));
      start = Math.max(0, bestPos - 400) + (br >= 0 ? br + 1 : 0);
    }
  }
  let end = Math.min(src.length, start + maxChars);
  if (start > 0 && /[\uDC00-\uDFFF]/.test(src[start])) start++;
  if (end < src.length && /[\uD800-\uDBFF]/.test(src[end - 1])) end--;
  const chunk = src.slice(start, end);
  const hasMore = end < src.length;
  return {
    text: chunk,
    mode,
    offset: start,
    returnedChars: chunk.length,
    sourceChars: src.length,
    truncated: start > 0 || hasMore,
    hasMore,
    nextOffset: hasMore ? end : null,
    ...(mode === 'section' ? { sectionMatched } : {})
  };
}

async function boundedFetch(url, opts = {}) {
  const timeoutMs = opts.timeoutMs || 8000;
  const maxBytes = opts.maxBytes || MAX_DOWNLOAD_BYTES;
  const maxRedirects = 5;
  const deadline = Date.now() + timeoutMs;
  const headers = { 'User-Agent': USER_AGENT, ...opts.headers };
  let curUrl = url;
  let method = opts.method || 'GET';
  let body = opts.body;
  let res = null;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const remaining = Math.max(500, deadline - Date.now());
    res = await fetch(curUrl, {
      method,
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(remaining)
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) break;
      if (hop === maxRedirects) throw Error('TOO_MANY_REDIRECTS');
      res.body?.cancel?.().catch(() => {});
      const nextUrl = new URL(loc, curUrl).href;
      await assertPublicHost(nextUrl);
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      curUrl = nextUrl;
      continue;
    }
    break;
  }
  const contentType = res.headers.get('content-type') || '';
  if (!res.body) {
    return { status: res.status, ok: res.ok, url: curUrl, contentType, buffer: Buffer.alloc(0) };
  }
  const chunks = [];
  let total = 0;
  const reader = res.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        const keep = value.subarray(0, Math.max(0, value.byteLength - (total - maxBytes)));
        if (keep.byteLength) chunks.push(Buffer.from(keep));
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return { status: res.status, ok: res.ok, url: curUrl, contentType, buffer: Buffer.concat(chunks) };
}

// ---------------------------------------------------------------------------
// Provider Discovery Implementations
// ---------------------------------------------------------------------------
async function lookupArquivo(targetUrl, targetTs, limit) {
  // Prefer Arquivo.pt structured versionHistory API (fast, includes linkToNoFrame & linkToScreenshot)
  const params = new URLSearchParams({
    versionHistory: targetUrl,
    maxItems: String(Math.min(30, Math.max(5, limit * 2)))
  });
  if (targetTs) {
    const year = Number(targetTs.slice(0, 4));
    if (year >= 1996 && year <= 2035) {
      params.set('from', `${year - 2}0101000000`);
      params.set('to', `${year + 2}1231235959`);
    }
  }
  let res = await boundedFetch(`https://arquivo.pt/textsearch?${params.toString()}`, { timeoutMs: 10_000, maxBytes: 1024 * 1024 });
  if (res.status === 429 || res.status >= 500) {
    tripCooldown('arquivo', `HTTP ${res.status}`);
    throw Error(`HTTP ${res.status}`);
  }
  if (!res.ok) return [];
  let data;
  try { data = JSON.parse(res.buffer.toString('utf8')); } catch { return []; }
  let items = Array.isArray(data?.response_items) ? data.response_items : [];
  // If windowed date query returned empty, broaden once without from/to
  if (targetTs && items.length === 0) {
    const broad = new URLSearchParams({ versionHistory: targetUrl, maxItems: String(Math.min(20, Math.max(5, limit))) });
    res = await boundedFetch(`https://arquivo.pt/textsearch?${broad.toString()}`, { timeoutMs: 10_000, maxBytes: 1024 * 1024 });
    if (res.ok) {
      try { items = JSON.parse(res.buffer.toString('utf8'))?.response_items || []; } catch {}
    }
  }
  const rows = [];
  for (const r of items) {
    const code = Number(r.statusCode || 200);
    if (code >= 400) continue;
    const ts = String(r.tstamp || '');
    if (!/^\d{14}$/.test(ts)) continue;
    const orig = r.originalURL || targetUrl;
    rows.push({
      provider: 'arquivo',
      timestamp: ts,
      isoDate: tsToIso(ts),
      statusCode: code,
      mimeType: r.mimeType || 'text/html',
      digest: r.digest || null,
      title: r.title || undefined,
      originalUrl: orig,
      replayUrl: r.linkToArchive || `https://arquivo.pt/wayback/${ts}/${orig}`,
      rawUrl: r.linkToNoFrame || `https://arquivo.pt/noFrame/replay/${ts}/${orig}`,
      screenshotUrl: r.linkToScreenshot || undefined
    });
  }
  // Dead-link rescue: if textsearch returned only 404/410 captures (long-dead page),
  // query Arquivo CDX with filter=status:200 to locate historical pre-death captures!
  if (rows.length === 0) {
    const cdxParams = new URLSearchParams({
      url: targetUrl,
      filter: 'status:200',
      output: 'json',
      limit: String(Math.min(20, Math.max(5, limit)))
    });
    if (targetTs) {
      const year = Number(targetTs.slice(0, 4));
      if (year >= 1996 && year <= 2035) {
        cdxParams.set('from', `${year - 2}0101000000`);
        cdxParams.set('to', `${year + 2}1231235959`);
      }
    }
    try {
      const cdxRes = await boundedFetch(`https://arquivo.pt/wayback/cdx?${cdxParams.toString()}`, { timeoutMs: 8000, maxBytes: 512 * 1024 });
      if (cdxRes.ok) {
        for (const line of cdxRes.buffer.toString('utf8').trim().split(/\r?\n/)) {
          if (!line.startsWith('{')) continue;
          try {
            const r = JSON.parse(line);
            const ts = String(r.timestamp || '');
            if (!/^\d{14}$/.test(ts)) continue;
            const orig = r.url || targetUrl;
            rows.push({
              provider: 'arquivo',
              timestamp: ts,
              isoDate: tsToIso(ts),
              statusCode: Number(r.status) || 200,
              mimeType: r.mime || 'text/html',
              digest: r.digest || null,
              originalUrl: orig,
              replayUrl: `https://arquivo.pt/wayback/${ts}/${orig}`,
              rawUrl: `https://arquivo.pt/noFrame/replay/${ts}/${orig}`
            });
          } catch {}
        }
      }
    } catch {}
  }
  return rows;
}

async function lookupWayback(targetUrl, targetTs, limit) {
  const params = new URLSearchParams({
    url: targetUrl,
    output: 'json',
    fl: 'timestamp,original,mimetype,statuscode,digest,length',
    filter: 'statuscode:200',
    collapse: 'digest'
  });
  if (targetTs) {
    const year = Number(targetTs.slice(0, 4));
    if (year >= 1996 && year <= 2035) {
      params.set('from', `${year - 1}0101`);
      params.set('to', `${year + 1}1231`);
    }
    params.set('limit', String(Math.min(40, limit * 2)));
  } else {
    params.set('fastLatest', 'true');
    params.set('limit', String(-Math.min(30, limit * 2)));
  }
  const url = `https://web.archive.org/cdx/search/cdx?${params.toString()}`;
  let res = await boundedFetch(url, { timeoutMs: 9000, maxBytes: 1024 * 1024 });
  if (res.status === 429 || res.status >= 500) {
    tripCooldown('wayback', `HTTP ${res.status}`);
    throw Error(`HTTP ${res.status}`);
  }
  let rows = parseWaybackCdx(res.buffer.toString('utf8'), targetUrl);
  // If windowed target search returned empty, broaden once without from/to
  if (targetTs && rows.length === 0) {
    const broad = new URLSearchParams({
      url: targetUrl,
      output: 'json',
      fl: 'timestamp,original,mimetype,statuscode,digest,length',
      filter: 'statuscode:200',
      collapse: 'digest',
      limit: String(-Math.min(30, limit * 2))
    });
    res = await boundedFetch(`https://web.archive.org/cdx/search/cdx?${broad.toString()}`, { timeoutMs: 9000, maxBytes: 1024 * 1024 });
    if (res.ok) rows = parseWaybackCdx(res.buffer.toString('utf8'), targetUrl);
  }
  return rows;
}

function parseWaybackCdx(text, fallbackUrl) {
  const t = String(text || '').trim();
  if (!t || !t.startsWith('[')) return [];
  let arr;
  try { arr = JSON.parse(t); } catch { return []; }
  if (!Array.isArray(arr) || arr.length < 2) return [];
  const out = [];
  for (let i = 1; i < arr.length; i++) {
    const [ts, orig, mime, code, digest, len] = arr[i];
    if (!/^\d{14}$/.test(String(ts || ''))) continue;
    const u = orig || fallbackUrl;
    out.push({
      provider: 'wayback',
      timestamp: String(ts),
      isoDate: tsToIso(ts),
      statusCode: Number(code) || 200,
      mimeType: mime || 'text/html',
      digest: digest || null,
      length: Number(len) || null,
      originalUrl: u,
      replayUrl: `https://web.archive.org/web/${ts}/${u}`,
      rawUrl: `https://web.archive.org/web/${ts}id_/${u}`
    });
  }
  return out;
}

async function getCommonCrawlCollections() {
  if (ccCollectionsCache.items && Date.now() - ccCollectionsCache.at < 6 * 3600 * 1000) {
    return ccCollectionsCache.items;
  }
  const res = await boundedFetch('https://index.commoncrawl.org/collinfo.json', { timeoutMs: 7000, maxBytes: 512 * 1024 });
  if (!res.ok) throw Error(`CC collinfo HTTP ${res.status}`);
  const items = JSON.parse(res.buffer.toString('utf8'));
  if (!Array.isArray(items) || !items.length) throw Error('CC collinfo empty');
  ccCollectionsCache = { at: Date.now(), items };
  return items;
}

async function lookupCommonCrawl(targetUrl, targetTs, limit) {
  const cols = await getCommonCrawlCollections();
  let selected = cols.slice(0, 2);
  if (targetTs) {
    const targetYear = targetTs.slice(0, 4);
    const matching = cols.filter(c => String(c.id || '').includes(targetYear)).slice(0, 2);
    if (matching.length) selected = matching;
  }
  const out = [];
  let overloaded = false;
  await Promise.all(selected.map(async col => {
    if (!col['cdx-api']) return;
    const u = `${col['cdx-api']}?url=${encodeURIComponent(targetUrl)}&output=json&limit=${Math.min(8, limit)}&filter=status:200`;
    try {
      const res = await boundedFetch(u, { timeoutMs: 5000, maxBytes: 512 * 1024 });
      if (res.status === 429 || res.status === 503 || res.status === 504) {
        overloaded = true;
        return;
      }
      if (!res.ok) return;
      const text = res.buffer.toString('utf8').trim();
      for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith('{')) continue;
        try {
          const r = JSON.parse(line);
          if (!/^\d{14}$/.test(String(r.timestamp || ''))) continue;
          out.push({
            provider: 'commoncrawl',
            collection: col.id,
            timestamp: String(r.timestamp),
            isoDate: tsToIso(r.timestamp),
            statusCode: Number(r.status) || 200,
            mimeType: r.mime || 'text/html',
            digest: r.digest || null,
            originalUrl: r.url || targetUrl,
            replayUrl: `https://data.commoncrawl.org/${r.filename}`,
            rawUrl: `https://data.commoncrawl.org/${r.filename}`,
            warc: { filename: r.filename, offset: Number(r.offset), length: Number(r.length) }
          });
        } catch {}
      }
    } catch {
      overloaded = true;
    }
  }));
  if (out.length === 0 && overloaded) {
    tripCooldown('commoncrawl', 'index_overloaded_or_timeout');
    throw Error('COMMONCRAWL_INDEX_OVERLOADED');
  }
  return out.slice(0, limit);
}

async function lookupMegalodon(targetUrl, _targetTs, limit) {
  const res = await boundedFetch(`https://megalodon.jp/?url=${encodeURIComponent(targetUrl)}`, { timeoutMs: 7000, maxBytes: 512 * 1024 });
  if (res.status === 429 || res.status === 403 || res.status >= 500) {
    tripCooldown('megalodon', `HTTP ${res.status}`);
    throw Error(`HTTP ${res.status}`);
  }
  const html = res.buffer.toString('utf8');
  const chal = detectChallenge(html, res.status, res.url);
  if (chal) throw Error(chal);
  const re = /https?:\/\/megalodon\.jp\/(\d{4})-(\d{2})(\d{2})-(\d{2})(\d{2})-(\d{2})\/[^\s"'<>]+/g;
  const seen = new Set();
  const out = [];
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    const capUrl = m[0].replace(/&amp;/g, '&');
    if (seen.has(capUrl)) continue;
    seen.add(capUrl);
    const ts = `${m[1]}${m[2]}${m[3]}${m[4]}${m[5]}${m[6]}`;
    out.push({
      provider: 'megalodon',
      timestamp: ts,
      isoDate: tsToIso(ts),
      statusCode: 200,
      mimeType: 'text/html',
      originalUrl: targetUrl,
      replayUrl: capUrl,
      rawUrl: capUrl
    });
  }
  return out;
}

async function lookupGhostarchive(targetUrl, _targetTs, limit) {
  const res = await boundedFetch(`https://ghostarchive.org/search?term=${encodeURIComponent(targetUrl)}`, { timeoutMs: 7000, maxBytes: 512 * 1024 });
  if (res.status === 429 || res.status === 403 || res.status >= 500) {
    tripCooldown('ghostarchive', `HTTP ${res.status}`);
    throw Error(`HTTP ${res.status}`);
  }
  const html = res.buffer.toString('utf8');
  const chal = detectChallenge(html, res.status, res.url);
  if (chal) throw Error(chal);
  const re = /href=["'](\/archive\/[A-Za-z0-9_-]+)["']/g;
  const seen = new Set();
  const out = [];
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    const capUrl = `https://ghostarchive.org${m[1]}`;
    if (seen.has(capUrl)) continue;
    seen.add(capUrl);
    out.push({
      provider: 'ghostarchive',
      timestamp: null,
      isoDate: null,
      statusCode: 200,
      mimeType: 'text/html',
      originalUrl: targetUrl,
      replayUrl: capUrl,
      rawUrl: capUrl
    });
  }
  return out;
}

const PROVIDER_FNS = {
  arquivo: lookupArquivo,
  wayback: lookupWayback,
  commoncrawl: lookupCommonCrawl,
  megalodon: lookupMegalodon,
  ghostarchive: lookupGhostarchive
};

function resolveProviders(spec) {
  if (!spec || spec === 'auto') return [...AUTO_PROVIDERS];
  if (spec === 'fast') return [...FAST_PROVIDERS];
  if (spec === 'all') return [...ALL_PROVIDERS];
  const list = String(spec).split(',').map(s => s.trim().toLowerCase()).filter(p => ALL_PROVIDERS.includes(p));
  return list.length ? [...new Set(list)] : [...AUTO_PROVIDERS];
}

// ---------------------------------------------------------------------------
// Tool 1: research_archive_lookup
// ---------------------------------------------------------------------------
export async function lookupArchiveInternal(args) {
  const url = String(args?.url || '').trim();
  await assertPublicHost(url);
  const providers = resolveProviders(args?.providers);
  const targetTs = normalizeTargetTimestamp(args?.target);
  const maxResults = Math.max(1, Math.min(30, Number(args?.maxResults) || 12));
  const dedupe = args?.dedupe !== false;
  const forceRefresh = args?.forceRefresh === true;

  stats.lookups++;
  const cacheKey = JSON.stringify([url, targetTs || '', providers.join(','), maxResults, dedupe]);
  if (!forceRefresh) {
    const cached = lookupCache.get(cacheKey);
    if (cached) {
      stats.lookupCacheHits++;
      return { ...cached, cacheHit: true };
    }
  }

  const started = performance.now();
  const providerStatus = {};
  const allRows = [];

  await Promise.all(providers.map(async p => {
    const cd = inCooldown(p);
    if (cd > 0) {
      stats.providers[p].cooldownHits++;
      providerStatus[p] = { ok: false, skipped: 'cooldown', cooldownRemainingMs: cd, count: 0 };
      return;
    }
    const t0 = performance.now();
    stats.providers[p].calls++;
    try {
      const rows = await providerGates[p].run(() => PROVIDER_FNS[p](url, targetTs, maxResults));
      const ms = Math.round(performance.now() - t0);
      stats.providers[p].ok++;
      stats.providers[p].lastLatencyMs = ms;
      providerStatus[p] = { ok: true, latencyMs: ms, count: rows.length };
      allRows.push(...rows);
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      stats.providers[p].errors++;
      stats.providers[p].lastLatencyMs = ms;
      stats.providers[p].lastError = String(e?.message || e).slice(0, 120);
      providerStatus[p] = { ok: false, latencyMs: ms, error: String(e?.message || e).slice(0, 120), count: 0 };
    }
  }));

  // Deduplicate by (provider, timestamp) or digest when dedupe=true
  let captures = allRows;
  if (dedupe) {
    const seen = new Set();
    captures = allRows.filter(c => {
      const k = c.digest ? `${c.provider}:d:${c.digest}` : `${c.provider}:u:${c.replayUrl}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  // Sort by closeness to targetTs (or newest first when target omitted)
  const targetMs = targetTs ? tsEpochMs(targetTs) : null;
  captures.sort((a, b) => {
    const am = tsEpochMs(a.timestamp);
    const bm = tsEpochMs(b.timestamp);
    if (targetMs) {
      const da = am ? Math.abs(am - targetMs) : Number.MAX_SAFE_INTEGER;
      const db = bm ? Math.abs(bm - targetMs) : Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
    }
    return bm - am;
  });

  // Preserve provider diversity: guarantee the best capture from each provider is included
  // before filling remaining slots up to maxResults, so one provider cannot starve failover.
  const selected = [];
  const pickedSet = new Set();
  const seenProviders = new Set();
  for (const c of captures) {
    if (!seenProviders.has(c.provider) && selected.length < maxResults) {
      seenProviders.add(c.provider);
      selected.push(c);
      pickedSet.add(c);
    }
  }
  for (const c of captures) {
    if (selected.length >= maxResults) break;
    if (!pickedSet.has(c)) selected.push(c);
  }
  selected.sort((a, b) => {
    const am = tsEpochMs(a.timestamp);
    const bm = tsEpochMs(b.timestamp);
    if (targetMs) {
      const da = am ? Math.abs(am - targetMs) : Number.MAX_SAFE_INTEGER;
      const db = bm ? Math.abs(bm - targetMs) : Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
    }
    return bm - am;
  });

  const result = {
    ok: selected.length > 0 || Object.values(providerStatus).some(x => x.ok),
    url,
    target: args?.target || null,
    targetIso: targetTs ? tsToIso(targetTs) : null,
    totalFound: captures.length,
    captures: selected,
    providerStatus,
    elapsedMs: Math.round(performance.now() - started),
    cacheHit: false
  };
  lookupCache.set(cacheKey, result, Buffer.byteLength(JSON.stringify(result)));
  return result;
}

// ---------------------------------------------------------------------------
// Tool 2: research_archive_read (HTTP raw replay + WARC range + Browser Lv.2)
// ---------------------------------------------------------------------------
async function fetchCommonCrawlWarc(warc) {
  if (!warc?.filename || !Number.isFinite(warc.offset) || !Number.isFinite(warc.length) || warc.length <= 0 || warc.length > MAX_DOWNLOAD_BYTES) {
    throw Error('INVALID_WARC_RANGE');
  }
  const rangeEnd = warc.offset + warc.length - 1;
  const res = await boundedFetch(`https://data.commoncrawl.org/${warc.filename}`, {
    headers: { Range: `bytes=${warc.offset}-${rangeEnd}` },
    timeoutMs: 10_000,
    maxBytes: warc.length + 4096
  });
  if (res.status !== 206 && res.status !== 200) throw Error(`CC_WARC_HTTP_${res.status}`);
  const raw = await gunzipAsync(res.buffer, { maxOutputLength: MAX_DOWNLOAD_BYTES * 2 });
  const text = raw.toString('utf8');
  // WARC record has two header sections: WARC/1.x headers \r\n\r\n HTTP/1.x headers \r\n\r\n body
  const firstSep = text.indexOf('\r\n\r\n');
  if (firstSep < 0) return text;
  const afterWarc = text.slice(firstSep + 4);
  const secondSep = afterWarc.indexOf('\r\n\r\n');
  return secondSep >= 0 ? afterWarc.slice(secondSep + 4) : afterWarc;
}

async function renderArchiveInBrowser(replayUrl, bridge) {
  if (!bridge?.callTool) throw Error('BROWSER_BRIDGE_UNAVAILABLE');
  stats.browserEscalations++;
  const opened = await bridge.callTool('new_page', { url: replayUrl, focus: false, waitForReady: true, responseMode: 'minimal' }, 18000);
  const openTxt = (opened?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  const idMatch = /ID:\s*(\d+)|Tab ID:\s*(\d+)/i.exec(openTxt);
  const tabId = idMatch ? Number(idMatch[1] || idMatch[2]) : null;
  if (!tabId) throw Error('BROWSER_TAB_OPEN_FAILED');
  try {
    let body = '';
    let title = '';
    let finalUrl = replayUrl;
    const extractTextFromObj = obj => {
      if (!obj) return '';
      if (typeof obj === 'string') return obj;
      if (typeof obj.text === 'string' && obj.text.trim()) return obj.text;
      if (Array.isArray(obj.frames)) {
        return obj.frames.map(f => String(f?.text || '')).filter(Boolean).join('\n\n');
      }
      if (Array.isArray(obj.results)) {
        return obj.results.map(r => extractTextFromObj(r)).filter(Boolean).join('\n\n');
      }
      return '';
    };
    const tryTool = async (tName, tArgs) => {
      try {
        const r = await bridge.callTool(tName, tArgs, 12000);
        if (!r || r.isError) return null;
        const raw = (r.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
        try { return JSON.parse(raw); } catch { return { text: raw }; }
      } catch { return null; }
    };

    const artObj = await tryTool('research_article', { tabId, maxChars: 20000 });
    const artTxt = extractTextFromObj(artObj);
    if (artTxt.length >= 200) {
      body = artTxt;
      title = String(artObj?.title || artObj?.frames?.[0]?.title || '');
      finalUrl = String(artObj?.url || artObj?.frames?.[0]?.url || replayUrl);
    } else {
      const txtObj = await tryTool('research_text', { tabId, maxChars: 20000 });
      const txtStr = extractTextFromObj(txtObj);
      if (txtStr.length > body.length) {
        body = txtStr;
        title = String(txtObj?.title || txtObj?.frames?.[0]?.title || title);
        finalUrl = String(txtObj?.url || txtObj?.frames?.[0]?.url || finalUrl);
      }
    }
    if (body.length < 100) {
      const snap = await tryTool('take_snapshot', { pageId: tabId, format: 'markdown' });
      const snapStr = extractTextFromObj(snap);
      if (snapStr.length > body.length) body = snapStr;
    }

    const chal = detectChallenge(body, 200, finalUrl);
    if (chal) {
      stats.challengeStops++;
      return { blocked: true, reason: chal, title, text: '' };
    }
    return { blocked: false, title, text: body };
  } finally {
    await bridge.callTool('close_page', { pageId: tabId, responseMode: 'minimal' }, 5000).catch(() => {});
  }
}

export async function readArchiveInternal(args, bridge = null) {
  const started = performance.now();
  stats.reads++;
  const renderMode = ['auto', 'http', 'browser'].includes(args?.renderMode) ? args.renderMode : 'auto';
  const forceRefresh = args?.forceRefresh === true;

  let candidates = [];
  if (args?.archiveUrl) {
    await assertPublicHost(args.archiveUrl);
    const u = new URL(args.archiveUrl);
    const allowedHosts = /(?:^|\.)(?:web\.archive\.org|arquivo\.pt|megalodon\.jp|ghostarchive\.org|warp\.ndl\.go\.jp|archive\.(?:today|is|ph|li|vn|fo|md))$/i;
    if (!allowedHosts.test(u.hostname)) throw Error('archiveUrl must point to a recognized web archive host');
    candidates = [{
      provider: args.provider || u.hostname.replace(/^www\./, ''),
      timestamp: normalizeTargetTimestamp(args.target) || null,
      isoDate: args.target ? tsToIso(normalizeTargetTimestamp(args.target)) : null,
      originalUrl: args.url || args.archiveUrl,
      replayUrl: args.archiveUrl,
      rawUrl: args.archiveUrl
    }];
  } else {
    const looked = await lookupArchiveInternal({
      url: args.url,
      target: args.target,
      providers: args.providers || 'auto',
      maxResults: 12,
      forceRefresh
    });
    if (!looked.captures.length) {
      return {
        ok: false,
        error: 'NO_ARCHIVE_CAPTURE_FOUND',
        url: args.url,
        target: args.target || null,
        providerStatus: looked.providerStatus,
        elapsedMs: Math.round(performance.now() - started)
      };
    }
    // Select best capture per distinct provider, prioritizing providers not in replay cooldown
    // and preferring Arquivo.pt when timestamps are comparable or Wayback is cooling down.
    const seenProv = new Set();
    const byProv = [];
    for (const c of looked.captures) {
      if (!seenProv.has(c.provider)) {
        seenProv.add(c.provider);
        byProv.push(c);
      }
    }
    byProv.sort((a, b) => {
      const ca = inReplayCooldown(a.provider) > 0 ? 1 : 0;
      const cb = inReplayCooldown(b.provider) > 0 ? 1 : 0;
      if (ca !== cb) return ca - cb;
      const pref = p => (p === 'arquivo' ? 0 : p === 'commoncrawl' ? 1 : p === 'wayback' ? 2 : 3);
      if (!args?.target) return pref(a.provider) - pref(b.provider);
      return 0;
    });
    candidates = byProv.slice(0, 3);
  }

  // Check cache across candidates first (sub-2ms hit!)
  if (!forceRefresh) {
    for (const capture of candidates) {
      const cacheKey = JSON.stringify([capture.provider, capture.rawUrl, capture.warc?.offset ?? 0, renderMode === 'browser' ? 'browser' : 'http']);
      const doc = readCache.get(cacheKey);
      if (doc) {
        stats.readCacheHits++;
        const sliced = sliceExtractedText(doc.text, {
          maxChars: args?.maxChars,
          offset: args?.offset,
          matchMode: args?.matchMode,
          query: args?.query
        });
        return {
          ok: true,
          capture,
          method: doc.method,
          cacheHit: true,
          title: doc.title,
          description: doc.description || undefined,
          contentHash: doc.contentHash,
          ...sliced,
          elapsedMs: Math.round(performance.now() - started)
        };
      }
    }
  }

  const attempts = [];
  for (const capture of candidates) {
    const cacheKey = JSON.stringify([capture.provider, capture.rawUrl, capture.warc?.offset ?? 0, renderMode === 'browser' ? 'browser' : 'http']);
    let html = '';
    let method = 'http';
    let title = capture.title || '';
    let description = '';
    let text = '';
    let blockedReason = null;
    let httpErr = null;

    if (renderMode !== 'browser') {
      try {
        if (capture.provider === 'commoncrawl' && capture.warc) {
          html = await providerGates.commoncrawl.run(() => fetchCommonCrawlWarc(capture.warc));
          method = 'commoncrawl_warc_range';
        } else {
          const res = await boundedFetch(capture.rawUrl, { timeoutMs: 12_000, maxBytes: MAX_DOWNLOAD_BYTES });
          html = res.buffer.toString('utf8');
          const chal = detectChallenge(html, res.status, res.url);
          if (chal) {
            stats.challengeStops++;
            blockedReason = chal;
          } else if (res.status === 429 || res.status === 503) {
            tripReplayCooldown(capture.provider, `REPLAY_HTTP_${res.status}`);
            httpErr = `ARCHIVE_HTTP_${res.status}`;
          } else if (!res.ok) {
            httpErr = `ARCHIVE_HTTP_${res.status}`;
          } else {
            method = `${capture.provider}_http_raw`;
            const parsed = extractCleanHtml(html);
            title = parsed.title || title;
            description = parsed.description;
            text = parsed.text;
          }
        }
        if (method === 'commoncrawl_warc_range') {
          const parsed = extractCleanHtml(html);
          title = parsed.title || title;
          description = parsed.description;
          text = parsed.text;
        }
      } catch (e) {
        httpErr = String(e?.message || e).slice(0, 120);
      }
    }

    if (blockedReason) {
      attempts.push({ provider: capture.provider, blocked: blockedReason });
      if (candidates.length === 1) {
        return {
          ok: false,
          blocked: true,
          reason: blockedReason,
          note: 'Interactive CAPTCHA or anti-bot challenge detected; stopped without bypassing.',
          capture,
          attempts,
          elapsedMs: Math.round(performance.now() - started)
        };
      }
      continue;
    }

    // Level 2 escalation for JS/SPA replays when renderMode is 'browser' or HTTP text is empty/shell
    if ((renderMode === 'browser' || (renderMode === 'auto' && !httpErr && text.length < 220)) && bridge && capture.provider !== 'commoncrawl') {
      try {
        const rendered = await renderArchiveInBrowser(capture.replayUrl, bridge);
        if (rendered.blocked) {
          attempts.push({ provider: capture.provider, blocked: rendered.reason });
          if (candidates.length === 1) {
            return {
              ok: false,
              blocked: true,
              reason: rendered.reason,
              note: 'Interactive CAPTCHA or anti-bot challenge detected in browser; stopped without bypassing.',
              capture,
              attempts,
              elapsedMs: Math.round(performance.now() - started)
            };
          }
          continue;
        }
        if (rendered.text.length > text.length) {
          title = rendered.title || title;
          text = rendered.text;
          method = `${capture.provider}_browser_rendered`;
          httpErr = null;
        }
      } catch (e) {
        if (!text) httpErr = httpErr || String(e?.message || e).slice(0, 120);
      }
    }

    if (httpErr || !text.trim()) {
      attempts.push({ provider: capture.provider, error: httpErr || 'EMPTY_TEXT' });
      continue;
    }

    const doc = {
      title,
      description,
      text,
      method,
      contentHash: createHash('sha256').update(text).digest('hex')
    };
    readCache.set(cacheKey, doc, Buffer.byteLength(text) + 512);
    const sliced = sliceExtractedText(doc.text, {
      maxChars: args?.maxChars,
      offset: args?.offset,
      matchMode: args?.matchMode,
      query: args?.query
    });
    return {
      ok: true,
      capture,
      method: doc.method,
      cacheHit: false,
      ...(attempts.length ? { failoverAttempts: attempts } : {}),
      title: doc.title,
      description: doc.description || undefined,
      contentHash: doc.contentHash,
      ...sliced,
      elapsedMs: Math.round(performance.now() - started)
    };
  }

  return {
    ok: false,
    error: attempts[attempts.length - 1]?.error || 'ALL_ARCHIVE_PROVIDERS_FAILED',
    attempts,
    capture: candidates[0],
    elapsedMs: Math.round(performance.now() - started)
  };
}

// ---------------------------------------------------------------------------
// Tool 3: research_archive_diff (Archive vs Archive OR Archive vs Live)
// ---------------------------------------------------------------------------
export async function diffArchiveInternal(args, bridge = null) {
  const started = performance.now();
  stats.diffs++;
  const url = String(args?.url || '').trim();
  await assertPublicHost(url);
  const beforeTarget = String(args?.before || '').trim();
  const afterTarget = String(args?.after || 'live').trim();
  if (!beforeTarget) throw Error('before date/timestamp is required');

  const maxPerVersion = Math.max(2000, Math.min(80000, Number(args?.maxCharsPerVersion) || 40000));
  const maxDiffChars = Math.max(1024, Math.min(32000, Number(args?.maxDiffChars) || 16000));

  const fetchSide = async target => {
    if (target.toLowerCase() === 'live') {
      const p = await publicResearch({ url }, { timeoutMs: 12_000 });
      if (!p.ok || !p.text) throw Error(`LIVE_FETCH_FAILED: ${p.errorCode || 'empty'}`);
      return {
        label: 'live',
        provider: 'live',
        timestamp: new Date().toISOString(),
        replayUrl: p.final_url || url,
        title: p.title || '',
        text: p.text.slice(0, maxPerVersion)
      };
    }
    const r = await readArchiveInternal({
      url,
      target,
      providers: args?.providers || 'auto',
      maxChars: Math.min(24000, maxPerVersion),
      matchMode: 'slice',
      renderMode: 'http'
    }, bridge);
    if (!r.ok) throw Error(`ARCHIVE_READ_FAILED(${target}): ${r.error || r.reason || 'unknown'}`);
    return {
      label: target,
      provider: r.capture.provider,
      timestamp: r.capture.isoDate || r.capture.timestamp,
      replayUrl: r.capture.replayUrl,
      title: r.title,
      text: r.text
    };
  };

  const [beforeDoc, afterDoc] = await Promise.all([fetchSide(beforeTarget), fetchSide(afterTarget)]);
  const diff = diffArchivedTexts(beforeDoc.text, afterDoc.text, { maxDiffChars });

  return {
    ok: true,
    url,
    before: { requested: beforeTarget, provider: beforeDoc.provider, timestamp: beforeDoc.timestamp, replayUrl: beforeDoc.replayUrl, title: beforeDoc.title, chars: beforeDoc.text.length },
    after: { requested: afterTarget, provider: afterDoc.provider, timestamp: afterDoc.timestamp, replayUrl: afterDoc.replayUrl, title: afterDoc.title, chars: afterDoc.text.length },
    ...diff,
    elapsedMs: Math.round(performance.now() - started)
  };
}

// ---------------------------------------------------------------------------
// Tool 4: research_archive_local (Level 3 MHTML Index/Search/Read/Diff + Lv.4 SPN2)
// ---------------------------------------------------------------------------
function decodeQuotedPrintable(input) {
  const cleaned = String(input || '').replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === '=' && i + 2 < cleaned.length && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(cleaned.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function parseMhtmlDocument(rawBuffer) {
  // Buffer-level MIME scanning avoids converting multi-MB embedded base64 images into V8 strings
  const headSlice = rawBuffer.subarray(0, Math.min(rawBuffer.length, 8192)).toString('latin1');
  const headEnd = headSlice.search(/\r?\n\r?\n/);
  const topHeaders = headEnd >= 0 ? headSlice.slice(0, headEnd) : headSlice;
  const urlMatch = /^Snapshot-Content-Location:\s*(.+)$/im.exec(topHeaders);
  const subjMatch = /^Subject:\s*(.+)$/im.exec(topHeaders);
  const dateMatch = /^Date:\s*(.+)$/im.exec(topHeaders);
  const boundaryMatch = /boundary="?([^"\r\n;]+)"?/i.exec(topHeaders);

  const snapshotUrl = urlMatch ? urlMatch[1].trim() : '';
  const subject = subjMatch ? subjMatch[1].trim() : '';
  const date = dateMatch ? dateMatch[1].trim() : '';

  let html = '';
  if (boundaryMatch) {
    const marker = Buffer.from('--' + boundaryMatch[1], 'latin1');
    let pos = rawBuffer.indexOf(marker);
    let partsScanned = 0;
    while (pos >= 0 && partsScanned < 8) {
      partsScanned++;
      const partStart = pos + marker.length;
      const nextPos = rawBuffer.indexOf(marker, partStart);
      const partEnd = nextPos >= 0 ? nextPos : rawBuffer.length;
      const headerPeek = rawBuffer.subarray(partStart, Math.min(partEnd, partStart + 2048)).toString('latin1');
      const sepMatch = /\r?\n\r?\n/.exec(headerPeek);
      if (sepMatch) {
        const ph = headerPeek.slice(0, sepMatch.index);
        if (/Content-Type:\s*text\/html\b/i.test(ph)) {
          const bodyStart = partStart + sepMatch.index + sepMatch[0].length;
          // Bound single HTML part to 2 MB to protect heap
          const bodyBuf = rawBuffer.subarray(bodyStart, Math.min(partEnd, bodyStart + 2 * 1024 * 1024));
          if (/Content-Transfer-Encoding:\s*base64/i.test(ph)) {
            html = Buffer.from(bodyBuf.toString('latin1').replace(/\s+/g, ''), 'base64').toString('utf8');
          } else if (/Content-Transfer-Encoding:\s*quoted-printable/i.test(ph)) {
            html = decodeQuotedPrintable(bodyBuf.toString('latin1'));
          } else {
            html = bodyBuf.toString('utf8');
          }
          break;
        }
      }
      pos = nextPos;
    }
  }
  if (!html) {
    html = rawBuffer.subarray(0, Math.min(rawBuffer.length, 512 * 1024)).toString('utf8');
  }
  const extracted = extractCleanHtml(html);
  return {
    url: snapshotUrl,
    title: extracted.title || subject,
    date,
    text: extracted.text,
    fullText: extracted.fullText
  };
}

function buildTermFreq(text) {
  const terms = queryTerms(String(text || '').slice(0, 40000));
  const folded = String(text || '').slice(0, 40000).normalize('NFKC').toLowerCase();
  const tf = {};
  for (const t of terms) {
    let c = 0, at = 0;
    while ((at = folded.indexOf(t, at)) >= 0 && c < 50) { c++; at += Math.max(1, t.length); }
    if (c > 0) tf[t] = c;
  }
  return tf;
}

const localTextCache = new LruCache(24, 12 * 1024 * 1024, 15 * 60 * 1000);

async function loadIndex(store = MHTML_STORE) {
  const idxPath = path.join(store, INDEX_FILENAME);
  try {
    const parsed = JSON.parse(await fs.readFile(idxPath, 'utf8'));
    if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') return parsed;
  } catch {}
  return { version: 1, updatedAt: null, entries: {} };
}

async function saveIndex(idx, store = MHTML_STORE) {
  await fs.mkdir(store, { recursive: true });
  idx.updatedAt = new Date().toISOString();
  const idxPath = path.join(store, INDEX_FILENAME);
  const tmp = idxPath + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(idx, null, 2), 'utf8');
  await fs.rename(tmp, idxPath);
}

async function syncLocalIndex(store = MHTML_STORE) {
  const started = performance.now();
  await fs.mkdir(store, { recursive: true });
  const idx = await loadIndex(store);
  const files = await fs.readdir(store);
  const metaFiles = files.filter(f => /\.mhtml(?:\.(?:zst|gz|br))?\.json$/i.test(f));
  const validIds = new Set();
  let newlyIndexed = 0;
  let errors = 0;

  for (const mf of metaFiles) {
    try {
      const meta = JSON.parse(await fs.readFile(path.join(store, mf), 'utf8'));
      if (!meta?.archiveId || !meta?.file) continue;
      validIds.add(meta.archiveId);
      const existing = idx.entries[meta.archiveId];
      if (existing && existing.compressedSha256 === meta.compressedSha256) continue;

      const archivePath = path.join(store, meta.file);
      const compBuf = await fs.readFile(archivePath);
      const rawBuf = await decompressMhtml(compBuf, meta.codec || 'none');
      const parsed = parseMhtmlDocument(rawBuf);
      const combined = `${parsed.title}\n${parsed.url}\n${parsed.text}`;
      idx.entries[meta.archiveId] = {
        archiveId: meta.archiveId,
        file: meta.file,
        codec: meta.codec || 'none',
        rawBytes: meta.rawBytes,
        compressedBytes: meta.compressedBytes,
        sha256: meta.sha256,
        compressedSha256: meta.compressedSha256,
        source: meta.source || 'browser',
        createdAt: meta.createdAt,
        url: parsed.url,
        title: parsed.title,
        textChars: parsed.text.length,
        snippet: parsed.text.slice(0, 600),
        tf: buildTermFreq(combined)
      };
      newlyIndexed++;
    } catch {
      errors++;
    }
  }

  let pruned = 0;
  for (const id of Object.keys(idx.entries)) {
    if (!validIds.has(id)) {
      delete idx.entries[id];
      pruned++;
    }
  }
  if (newlyIndexed > 0 || pruned > 0 || !idx.updatedAt) {
    await saveIndex(idx, store);
  }
  return { idx, totalIndexed: Object.keys(idx.entries).length, newlyIndexed, pruned, errors, elapsedMs: Math.round(performance.now() - started) };
}

async function readLocalMhtmlText(archiveId, store = MHTML_STORE) {
  const cached = localTextCache.get(archiveId);
  if (cached) return { doc: cached, cacheHit: true };
  const { idx } = await syncLocalIndex(store);
  const entry = idx.entries[archiveId];
  if (!entry) throw Error(`Local archive not found: ${archiveId}`);
  const compBuf = await fs.readFile(path.join(store, entry.file));
  const rawBuf = await decompressMhtml(compBuf, entry.codec || 'none');
  const parsed = parseMhtmlDocument(rawBuf);
  localTextCache.set(archiveId, parsed, Buffer.byteLength(parsed.text) + 512);
  return { doc: parsed, entry, cacheHit: false };
}

function loadIaKeys() {
  let fileKeys = {};
  try {
    const fp = process.env.VIBE_RESEARCH_SECRETS_FILE || DEFAULT_SECRETS_FILE;
    if (fsSync.existsSync(fp)) fileKeys = JSON.parse(fsSync.readFileSync(fp, 'utf8'));
  } catch {}
  const access = String(process.env.IA_ACCESS_KEY || fileKeys.iaAccessKey || '').trim();
  const secret = String(process.env.IA_SECRET_KEY || fileKeys.iaSecretKey || '').trim();
  return access && secret ? { access, secret } : null;
}

async function saveWaybackSpn2(targetUrl) {
  await assertPublicHost(targetUrl);
  const keys = loadIaKeys();
  if (!keys) {
    return {
      ok: false,
      configured: false,
      url: targetUrl,
      setupHint: 'Add optional Internet Archive S3 keys (iaAccessKey, iaSecretKey) via scripts/Set-ResearchProviderKeys.ps1 or env IA_ACCESS_KEY/IA_SECRET_KEY.'
    };
  }
  stats.spnSaves++;
  const auth = `LOW ${keys.access}:${keys.secret}`;
  const form = new URLSearchParams({ url: targetUrl, capture_all: '0', skip_first_archive: '1' });
  const submit = await boundedFetch('https://web.archive.org/save', {
    method: 'POST',
    headers: {
      Authorization: auth,
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: form.toString(),
    timeoutMs: 12_000,
    maxBytes: 256 * 1024
  });
  const submitData = JSON.parse(submit.buffer.toString('utf8') || '{}');
  if (!submit.ok || !submitData.job_id) {
    return { ok: false, configured: true, httpStatus: submit.status, error: submitData.message || submitData.status_ext || 'SPN2_SUBMIT_FAILED' };
  }
  const jobId = submitData.job_id;
  for (let i = 0; i < 8; i++) {
    await new Promise(r => setTimeout(r, 3000));
    const st = await boundedFetch(`https://web.archive.org/save/status/${encodeURIComponent(jobId)}`, {
      headers: { Authorization: auth, Accept: 'application/json' },
      timeoutMs: 8000,
      maxBytes: 256 * 1024
    });
    const stData = JSON.parse(st.buffer.toString('utf8') || '{}');
    if (stData.status === 'success') {
      const ts = stData.timestamp;
      return {
        ok: true,
        configured: true,
        jobId,
        status: 'success',
        timestamp: ts,
        isoDate: tsToIso(ts),
        archiveUrl: ts ? `https://web.archive.org/web/${ts}/${stData.original_url || targetUrl}` : null
      };
    }
    if (stData.status === 'error') {
      return { ok: false, configured: true, jobId, status: 'error', error: stData.message || stData.status_ext || 'SPN2_ERROR' };
    }
  }
  return { ok: true, configured: true, jobId, status: 'pending', note: 'SPN2 capture still running on Wayback; check status later.' };
}

export async function runLocalArchiveTool(args) {
  const started = performance.now();
  stats.localOps++;
  const action = String(args?.action || 'list');

  if (action === 'index_sync') {
    const r = await syncLocalIndex();
    return { ok: true, action, totalIndexed: r.totalIndexed, newlyIndexed: r.newlyIndexed, pruned: r.pruned, errors: r.errors, elapsedMs: r.elapsedMs };
  }

  if (action === 'list') {
    const sync = await syncLocalIndex();
    const limit = Math.max(1, Math.min(50, Number(args?.limit) || 20));
    const urlFilter = args?.urlFilter ? String(args.urlFilter).toLowerCase() : '';
    const items = Object.values(sync.idx.entries)
      .filter(e => !urlFilter || String(e.url || '').toLowerCase().includes(urlFilter) || String(e.title || '').toLowerCase().includes(urlFilter))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, limit)
      .map(({ tf: _drop, ...rest }) => rest);
    return { ok: true, action, totalIndexed: sync.totalIndexed, newlyIndexed: sync.newlyIndexed, items, elapsedMs: Math.round(performance.now() - started) };
  }

  if (action === 'search') {
    const q = String(args?.query || '').trim();
    if (!q) throw Error('query is required for action=search');
    const sync = await syncLocalIndex();
    const limit = Math.max(1, Math.min(20, Number(args?.limit) || 8));
    const urlFilter = args?.urlFilter ? String(args.urlFilter).toLowerCase() : '';
    const terms = queryTerms(q);
    const ql = q.normalize('NFKC').toLowerCase();
    const docs = Object.values(sync.idx.entries).filter(e => !urlFilter || String(e.url || '').toLowerCase().includes(urlFilter));
    const N = Math.max(1, docs.length);
    const df = new Map();
    for (const t of terms) {
      let c = 0;
      for (const d of docs) {
        if ((d.tf && d.tf[t]) || String(d.title || '').toLowerCase().includes(t) || String(d.url || '').toLowerCase().includes(t)) c++;
      }
      df.set(t, c);
    }
    const scored = [];
    for (const d of docs) {
      let score = 0;
      const titleL = String(d.title || '').normalize('NFKC').toLowerCase();
      const urlL = String(d.url || '').normalize('NFKC').toLowerCase();
      const snipL = String(d.snippet || '').normalize('NFKC').toLowerCase();
      if (titleL.includes(ql)) score += 10;
      if (urlL.includes(ql)) score += 6;
      if (snipL.includes(ql)) score += 4;
      const matched = [];
      for (const t of terms) {
        const tfVal = (d.tf && d.tf[t]) || 0;
        const inTitle = titleL.includes(t) ? 3 : 0;
        const inUrl = urlL.includes(t) ? 2 : 0;
        const hits = tfVal + inTitle + inUrl;
        if (hits > 0) {
          matched.push(t);
          const idf = Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
          score += idf * ((hits * 2.2) / (hits + 1.2));
        }
      }
      if (score > 0) {
        scored.push({
          archiveId: d.archiveId,
          url: d.url,
          title: d.title,
          createdAt: d.createdAt,
          textChars: d.textChars,
          score: Math.round(score * 100) / 100,
          matchedTerms: matched,
          snippet: d.snippet
        });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return { ok: true, action, query: q, totalIndexed: sync.totalIndexed, hits: scored.slice(0, limit), elapsedMs: Math.round(performance.now() - started) };
  }

  if (action === 'read') {
    const id = String(args?.archiveId || '').trim();
    if (!id) throw Error('archiveId is required for action=read');
    const { doc, cacheHit } = await readLocalMhtmlText(id);
    const sliced = sliceExtractedText(doc.text, {
      maxChars: args?.maxChars,
      offset: args?.offset,
      matchMode: args?.matchMode,
      query: args?.query
    });
    return { ok: true, action, archiveId: id, url: doc.url, title: doc.title, date: doc.date, cacheHit, ...sliced, elapsedMs: Math.round(performance.now() - started) };
  }

  if (action === 'diff') {
    const idA = String(args?.archiveId || '').trim();
    if (!idA) throw Error('archiveId is required for action=diff');
    const { doc: docA } = await readLocalMhtmlText(idA);
    let docB, labelB;
    if (args?.compareArchiveId) {
      const r = await readLocalMhtmlText(String(args.compareArchiveId).trim());
      docB = r.doc;
      labelB = { type: 'local', archiveId: String(args.compareArchiveId).trim(), url: docB.url, title: docB.title };
    } else {
      const targetUrl = String(args?.url || docA.url || '').trim();
      await assertPublicHost(targetUrl);
      const live = await publicResearch({ url: targetUrl }, { timeoutMs: 12_000 });
      if (!live.ok || !live.text) throw Error(`LIVE_FETCH_FAILED: ${live.errorCode || 'empty'}`);
      docB = { url: live.final_url || targetUrl, title: live.title || '', text: live.text };
      labelB = { type: 'live', url: docB.url, title: docB.title };
    }
    const diff = diffArchivedTexts(docA.text, docB.text, { maxDiffChars: args?.maxDiffChars });
    return {
      ok: true,
      action,
      before: { type: 'local', archiveId: idA, url: docA.url, title: docA.title, chars: docA.text.length },
      after: { ...labelB, chars: docB.text.length },
      ...diff,
      elapsedMs: Math.round(performance.now() - started)
    };
  }

  if (action === 'save_public') {
    const res = await runPublicArchive({ urls: args?.urls, compression: args?.compression, level: args?.level });
    const sync = await syncLocalIndex();
    const raw = (res?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
    let parsed = raw;
    try { parsed = JSON.parse(raw); } catch {}
    return { ok: !res?.isError, action, capture: parsed, index: { totalIndexed: sync.totalIndexed, newlyIndexed: sync.newlyIndexed }, elapsedMs: Math.round(performance.now() - started) };
  }

  if (action === 'save_wayback') {
    return saveWaybackSpn2(String(args?.url || '').trim());
  }

  throw Error(`Unsupported action: ${action}`);
}

// ---------------------------------------------------------------------------
// Automatic Dead-Link Fallback Hook for web_fetch / research_efficient_read
// ---------------------------------------------------------------------------
export async function tryArchiveFallback(url, opts = {}) {
  stats.autoFallbacks++;
  try {
    const r = await readArchiveInternal({
      url,
      providers: opts.providers || 'fast',
      maxChars: opts.maxChars || 12000,
      query: opts.query,
      matchMode: opts.matchMode || (opts.query ? 'excerpt' : 'slice'),
      renderMode: 'http'
    });
    if (r.ok && r.text?.trim()) {
      stats.autoFallbackHits++;
      return r;
    }
    return null;
  } catch {
    return null;
  }
}

export function archiveStatus() {
  const cooldowns = {};
  for (const p of ALL_PROVIDERS) {
    const rem = inCooldown(p);
    if (rem > 0) cooldowns[p] = rem;
  }
  let localIndexed = null;
  try {
    const p = path.join(MHTML_STORE, INDEX_FILENAME);
    if (fsSync.existsSync(p)) {
      const idx = JSON.parse(fsSync.readFileSync(p, 'utf8'));
      localIndexed = Object.keys(idx?.entries || {}).length;
    }
  } catch {}
  return {
    ...stats,
    caches: { lookup: lookupCache.status(), read: readCache.status(), localText: localTextCache.status() },
    cooldowns,
    localIndexed,
    spn2Configured: Boolean(loadIaKeys())
  };
}

// ---------------------------------------------------------------------------
// MCP Tool Schemas & Dispatcher
// ---------------------------------------------------------------------------
export const archiveSchemas = [
  {
    name: 'research_archive_lookup',
    description: 'Search public web archives (Arquivo.pt, Wayback Machine CDX, Common Crawl Index, plus optional Megalodon/Ghostarchive) for historical captures of a public URL. Cached & rate-limit safe (0 tabs). Returns timestamps, replayUrl, and toolbar-free rawUrl.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['url'],
      properties: {
        url: { type: 'string', maxLength: 4096, description: 'Explicit public HTTP(S) URL to look up.' },
        target: { type: 'string', maxLength: 32, description: 'Optional target date/time (e.g. 2024, 2024-06-01, 20240601120000).' },
        providers: { type: 'string', maxLength: 100, default: 'auto', description: 'auto (arquivo,wayback,commoncrawl), fast (arquivo,wayback), all, or comma list.' },
        maxResults: { type: 'integer', minimum: 1, maximum: 30, default: 12 },
        dedupe: { type: 'boolean', default: true },
        forceRefresh: { type: 'boolean', default: false }
      }
    }
  },
  {
    name: 'research_archive_read',
    description: 'Fetch and extract clean text from an archived web page (Wayback id_ raw replay, Arquivo frameless replay, Common Crawl WARC byte-range, Megalodon/Ghostarchive). Supports lossless pagination (offset/matchMode=excerpt|section|slice), BM25 query extraction, and auto real-browser escalation for JS replays (stops cleanly on CAPTCHA).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', maxLength: 4096, description: 'Original public URL (used to resolve nearest capture when archiveUrl omitted).' },
        archiveUrl: { type: 'string', maxLength: 4096, description: 'Optional direct archive replay URL (Wayback/Arquivo/Megalodon/Ghostarchive).' },
        target: { type: 'string', maxLength: 32, description: 'Target date/time (e.g. 2024-06-01); omitted selects latest capture.' },
        providers: { type: 'string', maxLength: 100, default: 'auto' },
        query: { type: 'string', maxLength: 500, description: 'Optional query for BM25 excerpt or section extraction.' },
        maxChars: { type: 'integer', minimum: 256, maximum: 24000, default: 8000 },
        offset: { type: 'integer', minimum: 0, maximum: 500000, default: 0 },
        matchMode: { type: 'string', enum: ['excerpt', 'section', 'slice'] },
        renderMode: { type: 'string', enum: ['auto', 'http', 'browser'], default: 'auto' },
        forceRefresh: { type: 'boolean', default: false }
      }
    }
  },
  {
    name: 'research_archive_diff',
    description: 'Compare two historical archived versions of a public URL (or compare an archived version against after="live") using an O(n log n) Patience diff. Returns stats, similarityRatio, and bounded unifiedDiff.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['url', 'before'],
      properties: {
        url: { type: 'string', maxLength: 4096 },
        before: { type: 'string', maxLength: 32, description: 'Earlier target date/timestamp (e.g. 2023-01-01).' },
        after: { type: 'string', maxLength: 32, default: 'live', description: 'Later target date/timestamp, or "live" to diff against the current live page.' },
        providers: { type: 'string', maxLength: 100, default: 'auto' },
        maxCharsPerVersion: { type: 'integer', minimum: 2000, maximum: 80000, default: 40000 },
        maxDiffChars: { type: 'integer', minimum: 1024, maximum: 32000, default: 16000 }
      }
    }
  },
  {
    name: 'research_archive_local',
    description: 'Manage, index, BM25 full-text search, read, and diff locally archived MHTML snapshots (VIBE_ARCHIVE_DIR), plus local-only save_public and Wayback SPN2 save_wayback.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'index_sync', 'search', 'read', 'diff', 'save_public', 'save_wayback'] },
        archiveId: { type: 'string', maxLength: 120 },
        compareArchiveId: { type: 'string', maxLength: 120 },
        query: { type: 'string', maxLength: 500 },
        urlFilter: { type: 'string', maxLength: 300 },
        url: { type: 'string', maxLength: 4096 },
        urls: { type: 'array', items: { type: 'string', maxLength: 4096 }, minItems: 1, maxItems: 6 },
        compression: { type: 'string', enum: ['zstd', 'gzip', 'brotli', 'none'], default: 'zstd' },
        level: { type: 'integer' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
        maxChars: { type: 'integer', minimum: 256, maximum: 24000, default: 8000 },
        offset: { type: 'integer', minimum: 0, maximum: 500000, default: 0 },
        matchMode: { type: 'string', enum: ['excerpt', 'section', 'slice'] },
        maxDiffChars: { type: 'integer', minimum: 1024, maximum: 32000, default: 16000 }
      }
    }
  }
];

export const archiveToolNames = new Set(archiveSchemas.map(s => s.name));

export async function runArchiveTool(name, args, bridge = null) {
  try {
    let data;
    if (name === 'research_archive_lookup') data = await lookupArchiveInternal(args);
    else if (name === 'research_archive_read') data = await readArchiveInternal(args, bridge);
    else if (name === 'research_archive_diff') data = await diffArchiveInternal(args, bridge);
    else if (name === 'research_archive_local') data = await runLocalArchiveTool(args);
    else return null;
    return { content: [{ type: 'text', text: JSON.stringify(data) }], isError: data?.ok === false && !data?.blocked };
  } catch (e) {
    return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: String(e?.message || e).slice(0, 300) }) }], isError: true };
  }
}
