import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DIST = process.env.VIBE_DIST_DIR
  ? path.resolve(process.env.VIBE_DIST_DIR)
  : path.join(REPO_ROOT, 'overlay', 'dist');

const { verifyLocalBearer, localAuthStatus } = await import(pathToFileURL(path.join(DIST, 'local-auth.mjs')).href);
const { parseListPagesInventory } = await import(pathToFileURL(path.join(DIST, 'tab-ledger.mjs')).href);
const { buildUrl, normalizeUrl, mergeResults } = await import(pathToFileURL(path.join(DIST, 'search-core.mjs')).href);
const { queryTerms, evidenceExcerpt } = await import(pathToFileURL(path.join(DIST, 'evidence-excerpt.mjs')).href);
const { TabScheduler } = await import(pathToFileURL(path.join(DIST, 'tab-scheduler.mjs')).href);
const { detectChallenge, runArchiveTool } = await import(pathToFileURL(path.join(DIST, 'web-archive-server.mjs')).href);

test('local-auth.mjs enforces timing-safe Bearer auth when configured and allows loopback when unset', () => {
  const prev = process.env.VIBE_LOCAL_AUTH_TOKEN;
  try {
    delete process.env.VIBE_LOCAL_AUTH_TOKEN;
    assert.deepEqual(verifyLocalBearer(undefined), { ok: true, mode: 'disabled' });
    assert.equal(localAuthStatus().enabled, false);

    assert.equal(verifyLocalBearer(undefined, 's3cr3t-token').ok, false);
    assert.equal(verifyLocalBearer('Basic abc', 's3cr3t-token').reason, 'invalid_scheme');
    assert.equal(verifyLocalBearer('Bearer short', 's3cr3t-token').reason, 'token_mismatch');
    assert.equal(verifyLocalBearer('Bearer wrong-token!', 's3cr3t-token').reason, 'token_mismatch');
    assert.deepEqual(verifyLocalBearer('Bearer s3cr3t-token', 's3cr3t-token'), { ok: true, mode: 'enforced' });

    process.env.VIBE_LOCAL_AUTH_TOKEN = 'env-secret-value';
    const st = localAuthStatus();
    assert.equal(st.enabled, true);
    assert.equal(st.mode, 'bearer_required');
    assert.equal(JSON.stringify(st).includes('env-secret-value'), false);
  } finally {
    if (prev === undefined) delete process.env.VIBE_LOCAL_AUTH_TOKEN;
    else process.env.VIBE_LOCAL_AUTH_TOKEN = prev;
  }
});

test('tab-ledger parseListPagesInventory supports JSON and varied line formats', () => {
  const jsonArr = parseListPagesInventory(JSON.stringify([
    { id: 11, active: true },
    { tabId: 22, isActive: false },
  ]));
  assert.equal(jsonArr.size, 2);
  assert.equal(jsonArr.get(11).active, true);
  assert.equal(jsonArr.get(22).active, false);

  const jsonObj = parseListPagesInventory(JSON.stringify({
    pages: [{ pageId: 33, focused: true }, { id: 44, active: false }],
  }));
  assert.equal(jsonObj.size, 2);
  assert.equal(jsonObj.get(33).active, true);
  assert.equal(jsonObj.get(44).active, false);

  const lines = parseListPagesInventory([
    'Tab #55 (active): "Docs" - https://example.com/docs',
    'Page 66 *: "Star" - https://example.com/star',
    'Page 77 [ACTIVE]: "Legacy" - https://example.com/legacy',
    'Page 88: "Bg" - https://example.com/bg',
  ].join('\n'));
  assert.equal(lines.size, 4);
  assert.equal(lines.get(55).active, true);
  assert.equal(lines.get(66).active, true);
  assert.equal(lines.get(77).active, true);
  assert.equal(lines.get(88).active, false);
});

test('search-core buildUrl, normalizeUrl, and mergeResults behave deterministically', () => {
  for (const engine of ['google', 'bing', 'brave', 'startpage', 'yahoo']) {
    const u = buildUrl(engine, 'model context protocol');
    assert.ok(u.startsWith('https://'), `Expected https URL for ${engine}, got ${u}`);
  }
  assert.equal(normalizeUrl('https://example.com/article?utm_source=x&id=1#top'), 'https://example.com/article?id=1');
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl('file:///C:/Windows/System32'), null);

  const merged = mergeResults([
    { engine: 'google', results: [{ url: 'https://example.com/a', title: 'A1', rank: 1 }] },
    { engine: 'bing', results: [{ url: 'https://example.com/a', title: 'A2', rank: 1 }, { url: 'https://example.com/b', title: 'B1', rank: 2 }] },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].url, 'https://example.com/a');
  assert.deepEqual(merged[0].engines.map((e) => e.engine).sort(), ['bing', 'google']);
});

test('evidence-excerpt extracts relevant Japanese and English passages within cap', () => {
  const terms = queryTerms('MCP 最適化 キャッシュ');
  assert.ok(terms.length >= 2);
  const filler = '一般的な説明文がここに長く続きます。'.repeat(250);
  const doc = `${filler}\n\n重要な節: MCP 最適化には ttlMs キャッシュ ヒントの導入が効果的です。\n\n${filler}`;
  const ev = evidenceExcerpt(doc, [], 'MCP 最適化 キャッシュ', 1200);
  assert.ok(ev && typeof ev.text === 'string');
  assert.ok(ev.text.length <= 1200);
  assert.match(ev.text, /ttlMs/);
});

test('TabScheduler serializes same-tab calls and respects AbortSignal cancellation', async () => {
  const sched = new TabScheduler({ maxQueue: 8, maxWait: 5000, maxActive: 4 });
  const events = [];
  const p1 = sched.run('click', { tabId: 42 }, async () => {
    events.push('p1_start');
    await new Promise((r) => setTimeout(r, 40));
    events.push('p1_end');
    return { ok: true };
  });
  const p2 = sched.run('fill', { tabId: 42 }, async () => {
    events.push('p2_start');
    events.push('p2_end');
    return { ok: true };
  });
  const ac = new AbortController();
  const p3 = sched.run('click', { tabId: 42 }, async () => {
    events.push('p3_should_not_run');
    return { ok: true };
  }, { signal: ac.signal });
  const p3Check = assert.rejects(p3, /cancelled/i);
  ac.abort();

  await Promise.all([p1, p2, p3Check]);
  assert.deepEqual(events, ['p1_start', 'p1_end', 'p2_start', 'p2_end']);
});

test('web-archive-server detects challenge pages and blocks SSRF loopback/metadata URLs', async () => {
  assert.equal(detectChallenge('<html><title>Just a moment...</title></html>', 403, 'https://example.com/'), 'WAF_CHALLENGE');
  assert.equal(detectChallenge('<html></html>', 200, 'https://www.google.com/sorry/index?continue=x'), 'GOOGLE_SORRY_CAPTCHA');
  assert.equal(detectChallenge('<html><p>Normal technical documentation article.</p></html>', 200, 'https://example.com/docs'), null);

  for (const blocked of ['http://127.0.0.1/secret', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]:8080/']) {
    const res = await runArchiveTool('research_archive_read', { url: blocked });
    assert.equal(res.isError, true, `Expected SSRF block for ${blocked}`);
  }
});
