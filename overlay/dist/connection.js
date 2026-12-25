/**
 * Vibe MCP Server - Relay Connection
 *
 * Connects to the relay server as a WebSocket client.
 * Supports two modes:
 *   - Local: connects to local relay daemon at ws://127.0.0.1:19888
 *   - Remote: connects to public relay at wss://relay.api.vibebrowser.app/<uuid>
 */
import WebSocket from 'ws';
import { EventEmitter } from 'events';
import { spawn } from 'child_process';
import { dirname, join } from 'path';
import { fileURLToPath } from 'node:url';
import { isRelayRunning, AGENT_PORT } from './relay.js';
const NO_CONNECTION_MESSAGE = `No connection to Vibe extension. Please:
1. Install the Vibe AI Browser extension from https://vibebrowser.app
2. Click the Vibe extension icon in Chrome
3. Enable "MCP External Control" in Settings`;
const NO_CONNECTION_REMOTE_MESSAGE = `No connection to Vibe extension via remote relay. Please:
1. Install the Vibe AI Browser extension from https://vibebrowser.app
2. Open extension Settings > MCP External
3. Select "Remote" mode and note your Extension UUID
4. Make sure the extension is connected to the relay`;
const RELAY_CONNECT_TIMEOUT = 10000;
const RELAY_RECONNECT_DELAY = 2000;
/**
 * Liveness contracts (#2318, TDD §7 G1/G2/G5).
 * The responsiveness probe is a dispatcher-path `ping` (agent -> relay ->
 * extension, the same path as call_tool) with a hard 3 s deadline — never
 * the relay-local JSON-RPC ping, never socket-level ws.ping(), and never
 * the 120 s relay request timeout.
 */
