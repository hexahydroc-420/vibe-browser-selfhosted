import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const prefPath = process.env.VIBE_SESSION_PREF_FILE || path.join(os.homedir(), '.config', 'vibe-browser', 'preferred-local-session.txt');
const ws = new WebSocket('ws://127.0.0.1:19888');
let sessions = [];
const pageCounts = new Map();
let done = false;
function finish(ok) {
  if (done) return;
  done = true;
  const active = sessions.filter(s => s.connected && typeof s.sessionId === 'string');
  const pref = fs.existsSync(prefPath) ? fs.readFileSync(prefPath, 'utf8').trim() : '';
  // Retain the known profile session while available. Never guess across multiple unknown profiles.
  const pinned = active.find(s => s.sessionId === pref);
  const selected = pinned ?? (active.length === 1 ? active[0] : undefined);
  if (!selected && active.length > 1) console.error('Multiple browser sessions; explicit preferred session required.');
  try { ws.close(); } catch {}
  if (!ok || !selected || (pageCounts.get(selected.sessionId) ?? 0) <= 0) process.exitCode = 2;
  else {
    if ((pageCounts.get(selected.sessionId) ?? 0) > 0) {
      fs.mkdirSync(path.dirname(prefPath), { recursive: true });
      fs.writeFileSync(prefPath, selected.sessionId, {encoding: 'utf8', mode: 0o600});
    }
    process.stdout.write(selected.sessionId + '\n');
  }
}
const watchdog = setTimeout(() => finish(sessions.length > 0 && pageCounts.size === sessions.length), 7000);
ws.addEventListener('open', () => ws.send(JSON.stringify({type: 'list_sessions', requestId: 'select_sessions'})));
ws.addEventListener('message', e => {
  try {
    const msg = JSON.parse(e.data);
    if (msg.type === 'sessions_list' && msg.requestId === 'select_sessions') {
      sessions = (msg.sessions || []).filter(s => s.connected);
      if (!sessions.length) { clearTimeout(watchdog); finish(false); return; }
      sessions.forEach((s, i) => ws.send(JSON.stringify({type: 'call_tool', requestId: 'select_pages_' + i,
        data: {name: 'list_pages', arguments: {}, sessionId: s.sessionId}})));
    } else if (typeof msg.requestId === 'string' && msg.requestId.startsWith('select_pages_')) {
      const i = Number(msg.requestId.slice('select_pages_'.length));
      const id = sessions[i]?.sessionId;
      if (!id || pageCounts.has(id)) return;
      const responseText = (msg.data?.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n');
      pageCounts.set(id, Number(responseText.match(/^Found (\d+) page\(s\)/)?.[1] || 0));
      if (pageCounts.size === sessions.length) { clearTimeout(watchdog); finish(true); }
    }
  } catch { clearTimeout(watchdog); finish(false); }
});
ws.addEventListener('error', () => {clearTimeout(watchdog); finish(false);});