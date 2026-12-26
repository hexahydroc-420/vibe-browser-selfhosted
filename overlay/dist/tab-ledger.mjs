import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_TTL_MS = (() => {
  const n = Number(process.env.VIBE_TAB_LEDGER_TTL_MS);
  return Number.isFinite(n) && n >= 60_000 ? Math.floor(n) : 20 * 60 * 1000;
})();

const DEFAULT_MAX_OPEN = (() => {
  const n = Number(process.env.VIBE_TAB_LEDGER_MAX_OPEN);
  return Number.isInteger(n) && n >= 1 && n <= 32 ? n : 6;
})();

const DEFAULT_MIN_IDLE_MS = (() => {
  const n = Number(process.env.VIBE_TAB_LEDGER_MIN_IDLE_MS);
  return Number.isFinite(n) && n >= 10_000 ? Math.floor(n) : 60_000;
})();

const DEFAULT_SWEEP_MS = (() => {
  const n = Number(process.env.VIBE_TAB_LEDGER_SWEEP_MS);
  return Number.isFinite(n) && n >= 15_000 ? Math.floor(n) : 60_000;
})();

const DEFAULT_LEDGER_PATH = process.env.VIBE_TAB_LEDGER_PATH
  || path.join(os.tmpdir(), 'vibe-mcp-tab-ledger.json');

export function extractOpenedTabId(result) {
  if (!result || result.isError) return null;
  const text = (result.content ?? [])
    .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n');
  const m = /(?:ID:|Tab ID:|Page ID:)\s*(\d+)/i.exec(text);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function parseListPagesInventory(text) {
  const pages = new Map();
  const raw = String(text ?? '').trim();
  if (!raw) return pages;

  // Support structured JSON responses if upstream list_pages evolves to JSON
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.pages)
          ? parsed.pages
          : Array.isArray(parsed?.tabs)
            ? parsed.tabs
            : null;
      if (list) {
        for (const item of list) {
          const id = Number(item?.id ?? item?.tabId ?? item?.pageId);
          if (!Number.isSafeInteger(id) || id <= 0) continue;
          pages.set(id, { id, active: Boolean(item?.active || item?.isActive || item?.focused) });
        }
        return pages;
      }
    } catch {
      // Fall through to line-based parser
    }
  }

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    const m = /^(?:Page|Tab)\s+#?(\d+)(\s+(?:\[ACTIVE\]|\(active\)|\*))?\s*:/i.exec(trimmed);
    if (!m) continue;
    const id = Number(m[1]);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    pages.set(id, { id, active: Boolean(m[2]) });
  }
  return pages;
}

function safeOrigin(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const u = new URL(rawUrl.trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.origin : null;
  } catch {
    return null;
  }
}

export class McpTabLedger {
  constructor({
    ttlMs = DEFAULT_TTL_MS,
    maxOpen = DEFAULT_MAX_OPEN,
    minIdleMs = DEFAULT_MIN_IDLE_MS,
    sweepIntervalMs = DEFAULT_SWEEP_MS,
    persistPath = DEFAULT_LEDGER_PATH,
    clock = Date.now,
  } = {}) {
    this.ttlMs = ttlMs;
    this.maxOpen = maxOpen;
    this.minIdleMs = minIdleMs;
    this.sweepIntervalMs = sweepIntervalMs;
    this.persistPath = persistPath;
    this.clock = clock;
    this.entries = new Map();
    this.timer = null;
    this.sweeping = false;
    this.stats = {
      recorded: 0,
      autoClosedTtl: 0,
      autoClosedLru: 0,
      promotedToUser: 0,
      prunedGone: 0,
      sweepRuns: 0,
      sweepErrors: 0,
    };
    this.load();
  }

  load() {
    if (!this.persistPath) return;
    try {
      if (!fs.existsSync(this.persistPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.persistPath, 'utf8'));
      if (!Array.isArray(parsed?.entries)) return;
      for (const e of parsed.entries) {
        if (!Number.isSafeInteger(e?.tabId) || e.tabId <= 0) continue;
        if (e.owner !== 'mcp' && e.owner !== 'user') continue;
        this.entries.set(e.tabId, {
          tabId: e.tabId,
          owner: e.owner,
          leaseClass: e.leaseClass === 'interactive' ? 'interactive' : 'research',
          originTool: typeof e.originTool === 'string' ? e.originTool.slice(0, 64) : 'new_page',
          origin: typeof e.origin === 'string' ? e.origin.slice(0, 128) : null,
          createdAt: Number.isFinite(e.createdAt) ? e.createdAt : this.clock(),
          lastUsedAt: Number.isFinite(e.lastUsedAt) ? e.lastUsedAt : this.clock(),
        });
      }
    } catch {
      // Ignore corrupt or missing ledger file; fail closed by not claiming unknown tabs.
    }
  }

