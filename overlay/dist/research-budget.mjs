import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_SECRETS_FILE = path.join(os.homedir(), '.config', 'vibe-browser', 'research-providers.json');
const CACHE_TTL_MS = 60_000;
const REQ_TIMEOUT_MS = 8_000;

export const budgetSchema = {
  name: 'research_budget_status',
  description: 'Read-only ($0) live budget, free-tier usage, and local stack revision lookup across Keenable, TinyFish, and Vibe Browser MCP. No OAuth re-consent required; never exposes keys or PII.',
  inputSchema: {
    type: 'object',
    properties: {
      fresh: {
        type: 'boolean',
        description: 'Bypass 60s cache and query upstream MCPs live (default false).'
      },
      includeUsageLists: {
        type: 'boolean',
        description: 'Include TinyFish search/fetch/run usage counts when configured (default true).'
      }
    }
  }
};

let cache = { at: 0, includeUsageLists: true, data: null };

function loadProviderKeys() {
  const filePath = process.env.VIBE_RESEARCH_SECRETS_FILE || DEFAULT_SECRETS_FILE;
  let fileKeys = {};
  let keyFilePresent = false;
  try {
    if (fs.existsSync(filePath)) {
      keyFilePresent = true;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object') fileKeys = parsed;
    }
  } catch {
    // Do not expose raw filesystem/parse details
  }
  const keenableKey = String(process.env.KEENABLE_API_KEY || fileKeys.keenableApiKey || fileKeys.keenable || '').trim();
  const tinyfishKey = String(process.env.TINYFISH_API_KEY || fileKeys.tinyfishApiKey || fileKeys.tinyfish || '').trim();
  return {
    keyFilePresent,
    keenableKey: keenableKey || null,
    tinyfishKey: tinyfishKey || null
  };
}

function parseMcpBody(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) return JSON.parse(trimmed);
  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith('data: ')) {
      try {
        return JSON.parse(lines[i].slice(6));
      } catch {}
    }
  }
  return null;
}

function extractToolPayload(rpc) {
  if (!rpc) return { ok: false, error: 'empty_response' };
  if (rpc.error) return { ok: false, error: rpc.error.message || `rpc_error_${rpc.error.code}` };
  const result = rpc.result || {};
  if (result.structuredContent !== undefined) return { ok: true, data: result.structuredContent };
  const texts = (result.content || []).filter(c => c && c.type === 'text' && typeof c.text === 'string').map(c => c.text);
  const joined = texts.join('\n').trim();
  if (!joined) return { ok: !result.isError, data: null };
  try {
    return { ok: !result.isError, data: JSON.parse(joined) };
  } catch {
    return { ok: !result.isError, data: joined.slice(0, 2000) };
  }
}

async function callRemoteMcpTools(url, apiKey, calls) {
  const headersBase = {
    'Authorization': `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream'
  };
  let sessionId = null;
  const started = Date.now();
  try {
    const initResp = await fetch(url, {
      method: 'POST',
      headers: headersBase,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'vibe-budget-probe', version: '1.0.0' }
        }
      }),
      signal: AbortSignal.timeout(REQ_TIMEOUT_MS)
    });
    if (!initResp.ok) {
      return { ok: false, httpStatus: initResp.status, latencyMs: Date.now() - started, results: {} };
    }
    sessionId = initResp.headers.get('mcp-session-id');
    const callHeaders = sessionId ? { ...headersBase, 'Mcp-Session-Id': sessionId } : headersBase;

    const entries = await Promise.all(calls.map(async (c, idx) => {
      try {
        const r = await fetch(url, {
          method: 'POST',
          headers: callHeaders,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: idx + 2,
            method: 'tools/call',
            params: { name: c.name, arguments: c.args || {} }
          }),
          signal: AbortSignal.timeout(REQ_TIMEOUT_MS)
        });
        const bodyText = await r.text();
        if (!r.ok) return [c.name, { ok: false, httpStatus: r.status }];
        return [c.name, extractToolPayload(parseMcpBody(bodyText))];
      } catch (e) {
        return [c.name, { ok: false, error: e?.name === 'TimeoutError' ? 'timeout' : 'fetch_failed' }];
      }
    }));

    return {
      ok: true,
      latencyMs: Date.now() - started,
      results: Object.fromEntries(entries)
    };
  } catch (e) {
    return {
      ok: false,
      error: e?.name === 'TimeoutError' ? 'timeout' : 'network_error',
      latencyMs: Date.now() - started,
      results: {}
    };
  } finally {
    if (sessionId) {
      fetch(url, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${apiKey}`, 'Mcp-Session-Id': sessionId },
        signal: AbortSignal.timeout(2000)
      }).catch(() => {});
    }
  }
}

