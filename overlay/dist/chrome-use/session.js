/** A page target we are willing to drive (skip devtools/extension surfaces). */
function drivable(t) {
    return (t.type === 'page' &&
        !t.url.startsWith('devtools://') &&
        !t.url.startsWith('chrome-extension://'));
}
export class SessionManager {
    cdp;
    tabs = new Map();
    activeTargetId = null;
    /** Sessions attached this connection, detached on dispose() to keep Chrome clean. */
    attached = new Set();
    /** Monotonic counter for stable tab ids — a target keeps its id for the whole
     * connection so a cached `tN` never silently points at a different tab. */
    tabSeq = 0;
    constructor(cdp) {
        this.cdp = cdp;
    }
    async pages() {
        const { targetInfos } = await this.cdp.send('Target.getTargets');
        return targetInfos.filter(drivable);
    }
    async attach(targetId) {
        const { sessionId } = await this.cdp.send('Target.attachToTarget', {
            targetId,
            flatten: true,
        });
        this.attached.add(sessionId);
        return sessionId;
    }
    /** Detach every session this connection created (best-effort). */
    async dispose() {
        for (const sessionId of this.attached) {
            try {
                await this.cdp.send('Target.detachFromTarget', { sessionId });
            }
            catch {
                /* ignore */
            }
        }
        this.attached.clear();
        this.tabs.clear();
    }
    async syncTabs() {
        const pages = await this.pages();
        const seen = new Set();
        for (const p of pages) {
            seen.add(p.targetId);
            const existing = this.tabs.get(p.targetId);
            if (existing) {
                // Keep the existing tabId stable — only refresh the URL. Renumbering by
                // enumeration order here would shift ids when Chrome reorders/closes tabs.
                existing.url = p.url;
                continue;
            }
            const sessionId = await this.attach(p.targetId);
            this.tabs.set(p.targetId, {
                targetId: p.targetId,
                sessionId,
                url: p.url,
                tabId: 't' + ++this.tabSeq,
                refRegistry: new Map(),
            });
        }
        for (const targetId of [...this.tabs.keys()]) {
            if (!seen.has(targetId))
                this.tabs.delete(targetId);
        }
        if (this.activeTargetId && !this.tabs.has(this.activeTargetId))
            this.activeTargetId = null;
    }
    async getActiveTab() {
        await this.syncTabs();
        if (!this.tabs.size)
            throw new Error('No page open in Chrome');
        if (!this.activeTargetId || !this.tabs.has(this.activeTargetId)) {
            this.activeTargetId = [...this.tabs.keys()][0];
        }
        return this.tabs.get(this.activeTargetId);
    }
    async getTab(idOrIndex) {
        if (!this.tabs.size)
            await this.syncTabs();
        for (const t of this.tabs.values())
            if (t.tabId === idOrIndex)
                return t;
        const n = Number(idOrIndex);
        if (!Number.isNaN(n))
            return [...this.tabs.values()][n];
        return undefined;
    }
    setActive(targetId) {
        this.activeTargetId = targetId;
    }
    async newTab(url) {
        const { targetId } = await this.cdp.send('Target.createTarget', {
            url: url || 'about:blank',
        });
        const sessionId = await this.attach(targetId);
        this.setActive(targetId);
        const tab = {
            targetId,
            sessionId,
            url: url || 'about:blank',
            tabId: 't' + ++this.tabSeq,
            refRegistry: new Map(),
        };
        this.tabs.set(targetId, tab);
        return tab;
    }
    async closeTab(targetId) {
        await this.cdp.send('Target.closeTarget', { targetId });
        this.tabs.delete(targetId);
        if (this.activeTargetId === targetId)
            this.activeTargetId = null;
    }
}
//# sourceMappingURL=session.js.map