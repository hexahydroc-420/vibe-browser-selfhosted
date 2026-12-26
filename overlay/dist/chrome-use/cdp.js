const WS_OPEN = 1;
export class Cdp {
    ws;
    nextId = 1;
    pending = new Map();
    listeners = new Map();
    openPromise;
    isClosed = false;
    constructor(ws) {
        this.ws = ws;
        this.openPromise = new Promise((resolve, reject) => {
            ws.addEventListener('open', () => resolve(), { once: true });
            ws.addEventListener('error', () => reject(new Error('WebSocket connection error')), { once: true });
        });
        ws.addEventListener('message', (ev) => this.onMessage(String(ev.data)));
        ws.addEventListener('close', () => {
            this.isClosed = true;
            for (const { reject } of this.pending.values())
                reject(new Error('CDP connection closed'));
            this.pending.clear();
        });
    }
    /** Connect to a browser-level ws endpoint and resolve once the socket is open. */
    static async connect(wsEndpoint, timeoutMs = 10_000, wsFactory) {
        const make = wsFactory ?? ((url) => new WebSocket(url));
        const ws = make(wsEndpoint);
        const client = new Cdp(ws);
        try {
            await withTimeout(client.openPromise, timeoutMs, `CDP connect timed out after ${timeoutMs}ms`);
        }
        catch (err) {
            // Close the dangling socket so it stops keeping the Node event loop alive
            // (otherwise the one-shot CLI hangs after printing the error).
            client.close();
            throw err;
        }
        return client;
    }
    get connected() {
        return !this.isClosed && this.ws.readyState === WS_OPEN;
    }
    onMessage(raw) {
        let msg;
        try {
            msg = JSON.parse(raw);
        }
        catch {
            return;
        }
        if (typeof msg.id === 'number') {
            const p = this.pending.get(msg.id);
            if (!p)
                return;
            this.pending.delete(msg.id);
            if (msg.error)
                p.reject(new Error(`${msg.error.message ?? 'CDP error'} (code ${msg.error.code ?? '?'})`));
            else
                p.resolve(msg.result);
            return;
        }
        if (typeof msg.method === 'string') {
            const set = this.listeners.get(msg.method);
            if (set) {
                for (const fn of set) {
                    try {
                        fn(msg.params, msg.sessionId);
                    }
                    catch {
                        /* listener errors are non-fatal */
                    }
                }
            }
        }
    }
    send(method, params = {}, sessionId) {
        if (this.isClosed)
            return Promise.reject(new Error('CDP connection closed'));
        const id = this.nextId++;
        const payload = { id, method, params };
        if (sessionId)
            payload.sessionId = sessionId;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve: resolve, reject });
            try {
                this.ws.send(JSON.stringify(payload));
            }
            catch (e) {
                this.pending.delete(id);
                reject(e instanceof Error ? e : new Error(String(e)));
            }
        });
    }
    on(method, handler) {
        let set = this.listeners.get(method);
        if (!set) {
            set = new Set();
            this.listeners.set(method, set);
        }
        set.add(handler);
        return () => set.delete(handler);
    }
    close() {
        this.isClosed = true;
        try {
            this.ws.close();
        }
        catch {
            /* ignore */
        }
    }
}
function withTimeout(p, ms, message) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(message)), ms);
        p.then((v) => {
            clearTimeout(timer);
            resolve(v);
        }, (e) => {
            clearTimeout(timer);
            reject(e);
        });
    });
}
//# sourceMappingURL=cdp.js.map