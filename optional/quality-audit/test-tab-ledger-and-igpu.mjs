import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(REPO_ROOT, 'overlay', 'dist');

const { McpTabLedger, extractOpenedTabId, parseListPagesInventory } = await import(pathToFileURL(path.join(DIST, 'tab-ledger.mjs')).href);
const { isKnownSearchChallenge } = await import(pathToFileURL(path.join(DIST, 'multi-search-server.mjs')).href);
const { chooseLimits } = await import(pathToFileURL(path.join(DIST, 'adaptive-concurrency.mjs')).href);

function tmpLedgerPath(name) {
  return path.join(os.tmpdir(), `vibe-pub-ledger-${process.pid}-${name}-${Date.now()}.json`);
}

test('extractOpenedTabId & parseListPagesInventory parse Vibe list_pages and new_page output', () => {
  assert.equal(extractOpenedTabId({ isError: false, content: [{ type: 'text', text: 'Opened new page (Tab ID: 1902399001)' }] }), 1902399001);
  assert.equal(extractOpenedTabId({ isError: true, content: [{ type: 'text', text: 'Tab ID: 123' }] }), null);

  const inv = parseListPagesInventory([
    'Found 3 page(s):',
    'Page 100 [ACTIVE]: "Workspace" - https://example.com/',
    'Page 200: "Article" - https://example.com/a',
    'Page 300: "Search" - https://www.google.com/sorry/index?q=abc',
  ].join('\n'));
  assert.equal(inv.size, 3);
  assert.equal(inv.get(100).active, true);
  assert.equal(inv.get(200).active, false);
  assert.equal(inv.get(300).active, false);
});

test('McpTabLedger never evicts user-owned (untracked) or interactive tabs', () => {
  let now = 1_000_000;
  const p = tmpLedgerPath('user-protect');
  try {
    const ledger = new McpTabLedger({ ttlMs: 60_000, maxOpen: 2, minIdleMs: 10_000, persistPath: p, clock: () => now });
    ledger.recordOpen(201, { url: 'https://example.com/focus', focus: true });
    ledger.recordOpen(202, { url: 'https://example.com/bg', focus: false });
    now += 120_000;
    const live = new Map([
      [100, { id: 100, active: false }],
      [201, { id: 201, active: false }],
      [202, { id: 202, active: false }],
    ]);
    assert.deepEqual(ledger.planEvictions(live, now), [{ tabId: 202, reason: 'ttl' }]);
  } finally {
    fs.rmSync(p, { force: true });
  }
});

test('McpTabLedger promotes MCP tab permanently to user on ACTIVE or switch_to_page', () => {
  let now = 1_000_000;
  const p = tmpLedgerPath('promote');
  try {
    const ledger = new McpTabLedger({ ttlMs: 60_000, maxOpen: 2, minIdleMs: 10_000, persistPath: p, clock: () => now });
    ledger.recordOpen(301, { url: 'https://example.com/1', focus: false });
    ledger.recordOpen(302, { url: 'https://example.com/2', focus: false });
    ledger.observeToolCall('switch_to_page', { pageId: 302 }, { isError: false });
    now += 120_000;
    const live = new Map([
      [301, { id: 301, active: true }],
      [302, { id: 302, active: false }],
    ]);
    assert.deepEqual(ledger.planEvictions(live, now), []);
    assert.equal(ledger.status().promotedToUser, 2);
  } finally {
    fs.rmSync(p, { force: true });
  }
});

test('McpTabLedger enforces maxOpen LRU cap while respecting minIdleMs grace', () => {
  let now = 1_000_000;
  const p = tmpLedgerPath('lru');
  try {
    const ledger = new McpTabLedger({ ttlMs: 600_000, maxOpen: 2, minIdleMs: 30_000, persistPath: p, clock: () => now });
    ledger.recordOpen(401, { url: 'https://example.com/1' });
    now += 10_000;
    ledger.recordOpen(402, { url: 'https://example.com/2' });
    now += 40_000;
    ledger.recordOpen(403, { url: 'https://example.com/3' });
    ledger.recordOpen(404, { url: 'https://example.com/4' });
    const live = new Map([
      [401, { id: 401, active: false }],
      [402, { id: 402, active: false }],
      [403, { id: 403, active: false }],
      [404, { id: 404, active: false }],
    ]);
    assert.deepEqual(ledger.planEvictions(live, now), [
      { tabId: 401, reason: 'lru' },
      { tabId: 402, reason: 'lru' },
    ]);
  } finally {
    fs.rmSync(p, { force: true });
  }
});