  save() {
    if (!this.persistPath) return;
    try {
      const payload = JSON.stringify({
        version: 1,
        updatedAt: this.clock(),
        entries: [...this.entries.values()],
      });
      const tmp = `${this.persistPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.persistPath);
    } catch {
      // Non-fatal; in-memory ledger remains authoritative for current process.
    }
  }

  recordOpen(tabId, { url = null, tool = 'new_page', focus = false, leaseClass = null } = {}) {
    if (!Number.isSafeInteger(tabId) || tabId <= 0) return false;
    const now = this.clock();
    const resolvedClass = leaseClass
      || (focus === true || /^auth_/i.test(String(tool)) ? 'interactive' : 'research');
    this.entries.set(tabId, {
      tabId,
      owner: 'mcp',
      leaseClass: resolvedClass,
      originTool: String(tool || 'new_page').slice(0, 64),
      origin: safeOrigin(url),
      createdAt: now,
      lastUsedAt: now,
    });
    this.stats.recorded++;
    this.save();
    return true;
  }

  touch(tabId) {
    if (!Number.isSafeInteger(tabId) || tabId <= 0) return false;
    const entry = this.entries.get(tabId);
    if (!entry) return false;
    entry.lastUsedAt = this.clock();
    return true;
  }

  promoteToUser(tabId) {
    if (!Number.isSafeInteger(tabId) || tabId <= 0) return false;
    const entry = this.entries.get(tabId);
    if (!entry || entry.owner === 'user') return false;
    entry.owner = 'user';
    entry.leaseClass = 'interactive';
    entry.lastUsedAt = this.clock();
    this.stats.promotedToUser++;
    this.save();
    return true;
  }

  remove(tabId) {
    if (!Number.isSafeInteger(tabId) || tabId <= 0) return false;
    const deleted = this.entries.delete(tabId);
    if (deleted) this.save();
    return deleted;
  }

  observeToolCall(toolName, args, result) {
    const n = String(toolName ?? '').trim().toLowerCase();
    if (!n) return;
    if (n === 'new_page') {
      const id = extractOpenedTabId(result);
      if (id !== null) {
        this.recordOpen(id, {
          url: typeof args?.url === 'string' ? args.url : null,
          tool: n,
          focus: args?.focus === true,
        });
      }
      return;
    }
    const ids = [];
    if (Number.isSafeInteger(args?.tabId)) ids.push(args.tabId);
    if (Number.isSafeInteger(args?.pageId)) ids.push(args.pageId);
    if (Array.isArray(args?.tabIds)) {
      for (const id of args.tabIds) if (Number.isSafeInteger(id)) ids.push(id);
    }
    if (n === 'close_page' || n === 'close_tab') {
      if (!result?.isError) {
        for (const id of ids) this.remove(id);
      }
      return;
    }
    if (n === 'switch_to_page') {
      for (const id of ids) this.promoteToUser(id);
      return;
    }
    for (const id of ids) this.touch(id);
  }

  planEvictions(livePages, now = this.clock()) {
    const toClose = [];
    const candidates = [];
    let dirty = false;

    for (const [id, entry] of [...this.entries.entries()]) {
      const live = livePages.get(id);
      if (!live) {
        this.entries.delete(id);
        this.stats.prunedGone++;
        dirty = true;
        continue;
      }
      if (live.active && entry.owner === 'mcp') {
        // User (or explicit focus) activated this tab: hand off to user permanently.
        entry.owner = 'user';
        entry.leaseClass = 'interactive';
        this.stats.promotedToUser++;
        dirty = true;
        continue;
      }
      if (entry.owner !== 'mcp' || entry.leaseClass !== 'research') {
        continue;
      }
      const idleMs = now - entry.lastUsedAt;
      if (idleMs >= this.ttlMs) {
        toClose.push({ tabId: id, reason: 'ttl' });
      } else {
        candidates.push({ entry, idleMs });
      }
    }

    // Enforce maxOpen LRU cap among remaining MCP research tabs that are idle >= minIdleMs.
    if (candidates.length > this.maxOpen) {
      candidates.sort((a, b) => a.entry.lastUsedAt - b.entry.lastUsedAt);
      let excess = candidates.length - this.maxOpen;
      for (const c of candidates) {
        if (excess <= 0) break;
        if (c.idleMs < this.minIdleMs) continue;
        toClose.push({ tabId: c.entry.tabId, reason: 'lru' });
        excess--;
      }
    }

    if (dirty) this.save();
    return toClose;
  }

  async sweep({ isConnected, callTool }) {
    if (this.sweeping || this.entries.size === 0) return { skipped: true, closed: 0 };
    if (typeof isConnected === 'function' && !isConnected()) return { skipped: true, closed: 0 };
    this.sweeping = true;
    this.stats.sweepRuns++;
    let closed = 0;
    try {
      const lp = await callTool('list_pages', {}, 5000);
      if (!lp || lp.isError) return { skipped: false, closed: 0 };
      const text = (lp.content ?? [])
        .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('\n');
      const livePages = parseListPagesInventory(text);
      const plan = this.planEvictions(livePages);
      for (const item of plan) {
        try {
          const res = await callTool('close_page', { pageId: item.tabId, responseMode: 'minimal' }, 5000);
          if (!res?.isError) {
            this.entries.delete(item.tabId);
            if (item.reason === 'ttl') this.stats.autoClosedTtl++;
            else this.stats.autoClosedLru++;
            closed++;
          }
        } catch {
          this.stats.sweepErrors++;
        }
      }
      if (closed > 0) this.save();
      return { skipped: false, closed };
    } catch {
      this.stats.sweepErrors++;
      return { skipped: false, closed };
    } finally {
      this.sweeping = false;
    }
  }

  startSweep(deps) {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.sweep(deps);
    }, this.sweepIntervalMs);
    this.timer.unref?.();
  }

  stopSweep() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  status() {
    let researchCount = 0;
    let interactiveCount = 0;
    let userPromotedCount = 0;
    for (const e of this.entries.values()) {
      if (e.owner === 'user') userPromotedCount++;
      else if (e.leaseClass === 'interactive') interactiveCount++;
      else researchCount++;
    }
    return {
      tracked: this.entries.size,
      researchCount,
      interactiveCount,
      userPromotedCount,
      ttlMs: this.ttlMs,
      maxOpen: this.maxOpen,
      minIdleMs: this.minIdleMs,
      sweepIntervalMs: this.sweepIntervalMs,
      ...this.stats,
    };
  }
}

export const tabLedger = new McpTabLedger();
