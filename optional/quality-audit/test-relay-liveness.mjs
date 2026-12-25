import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CONNECTION_PATH = process.env.VIBE_CONNECTION_MODULE
  || path.join(REPO_ROOT, 'overlay', 'dist', 'connection.js');

const {
  ExtensionConnection,
  RelayRequestError,
  EXTENSION_PROBE_TIMEOUT_MS,
  EXTENSION_RECONNECT_GRACE_MS,
  UNKNOWN_SESSION_MESSAGE,
} = await import(pathToFileURL(path.resolve(CONNECTION_PATH)).href);

const require = createRequire(pathToFileURL(path.resolve(CONNECTION_PATH)).href);
const { WebSocketServer } = require('ws');

const HOST = '127.0.0.1';
const UUID_A = '11111111-1111-4111-8111-111111111111';
const TOOL = { name: 'list_pages', description: 'List open pages', inputSchema: { type: 'object', properties: {} } };

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, HOST, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitUntil(fn, label, timeoutMs = 3_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (fn()) return;
    await delay(30);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function startLivenessRelay(port, uuid, { unknown = false, extConnected = true } = {}) {
  const wss = new WebSocketServer({ host: HOST, port });
  const state = { answerPing: true, toolErrorCode: null, extConnected };
  let agentWs = null;
  wss.on('connection', (ws, request) => {
    assert.equal(request.url, `/${uuid}`, `unexpected relay path: ${request.url}`);
    agentWs = ws;
    if (unknown) {
      ws.send(JSON.stringify({
        type: 'error',
        code: 'unknown_session',
        error: 'Session unknown to this relay process; the relay may have restarted',
      }));
      ws.close(4004, 'Extension not found or not connected');
      return;
    }
    ws.send(JSON.stringify({ type: 'extension_status', connected: state.extConnected }));
    if (state.extConnected) ws.send(JSON.stringify({ type: 'tools_list', data: [TOOL] }));
    ws.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === 'ping') {
        if (state.answerPing) ws.send(JSON.stringify({ type: 'connected', requestId: message.requestId }));
        return;
      }
      if (message.type === 'list_tools') {
        ws.send(JSON.stringify({ type: 'tools_list', requestId: message.requestId, data: [TOOL] }));
        return;
      }
      if (message.type === 'call_tool') {
        if (state.toolErrorCode) {
          ws.send(JSON.stringify({
            type: 'error',
            requestId: message.requestId,
            error: 'Failed to list pages: boom',
            errorCode: state.toolErrorCode,
          }));
          return;
        }
        ws.send(JSON.stringify({
          type: 'tool_result',
          requestId: message.requestId,
          data: { success: true, content: [{ type: 'text', text: 'ok' }] },
        }));
      }
    });
  });
  return {
    state,
    broadcastReconnecting() {
      agentWs?.send(JSON.stringify({ type: 'extension_reconnecting' }));
    },
    reregister() {
      state.extConnected = true;
      agentWs?.send(JSON.stringify({ type: 'extension_status', connected: true }));
      agentWs?.send(JSON.stringify({ type: 'tools_list', data: [TOOL] }));
    },
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise((resolve, reject) => wss.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

function livenessConnection(port, uuid) {
  return new ExtensionConnection(0, false, {
    uuid,
    relayUrl: `ws://${HOST}:${port}`,
  }, undefined, 2_000, 100);
}

const results = [];
async function runTest(name, fn) {
  const t0 = Date.now();
  await fn();
  results.push({ name, status: 'PASS', ms: Date.now() - t0 });
}

await runTest('constants_exported', async () => {
  assert.equal(EXTENSION_PROBE_TIMEOUT_MS, 3_000);
  assert.equal(EXTENSION_RECONNECT_GRACE_MS, 10_000);
  assert.match(UNKNOWN_SESSION_MESSAGE, /unknown/i);
  const err = new RelayRequestError('msg', 'tool_execution_failed');
  assert.equal(err.name, 'RelayRequestError');
  assert.equal(err.errorCode, 'tool_execution_failed');
});

await runTest('probe_responsive_then_unresponsive', async () => {
  const port = await findFreePort();
  const relay = startLivenessRelay(port, UUID_A);
  const connection = livenessConnection(port, UUID_A);
  try {
    await connection.start();
    await waitUntil(() => connection.isExtensionConnected(), 'extension connected');

    assert.equal(await connection.measureExtensionState(), 'connected-responsive');
    assert.ok(connection.getLastProbeDurationMs() !== null && connection.getLastProbeDurationMs() < 3_000);

    relay.state.answerPing = false;
    const t0 = Date.now();
    const responsive = await connection.probeExtensionResponsive(400);
    const elapsed = Date.now() - t0;
    assert.equal(responsive, false);
    assert.ok(elapsed >= 350 && elapsed < 1_500, `probe deadline was ${elapsed}ms`);
    assert.equal(connection.isExtensionConnected(), true);
    assert.equal(await connection.measureExtensionState(), 'connected-unresponsive');
  } finally {
    await connection.stop();
    await relay.close();
  }
});

await runTest('unknown_session_frame_and_4004', async () => {
  const port = await findFreePort();
  const relay = startLivenessRelay(port, UUID_A, { unknown: true });
  const connection = livenessConnection(port, UUID_A);
  let emitted = false;
  connection.on('session_unknown', () => { emitted = true; });
  try {
    await connection.start().catch(() => {});
    await delay(150);
    assert.equal(emitted, true);
    assert.equal(connection.isSessionUnknown(), true);
    assert.equal(await connection.measureExtensionState(), 'unknown-session');
    const msg = connection.getConnectionErrorMessage();
    assert.match(msg, /unknown/i);
    assert.match(msg, /restart/i);
  } finally {
    await connection.stop();
    await relay.close();
  }
});

await runTest('known_offline_state', async () => {
  const port = await findFreePort();
  const relay = startLivenessRelay(port, UUID_A, { extConnected: false });
  const connection = livenessConnection(port, UUID_A);
  try {
    await connection.start();
    await delay(150);
    assert.equal(await connection.measureExtensionState(), 'known-offline');
    assert.equal(connection.isSessionUnknown(), false);
  } finally {
    await connection.stop();
    await relay.close();
  }
});

await runTest('error_code_preserved_on_relay_request_error', async () => {
  const port = await findFreePort();
  const relay = startLivenessRelay(port, UUID_A);
  relay.state.toolErrorCode = 'tool_execution_failed';
  const connection = livenessConnection(port, UUID_A);
  try {
    await connection.start();
    await waitUntil(() => connection.isExtensionConnected(), 'extension connected');
    let caught = null;
    try {
      await connection.callTool('list_pages', {});
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof RelayRequestError);
    assert.equal(caught.errorCode, 'tool_execution_failed');
    assert.match(caught.message, /Failed to list pages/);
  } finally {
    await connection.stop();
    await relay.close();
  }
});

await runTest('reconnecting_window_waits_then_dispatches_and_expires', async () => {
  const port = await findFreePort();
  const relay = startLivenessRelay(port, UUID_A);
  const connection = livenessConnection(port, UUID_A);
  try {
    await connection.start();
    await waitUntil(() => connection.isExtensionConnected(), 'extension connected');

    relay.broadcastReconnecting();
    await delay(80);
    assert.equal(connection.isExtensionReconnecting(), true);
    assert.equal(await connection.measureExtensionState(), 'connected-unresponsive');

    const t0 = Date.now();
    const callPromise = connection.callTool('list_pages', {});
    await delay(1_200);
    relay.reregister();
    const res = await callPromise;
    assert.equal(res?.content?.[0]?.text, 'ok');
    assert.ok(Date.now() - t0 >= 1_000);

    relay.broadcastReconnecting();
    await delay(80);
    const failStart = Date.now();
    let caught = null;
    try {
      await connection.callTool('list_pages', {});
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof RelayRequestError);
    assert.equal(caught.errorCode, 'extension_reconnecting');
    assert.match(caught.message, /reconnecting/i);
    assert.ok(Date.now() - failStart >= 9_500);
  } finally {
    await connection.stop();
    await relay.close();
  }
});

console.log(JSON.stringify({ ok: true, passed: results.length, results }, null, 2));