test('McpTabLedger persists across restarts and sweeps expired tabs', async () => {
  let now = 1_000_000;
  const p = tmpLedgerPath('persist');
  try {
    const l1 = new McpTabLedger({ ttlMs: 60_000, maxOpen: 6, minIdleMs: 10_000, persistPath: p, clock: () => now });
    l1.recordOpen(501, { url: 'https://example.com/old' });

    now += 120_000;
    const l2 = new McpTabLedger({ ttlMs: 60_000, maxOpen: 6, minIdleMs: 10_000, persistPath: p, clock: () => now });
    const closed = [];
    const res = await l2.sweep({
      isConnected: () => true,
      callTool: async (name, args) => {
        if (name === 'list_pages') {
          return { isError: false, content: [{ type: 'text', text: 'Found 2 page(s):\nPage 10 [ACTIVE]: "User" - https://user.example/\nPage 501: "Old" - https://example.com/old' }] };
        }
        if (name === 'close_page') {
          closed.push(args.pageId);
          return { isError: false, content: [{ type: 'text', text: 'Closed' }] };
        }
        throw new Error(`Unexpected tool ${name}`);
      },
    });
    assert.equal(res.closed, 1);
    assert.deepEqual(closed, [501]);
    assert.equal(l2.status().autoClosedTtl, 1);
    assert.equal(l2.status().tracked, 0);
  } finally {
    fs.rmSync(p, { force: true });
  }
});

test('isKnownSearchChallenge allows closing hidden Google /sorry/index only', () => {
  assert.equal(isKnownSearchChallenge('google', { hidden: true, url: 'https://www.google.com/sorry/index?continue=https://www.google.com/search?q=foo' }), true);
  assert.equal(isKnownSearchChallenge('google', { hidden: false, url: 'https://www.google.com/sorry/index?continue=https://www.google.com/search?q=foo' }), false);
  assert.equal(isKnownSearchChallenge('google', { hidden: true, url: 'https://evil.example/sorry/index' }), false);
  assert.equal(isKnownSearchChallenge('google', { hidden: true, url: 'https://www.google.com/maps' }), false);
});

const baseMetrics = () => ({
  cpu: { pct: 35 },
  ram: { available_mib: 9800, used_pct: 68 },
  network: { receive_mib_s: 1.2, send_mib_s: 0.1 },
  gpu: [{ name: 'Discrete GPU', gpu_pct: 12, vram_total_mib: 11943, vram_used_mib: 3200 }],
  browser: {
    gpu_adapters: [
      { name: 'Integrated GPU', software: false, max_engine_pct: 15, edge_max_engine_pct: 10, dedicated_mib: 485.76, dedicated_used_mib: 220 },
    ],
  },
});

test('chooseLimits returns headroom when both dGPU and iGPU are healthy', () => {
  assert.deepEqual(chooseLimits(baseMetrics(), 500), { public: 4, browser: 3, reason: 'headroom' });
});

test('chooseLimits throttles browser concurrency to 1 when iGPU engine load >= 50%', () => {
  const m = baseMetrics();
  m.browser.gpu_adapters[0].edge_max_engine_pct = 57.62;
  m.browser.gpu_adapters[0].max_engine_pct = 62.72;
  assert.deepEqual(chooseLimits(m, 500), { public: 2, browser: 1, reason: 'igpu_pressure' });
});

test('chooseLimits throttles browser concurrency to 1 when iGPU dedicated VRAM headroom < 96 MiB', () => {
  const m = baseMetrics();
  m.browser.gpu_adapters[0].dedicated_used_mib = 429.87;
  assert.deepEqual(chooseLimits(m, 500), { public: 2, browser: 1, reason: 'igpu_pressure' });
});

test('chooseLimits ignores software render adapters', () => {
  const m = baseMetrics();
  m.browser.gpu_adapters.push({ name: 'Microsoft Basic Render Driver', software: true, max_engine_pct: 99, edge_max_engine_pct: 99, dedicated_mib: 0, dedicated_used_mib: 0 });
  assert.deepEqual(chooseLimits(m, 500), { public: 4, browser: 3, reason: 'headroom' });
});