export async function runBudgetStatus(args = {}, localMeta = {}) {
  const fresh = args?.fresh === true;
  const includeUsageLists = args?.includeUsageLists !== false;
  const now = Date.now();

  if (!fresh && cache.data && cache.includeUsageLists === includeUsageLists && (now - cache.at) < CACHE_TTL_MS) {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          ...cache.data,
          cached: true,
          cacheAgeMs: now - cache.at,
          local: { ...cache.data.local, ...localMeta }
        })
      }]
    };
  }

  const keys = loadProviderKeys();
  const alerts = [];

  const [keenable, tinyfish] = await Promise.all([
    keys.keenableKey
      ? callRemoteMcpTools('https://api.keenable.ai/mcp', keys.keenableKey, [{ name: 'get_billing', args: {} }])
          .then(res => ({ configured: true, ...res }))
      : Promise.resolve({
          configured: false,
          setupHint: 'Run scripts/Set-ResearchProviderKeys.ps1 or set KEENABLE_API_KEY'
        }),
    keys.tinyfishKey
      ? callRemoteMcpTools(
          'https://agent.tinyfish.ai/mcp',
          keys.tinyfishKey,
          includeUsageLists
            ? [
                { name: 'get_wallet', args: {} },
                { name: 'get_search_usage', args: { limit: 10 } },
                { name: 'list_fetch_usage', args: { limit: 10 } },
                { name: 'list_runs', args: { limit: 10 } }
              ]
            : [{ name: 'get_wallet', args: {} }]
        ).then(res => ({ configured: true, ...res }))
      : Promise.resolve({
          configured: false,
          setupHint: 'Run scripts/Set-ResearchProviderKeys.ps1 or set TINYFISH_API_KEY'
        })
  ]);

  // Compact raw provider payloads (avoids 80KB+ snippet/rate-table bloat in LLM context)
  const countBy = (arr, fn) => (Array.isArray(arr) ? arr : []).reduce((acc, x) => {
    const k = fn(x) || 'unknown';
    acc[k] = (acc[k] || 0) + 1;
    return acc;
  }, {});

  const kbRaw = keenable?.results?.get_billing?.data;
  const keenableSummary = keenable.configured ? {
    configured: true,
    ok: keenable.ok && keenable?.results?.get_billing?.ok !== false,
    latencyMs: keenable.latencyMs,
    availableUsd: kbRaw?.account?.balance?.available?.amount ?? null,
    currency: kbRaw?.account?.balance?.available?.currency ?? 'usd',
    asOf: kbRaw?.account?.as_of ?? null,
    error: keenable.error || keenable?.results?.get_billing?.error || null
  } : keenable;

  const twRaw = tinyfish?.results?.get_wallet?.data;
  const tsRaw = tinyfish?.results?.get_search_usage?.data;
  const tfRaw = tinyfish?.results?.list_fetch_usage?.data;
  const trRaw = tinyfish?.results?.list_runs?.data;
  const tinyfishSummary = tinyfish.configured ? {
    configured: true,
    ok: tinyfish.ok && tinyfish?.results?.get_wallet?.ok !== false,
    latencyMs: tinyfish.latencyMs,
    availableBalanceUsd: twRaw?.available_balance !== undefined ? Number(twRaw.available_balance) : null,
    currency: twRaw?.currency ?? 'USD',
    autoReload: twRaw?.auto_reload?.state ?? null,
    asOf: twRaw?.as_of ?? null,
    runsTotal: trRaw?.pagination?.total ?? (Array.isArray(trRaw?.data) ? trRaw.data.length : null),
    recentSearch: tsRaw ? {
      sampled: Array.isArray(tsRaw.items) ? tsRaw.items.length : 0,
      hasMore: Boolean(tsRaw.has_more),
      latestAt: tsRaw.items?.[0]?.created_at ?? null,
      byStatus: countBy(tsRaw.items, x => String(x?.status_code ?? 'unknown'))
    } : null,
    recentFetch: tfRaw ? {
      sampled: Array.isArray(tfRaw.items) ? tfRaw.items.length : 0,
      hasMore: Boolean(tfRaw.has_more),
      latestAt: tfRaw.items?.[0]?.created_at ?? null,
      byOrigin: countBy(tfRaw.items, x => x?.request_origin)
    } : null,
    error: tinyfish.error || tinyfish?.results?.get_wallet?.error || null
  } : tinyfish;

  // Evaluate soft-budget alerts against verified live fields
  if (Number.isFinite(keenableSummary.availableUsd) && keenableSummary.availableUsd < 40) {
    alerts.push(`KEENABLE_FREE_TIER_LOW: remaining=$${keenableSummary.availableUsd.toFixed(2)}`);
  }
  if (Number.isFinite(tinyfishSummary.availableBalanceUsd) && tinyfishSummary.availableBalanceUsd < 5) {
    alerts.push(`TINYFISH_WALLET_LOW: balance=$${tinyfishSummary.availableBalanceUsd.toFixed(2)}`);
  }
  if (Number.isFinite(tinyfishSummary.runsTotal) && tinyfishSummary.runsTotal > 0) {
    alerts.push(`TINYFISH_METERED_RUNS_PRESENT: total=${tinyfishSummary.runsTotal}`);
  }

  const payload = {
    ok: true,
    checkedAt: new Date(now).toISOString(),
    cached: false,
    cacheTtlMs: CACHE_TTL_MS,
    local: {
      ...localMeta,
      keyFilePresent: keys.keyFilePresent,
      keenableConfigured: Boolean(keys.keenableKey),
      tinyfishConfigured: Boolean(keys.tinyfishKey)
    },
    providers: { keenable: keenableSummary, tinyfish: tinyfishSummary },
    alerts
  };

  cache = { at: now, includeUsageLists, data: payload };
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}