export const EXTENSION_PROBE_TIMEOUT_MS = 3_000;
/** AGE-62 reconnect grace waited out on the extension_reconnecting broadcast (G5). */
export const EXTENSION_RECONNECT_GRACE_MS = 10_000;
export const UNKNOWN_SESSION_MESSAGE = 'Session unknown to relay — this session is unknown to the relay process; the relay may have restarted. Reopen Chrome / check the extension, then retry.';
/** Error carrying a structured errorCode across the relay (G3). */
export class RelayRequestError extends Error {
    errorCode;
    constructor(message, errorCode) {
        super(message);
        this.name = 'RelayRequestError';
        this.errorCode = errorCode;
    }
}
export const DEFAULT_RELAY_HANDSHAKE_TIMEOUT_MS = 10_000;
export const REDACTED_REMOTE_ID = '[redacted]';
const DEFAULT_RELAY_URL = 'wss://relay.api.vibebrowser.app';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MCP_CONNECTOR_SEGMENT = 'mcp';
const PERMANENT_RELAY_CLOSE_CODES = new Set([
    1002, 1003, 1007, 1008,
    4001, 4003, 4004, 4009,
    4401, 4403,
]);
const PERMANENT_RELAY_HTTP_STATUS_CODES = new Set([400, 401, 403, 404]);
export function isPermanentRelayCloseCode(code) {
    return PERMANENT_RELAY_CLOSE_CODES.has(code);
}
export function isPermanentRelayHttpStatus(statusCode) {
    return PERMANENT_RELAY_HTTP_STATUS_CODES.has(statusCode);
}
function collectUuidPathSegments(pathname) {
    const found = [];
    for (const segment of pathname.split('/')) {
        if (!segment)
            continue;
        const variants = new Set([segment]);
        try {
            variants.add(decodeURIComponent(segment));
        }
        catch {
            // Malformed percent-escape: only the raw segment is usable.
        }
        for (const variant of variants) {
            if (UUID_PATTERN.test(variant))
                found.push(variant);
        }
    }
    return found;
}
export function redactRemoteTarget(message, target) {
    if (!target) {
        return message;
    }
    const candidates = new Set([target]);
    try {
        const parsed = new URL(target);
        // The final segment is the routing UUID for well-formed targets; keep redacting
        // it verbatim even when it is not UUID-shaped.
        const lastSegment = parsed.pathname.split('/').filter(Boolean).at(-1);
        if (lastSegment)
            candidates.add(lastSegment);
        // A malformed-but-parseable target (e.g. /mcp/<u1>/mcp/<u2>) folds earlier UUIDs
        // into the derived relay base, so every UUID-shaped segment must be redacted.
        for (const uuid of collectUuidPathSegments(parsed.pathname))
            candidates.add(uuid);
    }
    catch {
        // A bare UUID is already included as the target candidate.
    }
    return [...candidates]
        .sort((a, b) => b.length - a.length)
        .reduce((redacted, candidate) => {
        const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return redacted.replace(new RegExp(escaped, 'gi'), REDACTED_REMOTE_ID);
    }, message);
}
function isRemoteRelayUrl(value) {
    return /^wss?:\/\//i.test(value);
}
function isHttpConnectorUrl(value) {
    return /^https?:\/\//i.test(value);
}
function isRemoteTargetUrl(value) {
    return isRemoteRelayUrl(value) || isHttpConnectorUrl(value);
}
function isLoopbackHostname(hostname) {
    const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (normalized === 'localhost' || normalized === '::1') {
        return true;
    }
    const octets = normalized.split('.');
    return octets.length === 4
        && octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
        && Number(octets[0]) === 127;
}
function validateRelayUrl(parsed) {
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
        throw new Error('Invalid remote relay URL: protocol must be ws:// or wss://');
    }
    if (parsed.protocol === 'ws:' && !isLoopbackHostname(parsed.hostname)) {
        throw new Error('Invalid remote relay URL: non-loopback relays must use wss://');
    }
    if (parsed.username || parsed.password) {
        throw new Error('Invalid remote relay URL: credentials in URL are not allowed');
    }
    if (parsed.search || parsed.hash) {
        throw new Error('Invalid remote relay URL: query/fragments are not allowed');
    }
}
function normalizeRelayBaseUrl(value) {
    let parsed;
    try {
        parsed = new URL(value);
    }
    catch {
        throw new Error('Invalid remote relay URL');
    }
    validateRelayUrl(parsed);
    return parsed.toString().replace(/\/$/, '');
}
export function parseRemoteRelayUrl(value) {
    let parsed;
    try {
        parsed = new URL(value);
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Invalid remote relay URL: ${message}`);
    }
    validateRelayUrl(parsed);
    const pathSegments = parsed.pathname.split('/').filter(Boolean);
    const uuid = pathSegments[pathSegments.length - 1];
    if (!uuid) {
        throw new Error('Invalid remote relay URL: missing UUID path segment');
    }
    if (!UUID_PATTERN.test(uuid)) {
        throw new Error('Invalid remote relay URL: UUID path segment is not valid');
    }
    pathSegments.pop();
    parsed.pathname = pathSegments.length > 0 ? `/${pathSegments.join('/')}` : '';
    parsed.search = '';
    parsed.hash = '';
    return {
        relayUrl: normalizeRelayBaseUrl(parsed.toString()),
        uuid,
    };
}
/**
 * Parse the canonical HTTPS MCP connector URL exposed in the extension UI:
 *   https://host[/prefix]/mcp/<uuid>  -> relayUrl wss://host[/prefix]
 *   http://<loopback>[/prefix]/mcp/<uuid> -> relayUrl ws://<loopback>[/prefix]
 *
 * Error messages intentionally never echo the input value or the UUID, since
 * this value is a bearer credential.
 */
export function parseHttpMcpConnectorUrl(value) {
    let parsed;
    try {
        parsed = new URL(value);
    }
    catch {
        throw new Error('Invalid MCP connector URL');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Invalid MCP connector URL: protocol must be http:// or https://');
    }
    if (parsed.username || parsed.password) {
        throw new Error('Invalid MCP connector URL: credentials in URL are not allowed');
    }
    if (parsed.search || parsed.hash) {
        throw new Error('Invalid MCP connector URL: query/fragments are not allowed');
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    const uuid = segments.pop();
    const mcpSegment = segments.pop();
    if (!uuid || mcpSegment !== MCP_CONNECTOR_SEGMENT) {
        throw new Error('Invalid MCP connector URL: expected an MCP connector path ending in /mcp/<uuid>');
    }
    if (!UUID_PATTERN.test(uuid)) {
        throw new Error('Invalid MCP connector URL: UUID path segment is not valid');
    }
    const relayProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    parsed.pathname = segments.length > 0 ? `/${segments.join('/')}` : '';
    parsed.search = '';
    parsed.hash = '';
    parsed.protocol = relayProtocol;
    return {
        relayUrl: normalizeRelayBaseUrl(parsed.toString()),
        uuid,
    };
}
export function parseRemoteTarget(value, currentRelayUrl) {
    if (isRemoteRelayUrl(value)) {
        return parseRemoteRelayUrl(value);
    }
    if (isHttpConnectorUrl(value)) {
        return parseHttpMcpConnectorUrl(value);
    }
    if (!UUID_PATTERN.test(value)) {
        throw new Error('Invalid remote target: expected a UUID, an https://host/mcp/<uuid> connector URL, or a ws(s) relay URL');
    }
    return {
        relayUrl: normalizeRelayBaseUrl(currentRelayUrl || DEFAULT_RELAY_URL),
        uuid: value,
    };
}
export function normalizeRemoteConfig(remote) {
    if (!remote) {
        return undefined;
    }
    const relayUrl = remote.relayUrl ? normalizeRelayBaseUrl(remote.relayUrl) : undefined;
    const parsed = parseRemoteTarget(remote.uuid, relayUrl);
    if (relayUrl && isRemoteTargetUrl(remote.uuid) && relayUrl !== parsed.relayUrl) {
        throw new Error('Remote relay URL mismatch');
    }
    return {
        uuid: parsed.uuid,
        relayUrl: parsed.relayUrl,
    };
}
/**
 * Relay connection manager
 *
 * Connects to a relay server (local or remote) to reach the extension.
 */
export class ExtensionConnection extends EventEmitter {
    reconnectDelayMs;
    remoteReconnectAttempts = 0;
    remoteHeartbeatIntervalMs = 15000;
    remoteStableMs = 60000;
    ws = null;
    status = 'disconnected';
    pendingRequests = new Map();
    requestIdCounter = 0;
    port;
    debug;
    tools = [];
    sessions = [];
    reconnectTimer = null;
    extensionConnected = false;
    remoteConfig = null;
    localSessionConfig;
    stopping = false;
    connectionGeneration = 0;
    lifecycleEpoch = 0;
    shutdownEpoch = 0;
    startPromise = null;
    remoteUpdate = Promise.resolve();
    reconnectSuppressed = false;
    lastClose = null;
    /** Set when the relay's pre-close {code:'unknown_session'} frame arrives (#2318 G2). */
    sessionUnknown = false;
    /** Timestamp of the latest extension_reconnecting broadcast, or null (G5). */
    reconnectingSince = null;
    lastProbeDurationMs = null;
    handshakeTimeoutMs;
    constructor(port = AGENT_PORT, debug = false, remote, localSessionConfig, handshakeTimeoutMs = DEFAULT_RELAY_HANDSHAKE_TIMEOUT_MS, reconnectDelayMs = RELAY_RECONNECT_DELAY) {
        super();
        this.reconnectDelayMs = reconnectDelayMs;
        this.port = port;
        this.debug = debug;
        this.remoteConfig = normalizeRemoteConfig(remote) || null;
        this.localSessionConfig = localSessionConfig || {};
        this.handshakeTimeoutMs = handshakeTimeoutMs;
    }
    /**
     * Start connection to relay server.
     * In local mode: spawns relay daemon if needed, then connects.
     * In remote mode: connects directly to public relay.
     */
    start() {
        if (this.ws && this.status === 'connected') {
            return Promise.resolve();
        }
        if (this.startPromise) {
            return this.startPromise;
        }
        const operation = (async () => {
            this.stopping = false;
            this.reconnectSuppressed = false;
            const lifecycleEpoch = ++this.lifecycleEpoch;
            if (this.remoteConfig) {
                this.log('Remote mode: connecting to configured relay target');
                await this.connectToRelay(lifecycleEpoch);
                return;
            }
            // Local mode: check if relay is already running
            if (!isRelayRunning()) {
                this.log('Starting relay daemon...');
                await this.spawnRelay();
                // Wait for relay to start
                await this.waitForRelay();
            }
            // Connect to relay
            await this.connectToRelay(lifecycleEpoch);
        })();
        this.startPromise = operation;
        void operation.finally(() => {
            if (this.startPromise === operation) {
                this.startPromise = null;
            }
        }).catch(() => { });
        return operation;
    }
    async setRemoteUrl(url) {
        if (this.stopping) {
            throw new Error('Connection closed');
        }
        const shutdownEpoch = this.shutdownEpoch;
        const update = this.remoteUpdate.then(async () => {
            if (this.stopping || shutdownEpoch !== this.shutdownEpoch) {
                throw new Error('Connection closed');
            }
            const parsed = parseRemoteTarget(url, this.remoteConfig?.relayUrl);
            const lifecycleEpoch = ++this.lifecycleEpoch;
            this.clearReconnectTimer();
            this.rejectPendingRequests(new Error('Remote relay changed'));
            this.closeSocket();
            this.remoteReconnectAttempts = 0;
            this.remoteConfig = { uuid: parsed.uuid, relayUrl: parsed.relayUrl };
            this.status = 'disconnected';
            this.lastClose = null;
            this.reconnectSuppressed = false;
            this.clearExtensionState();
            await this.connectToRelay(lifecycleEpoch);
            return parsed;
        });
        this.remoteUpdate = update.then(() => undefined, () => undefined);
        return update;
    }
    /**
     * Spawn relay daemon as detached process (local mode only)
     */
    async spawnRelay() {
        // Use __dirname equivalent for ESM
        const relayScript = join(dirname(fileURLToPath(import.meta.url)), 'relay-daemon.js');
        const child = spawn(process.execPath, [relayScript, this.debug ? '--debug' : ''], {
            detached: true,
            stdio: 'ignore',
            env: process.env,
        });
        child.unref();
        this.log('Relay daemon spawned');
    }
    /**
     * Wait for local relay to become available
     */
    async waitForRelay() {
        const startTime = Date.now();
        while (Date.now() - startTime < RELAY_CONNECT_TIMEOUT) {
            try {
                // Try to connect
                await new Promise((resolve, reject) => {
                    const ws = new WebSocket(`ws://127.0.0.1:${this.port}`);
                    const timeout = setTimeout(() => {
                        ws.removeAllListeners();
                        ws.on('error', () => {});
                        ws.terminate();
                        reject(new Error('Timeout'));
                    }, 1000);
                    ws.on('open', () => {
                        clearTimeout(timeout);
                        ws.removeAllListeners();
                        ws.terminate();
                        resolve();
                    });
                    ws.on('error', () => {
                        clearTimeout(timeout);
                        reject(new Error('Connection failed'));
                    });
                });
                this.log('Relay is ready');
                return;
            }
            catch (error) {
                // Relay not ready yet, wait and retry
                await new Promise(r => setTimeout(r, 200));
            }
        }
        throw new Error('Relay failed to start within timeout');
    }
    /**
     * Get the WebSocket URL for connection.
     * Local mode: ws://127.0.0.1:<port>
     * Remote mode: wss://relay.api.vibebrowser.app/<uuid>
     */
    getRelayUrl() {
        if (this.remoteConfig) {
            const base = this.remoteConfig.relayUrl || DEFAULT_RELAY_URL;
            return `${base}/${this.remoteConfig.uuid}`;
        }
        return `ws://127.0.0.1:${this.port}`;
    }
    getRemoteConfig() {
        return this.remoteConfig ? { ...this.remoteConfig } : null;
    }
    getLastClose() {
        return this.lastClose
            ? { ...this.lastClose, permanent: this.reconnectSuppressed }
            : null;
    }
    /**
     * Connect to the relay server (local or remote)
     */
    async connectToRelay(lifecycleEpoch) {
        if (this.stopping || lifecycleEpoch !== this.lifecycleEpoch) {
            throw new Error('Relay connection superseded');
        }
        if (this.ws) {
            if (this.status === 'connected') {
                return;
            }
            throw new Error('Relay connection already in progress');
        }
        return new Promise((resolve, reject) => {
            const url = this.getRelayUrl();
            const generation = ++this.connectionGeneration;
            let settled = false;
            let handshakeTimer = null;
            let handshakeFailure = null;
            let pingTimer = null, pingOutstanding = false, pingMisses = 0, remoteOpenedAt = 0;
            let ws;
            this.log(this.remoteConfig ? 'Connecting to configured remote relay...' : `Connecting to local relay at ${url}...`);
            const isCurrent = () => lifecycleEpoch === this.lifecycleEpoch
                && generation === this.connectionGeneration
                && this.ws === ws
                && url === this.getRelayUrl();
            const settleResolve = () => {
                if (settled)
                    return;
                settled = true;
                if (handshakeTimer)
                    clearTimeout(handshakeTimer);
                resolve();
            };
            const settleReject = (error) => {
                if (settled)
                    return;
                settled = true;
                if (handshakeTimer)
                    clearTimeout(handshakeTimer);
                reject(error);
            };
            try {
                ws = new WebSocket(url);
                this.ws = ws;
                this.status = 'connecting';
                handshakeTimer = setTimeout(() => {
                    const error = new Error(`Relay handshake timed out after ${this.handshakeTimeoutMs}ms`);
                    this.log(error.message);
                    settleReject(error);
                    if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
                        ws.terminate();
                    }
                }, this.handshakeTimeoutMs);
                ws.on('open', () => {
                    if (!isCurrent()) {
                        ws.terminate();
                        settleReject(new Error('Relay connection superseded'));
                        return;
                    }
                    this.log('Connected to relay');
                    this.status = 'connected';
                    this.lastClose = null;
                    this.sessionUnknown = false;
                    this.reconnectingSince = null;
                    if (this.remoteConfig) {
                        remoteOpenedAt = Date.now();
                        ws.on('pong', () => {
                            if (!isCurrent()) return;
                            pingOutstanding = false;
                            pingMisses = 0;
                            if (Date.now() - remoteOpenedAt >= this.remoteStableMs) this.remoteReconnectAttempts = 0;
                        });
                        pingTimer = setInterval(() => {
                            if (!isCurrent() || ws.readyState !== WebSocket.OPEN) return;
                            if (pingOutstanding && ++pingMisses >= 2) {
                                this.log('Remote relay heartbeat expired');
                                ws.terminate();
                                return;
                            }
                            pingOutstanding = true;
                            try { ws.ping(); } catch { ws.terminate(); }
                        }, this.remoteHeartbeatIntervalMs);
                        pingTimer.unref?.();
                    }
                    this.emit('connected');
                    settleResolve();
                });
                ws.on('message', (data) => {
                    if (!isCurrent()) {
                        return;
                    }
                    try {
                        const message = JSON.parse(data.toString());
                        this.handleMessage(message);
                    }
                    catch (error) {
                        this.log(`Failed to parse message: ${error}`);
                    }
                });
                ws.on('close', (code, reasonBuffer) => {
                    if (pingTimer) clearInterval(pingTimer);
                    const reason = reasonBuffer.toString();
                    const safeReason = this.redactRemoteCredential(reason);
                    const closeInfo = handshakeFailure?.info ?? {
                        code,
                        reason: safeReason,
                        permanent: isPermanentRelayCloseCode(code),
                    };
                    const closeError = handshakeFailure?.error ?? new Error(this.formatCloseMessage(code, reason));
                    settleReject(closeError);
                    if (!isCurrent()) {
                        return;
                    }
                    this.lastClose = { code: closeInfo.code, reason: closeInfo.reason };
                    this.reconnectSuppressed = closeInfo.permanent;
                    if (!handshakeFailure) {
                        this.log(this.formatCloseMessage(code, reason));
                    }
                    this.ws = null;
                    this.reconnectingSince = null;
                    this.status = 'disconnected';
                    this.rejectPendingRequests(closeError);
                    this.clearExtensionState();
                    this.emit('disconnected', closeInfo);
                    if (!this.stopping && !this.reconnectSuppressed) {
                        this.scheduleReconnect(lifecycleEpoch);
                    }
                });
                ws.on('error', (error) => {
                    const safeError = new Error(this.redactRemoteCredential(error.message));
                    if (isCurrent()) {
                        this.log(`WebSocket error: ${safeError.message}`);
                    }
                    settleReject(safeError);
                });
                ws.on('unexpected-response', (_request, response) => {
                    const statusCode = response.statusCode ?? 0;
                    const safeError = new Error(`Relay handshake rejected with HTTP ${statusCode || 'unknown status'}`);
                    const permanent = isPermanentRelayHttpStatus(statusCode);
                    handshakeFailure = {
                        error: safeError,
                        info: { code: statusCode, reason: safeError.message, permanent },
                    };
                    if (isCurrent()) {
                        this.reconnectSuppressed = permanent;
                        this.lastClose = { code: statusCode, reason: safeError.message };
                        this.status = 'disconnected';
                        this.log(safeError.message);
                    }
                    settleReject(safeError);
                    response.resume();
                    ws.terminate();
                });
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                settleReject(new Error(this.redactRemoteCredential(message)));
            }
        });
    }
    /**
     * Schedule reconnection attempt
     */
    scheduleReconnect(lifecycleEpoch) {
        if (this.stopping || this.reconnectSuppressed || lifecycleEpoch !== this.lifecycleEpoch || this.ws) {
            return;
        }
        if (this.reconnectTimer) return;
        const delay = this.remoteConfig
            ? Math.round(Math.min(30000, this.reconnectDelayMs * 2 ** Math.min(this.remoteReconnectAttempts++, 16)) * (0.5 + Math.random() * 0.5))
            : this.reconnectDelayMs;
        this.reconnectTimer = setTimeout(async () => {
            this.reconnectTimer = null;
            if (this.stopping || this.reconnectSuppressed || lifecycleEpoch !== this.lifecycleEpoch || this.ws) {
                return;
            }
            this.log('Attempting to reconnect to relay...');
            try {
                await this.connectToRelay(lifecycleEpoch);
            }
            catch (error) {
                this.log(`Reconnect failed: ${error}`);
                this.scheduleReconnect(lifecycleEpoch);
            }
        }, delay);
    }
    /**
     * Stop the connection
     */
    async stop() {
        this.stopping = true;
        this.remoteReconnectAttempts = 0;
        ++this.shutdownEpoch;
        ++this.lifecycleEpoch;
        this.startPromise = null;
        this.clearReconnectTimer();
        this.rejectPendingRequests(new Error('Connection closed'));
        this.closeSocket();
        this.status = 'disconnected';
        this.clearExtensionState();
    }
    clearReconnectTimer() {
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
    }
    rejectPendingRequests(error) {
        for (const [, request] of this.pendingRequests) {
            clearTimeout(request.timeout);
            request.reject(error);
        }
        this.pendingRequests.clear();
    }
    closeSocket() {
        if (!this.ws) {
            return;
        }
        const ws = this.ws;
        ++this.connectionGeneration;
        this.ws = null;
        // Keep the attempt's error listener attached: terminating CONNECTING sockets
        // emits an error before close. Generation checks make both callbacks stale.
        ws.terminate();
    }
    clearExtensionState() {
        const toolsChanged = this.tools.length > 0;
        const sessionsChanged = this.sessions.length > 0;
        this.extensionConnected = false;
        this.tools = [];
        this.sessions = [];
        if (toolsChanged)
            this.emit('tools_updated', this.tools);
        if (sessionsChanged)
            this.emit('sessions_updated', this.sessions);
        this.emit('extension_status', false);
    }
    /**
     * Handle message from relay
     */
    handleMessage(message) {
        this.log(`Received: ${message.type}`);
        // G5 (#2318): the relay broadcasts this when the extension socket drops
        // or re-authenticates. Mark the session reconnecting so calls initiated
        // in the window wait out the AGE-62 grace instead of failing raw.
        if (message.type === 'extension_reconnecting') {
            this.reconnectingSince = Date.now();
            this.emit('extension_reconnecting');
            return;
        }
        // G2 (#2318): pre-close frame sent on the agent socket right before the
        // relay closes it with 4004 — the session is unknown to this relay
        // process (e.g. it restarted and wiped registrations).
        if (message.type === 'error' && !message.requestId && message.code === 'unknown_session') {
            this.sessionUnknown = true;
            this.emit('session_unknown');
            return;
        }
        // Handle extension status updates
        if (message.type === 'extension_status') {
            if (message.connected) {
                this.extensionConnected = true;
                this.sessionUnknown = false;
                this.reconnectingSince = null;
                this.emit('extension_status', true);
            }
            else {
                this.rejectPendingRequests(new Error('Extension disconnected from relay'));
                this.clearExtensionState();
            }
            return;
        }
        if (message.type === 'extension_disconnected') {
            this.reconnectingSince = null;
            this.rejectPendingRequests(new Error('Extension disconnected from relay'));
            this.clearExtensionState();
            this.emit('extension_disconnected');
            return;
        }
        // Handle responses to pending requests
        if (message.requestId) {
            const pending = this.pendingRequests.get(message.requestId);
            if (pending) {
                // Progress signals reset the timeout without completing the request.
                // The extension sends these periodically for long-running tools so
                // the client doesn't time out prematurely.
                if (message.type === 'tool_progress') {
                    clearTimeout(pending.timeout);
                    if(pending.deadlineAt!==undefined&&Date.now()>=pending.deadlineAt){this.pendingRequests.delete(message.requestId);pending.reject(Error('Read deadline reached'));return;}
                    pending.timeout = setTimeout(() => {
                        this.pendingRequests.delete(message.requestId);
                        pending.reject(new Error(`Request timed out (progress-extended)`));
                    }, Math.max(1,Math.min(pending.timeoutMs,pending.deadlineAt===undefined?pending.timeoutMs:pending.deadlineAt-Date.now())));
                    return;
                }
                if (message.type === 'error') {
                    const errorMessage = typeof message.error === 'string' ? message.error : 'Unknown relay error';
                    clearTimeout(pending.timeout);
                    this.pendingRequests.delete(message.requestId);
                    // G3 (#2318): preserve the extension's structured errorCode so
                    // callers can branch on it instead of raw message text.
                    pending.reject(new RelayRequestError(this.redactRemoteCredential(errorMessage), message.errorCode || message.code));
                }
                else {
                    let payload = message.data;
                    if (message.type === 'tool_result') {
                        payload = this.redactErrorToolResult(payload);
                    }
                    clearTimeout(pending.timeout);
                    this.pendingRequests.delete(message.requestId);
                    if (message.type === 'sessions_list') {
                        payload = Array.isArray(message.sessions) ? message.sessions : message.data;
                        this.sessions = Array.isArray(payload) ? payload : [];
                        if (!this.remoteConfig) {
                            const selected = this.resolveRequestedSessionId(this.sessions);
                            this.extensionConnected = this.sessions.some((session) => session.sessionId === selected && session.connected);
                        }
                        this.emit('sessions_updated', this.sessions);
                    }
                    pending.resolve(payload);
                }
                return;
            }
        }
        if (message.requestId) {
            return;
        }
        if (message.type === 'sessions_list') {
            this.sessions = Array.isArray(message.sessions)
                ? message.sessions
                : Array.isArray(message.data)
                    ? message.data
                    : [];
            if (!this.remoteConfig) {
                const selected = this.resolveRequestedSessionId(this.sessions);
                this.extensionConnected = this.sessions.some((session) => session.sessionId === selected && session.connected);
            }
            this.emit('sessions_updated', this.sessions);
            return;
        }
        // Handle unsolicited messages
        switch (message.type) {
            case 'tools_list':
                // A fresh tools_list means the extension (re-)registered: any
                // reconnecting window and any stale unknown-session flag are over.
                this.sessionUnknown = false;
                this.reconnectingSince = null;
                this.tools = message.data;
                if (this.remoteConfig) {
                    this.extensionConnected = true;
                }
                else if (this.sessions.length === 0) {
                    this.extensionConnected = true;
                }
                this.emit('tools_updated', this.tools);
                break;
            case 'error':
                this.log(`Error: ${message.error}`);
                break;
        }
    }
    /**
     * G5 (#2318): a call initiated during the extension_reconnecting window
     * waits out the remainder of the AGE-62 grace (10 s). If the extension
     * re-registers inside the window the flag clears and the call dispatches;
     * if the window expires, the call fails with the reconnecting state
     * surfaced in the error — never as a bare inner error.
     */
    async waitOutReconnectWindow() {
        if (this.reconnectingSince === null) {
            return;
        }
        const deadline = this.reconnectingSince + EXTENSION_RECONNECT_GRACE_MS;
        while (this.reconnectingSince !== null) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                this.reconnectingSince = null;
                throw new RelayRequestError(`Extension reconnecting: the session was reconnecting for the full ${EXTENSION_RECONNECT_GRACE_MS / 1000}s grace window and the extension did not re-register`, 'extension_reconnecting');
            }
            await new Promise((resolve) => setTimeout(resolve, Math.min(100, remaining)));
        }
    }
    /**
     * Send a message to the extension via relay and wait for response
     */
    async sendRequest(type, data, timeoutMs = 30000, maintenanceProbeSession = undefined) {
        if (!this.ws || this.status !== 'connected') {
            throw new Error('Not connected to relay');
        }
        if (type !== 'ping' && maintenanceProbeSession === undefined) {
            await this.waitOutReconnectWindow();
        }
        if (!this.ws || this.status !== 'connected') {
            throw new Error('Not connected to relay');
        }
        const requestId = `req_${++this.requestIdCounter}`;
        const hardReadDeadline = type==='call_tool' && ['list_pages','web_fetch','take_snapshot','list_network_requests','get_network_request','list_console_messages'].includes(data?.name);
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                this.pendingRequests.delete(requestId);
                reject(new Error(`Request timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            this.pendingRequests.set(requestId, {
                resolve: resolve,
                reject,
                timeout,
                timeoutMs,
                deadlineAt:hardReadDeadline?Date.now()+timeoutMs:undefined,
            });
            try {
                const enrichedData = maintenanceProbeSession===undefined?this.withSessionSelection(data):{...data,sessionId:maintenanceProbeSession};
                const message = { type, requestId, data: enrichedData };
                this.ws.send(JSON.stringify(message));
                this.log(`Sent: ${type} (${requestId})`);
            } catch (error) { clearTimeout(timeout); this.pendingRequests.delete(requestId); reject(error); }
        });
    }
    getSelectedSessionId(){return this.remoteConfig?null:this.resolveRequestedSessionId(this.sessions)??null;}
    async recoverMaintenanceSession(operationId,extensionId,oldBoot,revision){
        if(this.remoteConfig||!this.localSessionConfig.sessionId||typeof operationId!=='string'||!/^[0-9a-f-]{36}$/i.test(operationId))throw Error('Maintenance session recovery not available');
        const sessions=await this.listSessions(1800);
        const candidates=sessions.filter(x=>x.connected&&/^session_[0-9]+$/.test(x.sessionId));
        if(candidates.length>8)throw Error('Ambiguous relay sessions');
        const results=await Promise.all(candidates.map(async s=>{try{
          const r=await this.sendRequest('call_tool',{name:'maintenance_extension_status',arguments:{}},1800,s.sessionId);
          if(r?.isError)return null;const v=JSON.parse((r.content??[]).filter(x=>x.type==='text').map(x=>x.text).join('\n'));
          if(v.extensionId===extensionId&&v.revision===revision&&v.lastReload?.id===operationId&&(!oldBoot||v.boot!==oldBoot))return {s,v};
        }catch{}return null;}));
        const matches=results.filter(Boolean);if(matches.length!==1)return null;
        const {s,v}=matches[0];this.localSessionConfig.sessionId=s.sessionId;this.extensionConnected=true;
        await this.refreshTools(2500);
        return v;
    }
    withSessionSelection(data) {
        if (this.remoteConfig) {
            return data;
        }
        const sessionId = this.resolveRequestedSessionId(this.sessions);
        if (!sessionId) {
            return data;
        }
        return {
            ...(data || {}),
            sessionId,
        };
    }
    resolveRequestedSessionId(sessions) {
        if (this.localSessionConfig.sessionId) {
            return this.localSessionConfig.sessionId;
        }
        const firstConnected = sessions.find((session) => session.connected);
        return firstConnected?.sessionId;
    }
    getRequestedSessionConnectionError(sessions = this.sessions) {
        if (this.remoteConfig || !this.localSessionConfig.sessionId || sessions.length === 0) {
            return undefined;
        }
        const requested = this.localSessionConfig.sessionId;
        const matched = sessions.find((session) => session.sessionId === requested);
        if (!matched || !matched.connected) {
            return `No browser session connected for sessionId=${requested}`;
        }
        return undefined;
    }
    getConnectionErrorMessage() {
        if (this.remoteConfig) {
            // G2 (#2318): decode the 4004/unknown_session case into its actual
            // meaning instead of surfacing the bare close reason.
            if (this.isSessionUnknown()) {
                return UNKNOWN_SESSION_MESSAGE;
            }
            if (this.lastClose) {
                return `${this.formatCloseMessage(this.lastClose.code, this.lastClose.reason)}. ${NO_CONNECTION_REMOTE_MESSAGE}`;
            }
            return NO_CONNECTION_REMOTE_MESSAGE;
        }
        return this.getRequestedSessionConnectionError() || NO_CONNECTION_MESSAGE;
    }
    /**
     * Refresh available tools from extension
     */
    async refreshTools(timeoutMs = 30_000) {
        const tools = await this.sendRequest('list_tools', undefined, timeoutMs);
        this.tools = tools;
        return tools;
    }
    async listSessions(timeoutMs = 5_000) {
        if (this.remoteConfig) {
            const session = {
                connected: this.extensionConnected,
                toolCount: this.tools.length,
            };
            this.sessions = [session];
            return this.sessions;
        }
        const sessions = await this.sendRequest('list_sessions', undefined, timeoutMs);
        this.sessions = Array.isArray(sessions) ? sessions : [];
        const selected = this.resolveRequestedSessionId(this.sessions);
        this.extensionConnected = this.sessions.some((session) => session.sessionId === selected && session.connected);
        return this.sessions;
    }
    /**
     * Wait briefly for a tools update event without forcing a request.
     * This keeps MCP startup responsive when extension announces tools asynchronously.
     */
    async waitForToolsUpdate(timeoutMs = 1_500) {
        if (this.tools.length > 0) {
            return this.tools;
        }
        let resolved = false;
        return new Promise((resolve) => {
            const cleanup = () => {
                clearTimeout(timer);
                this.off('tools_updated', onToolsUpdated);
                this.off('extension_disconnected', onExtensionDisconnected);
            };
            const onToolsUpdated = (tools) => {
                if (resolved)
                    return;
                resolved = true;
                cleanup();
                resolve(tools);
            };
            const onExtensionDisconnected = () => {
                if (resolved)
                    return;
                resolved = true;
                cleanup();
                resolve(this.tools);
            };
            const timer = setTimeout(() => {
                if (resolved)
                    return;
                resolved = true;
                cleanup();
                resolve(this.tools);
            }, timeoutMs);
            this.on('tools_updated', onToolsUpdated);
            this.on('extension_disconnected', onExtensionDisconnected);
        });
    }
    /**
     * Get cached list of available tools
     */
    getTools() {
        return this.tools;
    }
    getSessions() {
        return this.sessions;
    }
    /**
     * Call a tool on the extension
     */
    async callTool(name, args, timeoutMs) {
        return this.sendRequest('call_tool', { name, arguments: args }, timeoutMs);
    }
    /**
     * Check if extension is connected (via relay)
     */
    isConnected() {
        return this.status === 'connected' && this.extensionConnected;
    }
    /**
     * Get connection status
     */
    getStatus() {
        return this.status;
    }
    /**
     * Check if extension is connected to relay
     */
    isExtensionConnected() {
        return this.extensionConnected;
    }
    /** True when the relay told us (pre-close frame or the 4004 close itself) that this session is unknown to its process (#2318 G2). */
    isSessionUnknown() {
        return this.sessionUnknown || this.lastClose?.code === 4004;
    }
    /** True while inside the AGE-62 reconnect grace after an extension_reconnecting broadcast (#2318 G5). */
    isExtensionReconnecting() {
        return this.reconnectingSince !== null
            && Date.now() - this.reconnectingSince < EXTENSION_RECONNECT_GRACE_MS;
    }
    getLastProbeDurationMs() {
        return this.lastProbeDurationMs;
    }
    /**
     * G1 responsiveness probe (#2318): a `ping` through the dispatcher path
     * (agent -> relay -> extension, answered by the extension's own message
     * handler) with a hard 3 s deadline. Socket state alone never counts as
     * responsive; during the reconnecting window the probe is not attempted.
     */
    async probeExtensionResponsive(timeoutMs = EXTENSION_PROBE_TIMEOUT_MS) {
        if (!this.ws || this.status !== 'connected' || !this.extensionConnected) {
            return false;
        }
        if (this.isExtensionReconnecting()) {
            return false;
        }
        const startedAt = Date.now();
        try {
            await this.sendRequest('ping', undefined, timeoutMs);
            this.lastProbeDurationMs = Date.now() - startedAt;
            return true;
        }
        catch {
            this.lastProbeDurationMs = Date.now() - startedAt;
            return false;
        }
    }
    /**
     * The single liveness state an agent may report (#2318 G1): exactly one of
     * unknown-session / known-offline / connected-responsive /
     * connected-unresponsive. Never connected-responsive during the
     * reconnecting window (G5).
     */
    async measureExtensionState() {
        if (this.isSessionUnknown()) {
            return 'unknown-session';
        }
        if (!this.extensionConnected) {
            return 'known-offline';
        }
        if (this.isExtensionReconnecting()) {
            return 'connected-unresponsive';
        }
        return (await this.probeExtensionResponsive())
            ? 'connected-responsive'
            : 'connected-unresponsive';
    }
    /**
     * Log message if debug is enabled
     */
    log(message) {
        if (this.debug) {
            console.error(`[vibebrowser-mcp] ${this.redactRemoteCredential(message)}`);
        }
    }
    redactRemoteCredential(message) {
        return redactRemoteTarget(message, this.remoteConfig ? this.getRelayUrl() : undefined);
    }
    redactErrorToolResult(payload) {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return payload;
        }
        const result = payload;
        if (result.isError !== true && result.success !== false) {
            return payload;
        }
        return this.redactUnknownStrings(result);
    }
    redactUnknownStrings(value) {
        if (typeof value === 'string') {
            return this.redactRemoteCredential(value);
        }
        if (Array.isArray(value)) {
            return value.map((entry) => this.redactUnknownStrings(entry));
        }
        if (value && typeof value === 'object') {
            return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, this.redactUnknownStrings(entry)]));
        }
        return value;
    }
    redactErrorMessage(message) {
        return this.redactRemoteCredential(message);
    }
    formatCloseMessage(code, reason) {
        const safeReason = this.redactRemoteCredential(reason.trim());
        return safeReason
            ? `Relay connection closed (code ${code}: ${safeReason})`
            : `Relay connection closed (code ${code})`;
    }
}
//# sourceMappingURL=connection.js.map