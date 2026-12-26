/** True when `selector` is a snapshot element ref like "@e1". */
export function isRef(selector) {
    return /^@e\d+$/.test(selector);
}
/** Resolve a selector against a tab, returning a remote {@link ResolvedElement}. */
export async function resolve(cdp, tab, selector) {
    if (isRef(selector))
        return resolveRef(cdp, tab, selector);
    if (selector.startsWith('text='))
        return resolveText(cdp, tab, selector.slice('text='.length));
    return resolveCss(cdp, tab, selector);
}
/** Resolve a `@eN` ref via the page-side ref registry installed by snapshot. */
async function resolveRef(cdp, tab, selector) {
    const index = parseInt(selector.slice(2), 10) - 1; // "@e1" → index 0
    const expression = `(window.__chromeUseRefs ? window.__chromeUseRefs[${index}] : '__NO_SNAPSHOT__')`;
    const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: false, objectGroup: 'chrome-use' }, tab.sessionId);
    const result = res?.result;
    if (result?.type === 'string' && result.value === '__NO_SNAPSHOT__') {
        throw new Error('No snapshot for this page — run snapshot first');
    }
    if (!result || result.subtype === 'null' || result.type === 'undefined' || !result.objectId) {
        throw new Error(`Stale ref ${selector} — the page changed; re-run snapshot`);
    }
    return { objectId: result.objectId };
}
/** Resolve `text=…` to the deepest visible element containing the substring. */
async function resolveText(cdp, tab, needle) {
    const expression = `(() => {
    const needle = ${JSON.stringify(needle)};
    const isVisible = (el) => {
      if (!(el instanceof Element)) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      if (el.offsetParent === null && cs.position !== 'fixed') return false;
      return true;
    };
    let best = null;
    let bestDepth = -1;
    const walk = (el, depth) => {
      const tag = el.tagName ? el.tagName.toLowerCase() : '';
      if (tag === 'script' || tag === 'style') return;
      const text = (el.textContent || '').trim();
      if (text.includes(needle) && isVisible(el) && depth > bestDepth) {
        best = el; bestDepth = depth;
      }
      for (const child of el.children) walk(child, depth + 1);
    };
    walk(document.body, 0);
    return best;
  })()`;
    const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: false, objectGroup: 'chrome-use' }, tab.sessionId);
    const objectId = res?.result?.objectId;
    if (!objectId)
        throw new Error(`No element matching text=${needle}`);
    return { objectId };
}
/** Resolve a CSS selector via document.querySelector. */
async function resolveCss(cdp, tab, selector) {
    const expression = `document.querySelector(${JSON.stringify(selector)})`;
    const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: false, objectGroup: 'chrome-use' }, tab.sessionId);
    const objectId = res?.result?.objectId;
    if (!objectId)
        throw new Error(`No element matching selector: ${selector}`);
    return { objectId };
}
//# sourceMappingURL=selectors.js.map