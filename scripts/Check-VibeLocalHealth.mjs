#!/usr/bin/env node
/**
 * Portable local health & capability probe for self-hosted Vibe Browser HTTP MCP.
 *
 * Usage:
 *   node scripts/Check-VibeLocalHealth.mjs
 *   node scripts/Check-VibeLocalHealth.mjs --port 8788 --allow-host 127.0.0.1 --json
 *   node scripts/Check-VibeLocalHealth.mjs --tool research_budget_status --args '{"fresh":true}'
 */
import http from 'node:http';

function parseArgs(argv) {
  const opts = { host: '127.0.0.1', port: 8788, path: '/mcp', allowHost: null, json: false, fresh: false, tool: null, args: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--fresh') opts.fresh = true;
    else if (a === '--host' && argv[i + 1]) opts.host = argv[++i];
    else if (a === '--port' && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (a === '--path' && argv[i + 1]) opts.path = argv[++i];
    else if (a === '--allow-host' && argv[i + 1]) opts.allowHost = argv[++i];
    else if (a === '--tool' && argv[i + 1]) opts.tool = argv[++i];
    else if (a === '--args' && argv[i + 1]) opts.args = JSON.parse(argv[++i]);
  }
  return opts;
}

function parseSseOrJson(body) {
  const t = String(body || '').trim();
  if (!t) return null;
  if (t.startsWith('{')) return JSON.parse(t);
  const line = t.split(/\r?\n/).find(x => x.startsWith('data: '));
  return line ? JSON.parse(line.slice(6)) : null;
}

function mcpRequest(opts, method, body, sid, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const hostHdr = opts.allowHost ? `${opts.allowHost}:${opts.port}` : `${opts.host}:${opts.port}`;
    const headers = { Host: hostHdr, Accept: 'application/json, text/event-stream' };
    if (data) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    if (sid) headers['Mcp-Session-Id'] = sid;
    const req = http.request({ host: opts.host, port: opts.port, path: opts.path, method, headers, timeout: timeoutMs }, res => {
      let s = '';
      res.on('data', b => { s += b; });
      res.on('end', () => resolve({
        status: res.statusCode,
        body: s,
        json: parseSseOrJson(s),
        session: res.headers['mcp-session-id'] || sid
      }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

async function withSession(opts, fn) {
  let sid = null;
  try {
    const init = await mcpRequest(opts, 'POST', {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'vibe-local-health', version: '1.0.0' } }
    }, null, 6000);
    sid = init.session;
    if (init.status !== 200 || !init.json?.result) throw new Error(`initialize failed: HTTP ${init.status}`);
    return await fn(sid, init.json.result);
  } finally {
    if (sid) await mcpRequest(opts, 'DELETE', null, sid, 2000).catch(() => {});
  }
}

const opts = parseArgs(process.argv.slice(2));

if (opts.tool) {
  const out = await withSession(opts, async sid => {
    const r = await mcpRequest(opts, 'POST', {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: opts.tool, arguments: opts.args }
    }, sid, 20000);
    return r.json;
  });
  console.log(JSON.stringify(out, null, 2));
  process.exit(out?.error || out?.result?.isError ? 1 : 0);
}

const summary = await withSession(opts, async (sid, initInfo) => {
  const listRes = await mcpRequest(opts, 'POST', { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, sid, 8000);
  const tools = listRes.json?.result?.tools || [];
  const statusRes = await mcpRequest(opts, 'POST', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'research_mcp_status', arguments: {} } }, sid, 8000);
  const statusJson = JSON.parse(statusRes.json?.result?.content?.[0]?.text || '{}');
  const wf = tools.find(t => t.name === 'web_fetch');
  return {
    checkedAt: new Date().toISOString(),
    ok: true,
    serverInfo: initInfo.serverInfo,
    toolCount: tools.length,
    connected: statusJson?.connected ?? false,
    revision: statusJson?.revision ?? null,
    catalogRev: statusJson?.catalogCache?.rev ?? null,
    localSearchMode: statusJson?.multiSearch?.localSearchMode ?? null,
    archiveTools: tools.filter(t => t.name.startsWith('research_archive_')).map(t => t.name),
    hasBudgetTool: tools.some(t => t.name === 'research_budget_status'),
    webFetchHasArchiveFallback: Boolean(wf?.inputSchema?.properties?.archiveFallback),
    webArchive: statusJson?.webArchive || null
  };
}).catch(e => ({ checkedAt: new Date().toISOString(), ok: false, error: e.message }));

if (opts.json) {
  console.log(JSON.stringify(summary, null, 2));
} else if (summary.ok) {
  console.log(`Local HTTP MCP : OK | ext=${summary.connected} | tools=${summary.toolCount} | catalogRev=${summary.catalogRev} | searchMode=${summary.localSearchMode}`);
  console.log(`Archive Suite  : tools=${summary.archiveTools.length}/4 | webFetchFallback=${summary.webFetchHasArchiveFallback} | budgetTool=${summary.hasBudgetTool} | localIndexed=${summary.webArchive?.localIndexed ?? 'n/a'}`);
} else {
  console.error(`Local HTTP MCP : FAIL (${summary.error})`);
}
process.exit(summary.ok ? 0 : 1);
