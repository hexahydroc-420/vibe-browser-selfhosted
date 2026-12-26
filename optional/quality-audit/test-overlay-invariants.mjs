import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const archiveDiff = await import(pathToFileURL(path.join(REPO_ROOT, 'overlay/dist/archive-diff.mjs')).href);

test('all JS/MJS files in overlay/dist, optional, and scripts pass recursive node --check syntax validation', () => {
  const roots = ['overlay/dist', 'optional/cloudflare-oauth-gateway/src', 'optional/cloudflare-oauth-gateway/tests', 'optional/quality-audit', 'scripts'];
  let checked = 0;
  function walkCheck(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === 'dist' && dir.endsWith('installer')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { walkCheck(full); continue; }
      if (!/\.(js|mjs)$/.test(ent.name)) continue;
      execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
      checked++;
    }
  }
  for (const rel of roots) walkCheck(path.join(REPO_ROOT, rel));
  assert.ok(checked >= 55, `Expected >= 55 JS/MJS files checked, got ${checked}`);
});

test('overlay/dist source modules contain no eval, new Function, or redirect:follow regressions', () => {
  const distDir = path.join(REPO_ROOT, 'overlay/dist');
  const violations = [];
  for (const ent of fs.readdirSync(distDir, { withFileTypes: true })) {
    if (!ent.isFile() || !/\.(js|mjs)$/.test(ent.name)) continue;
    if (ent.name === 'research-public.bundle.mjs') continue;
    const raw = fs.readFileSync(path.join(distDir, ent.name), 'utf8');
    // Strip block and line comments so security rationale comments do not false-positive
    const txt = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    if (/\beval\s*\(/.test(txt)) violations.push({ file: ent.name, rule: 'no-eval' });
    if (/\bnew\s+Function\s*\(/.test(txt)) violations.push({ file: ent.name, rule: 'no-new-function' });
    if (/redirect\s*:\s*['"]follow['"]/.test(txt)) violations.push({ file: ent.name, rule: 'no-redirect-follow' });
  }
  assert.deepEqual(violations, []);
});

test('archive-diff.mjs satisfies conservation, reflexivity, CRLF normalization, and maxDiffChars bounds', () => {
  const id = archiveDiff.diffArchivedTexts('alpha\r\nbeta\ngamma', 'alpha\nbeta\ngamma');
  assert.equal(id.identical, true);
  assert.equal(id.stats.similarityRatio, 1);
  assert.equal(id.unifiedDiff, '');

  const a = ['h1', 'dup', 'dup', 'keep', 'old-1', 'old-2', 'tail'].join('\n');
  const b = ['h1', 'dup', 'ins', 'dup', 'keep', 'new-1', 'tail'].join('\n');
  const diff = archiveDiff.diffArchivedTexts(a, b, { contextLines: 1, maxDiffChars: 4096 });
  assert.equal(diff.identical, false);
  assert.equal(diff.stats.unchangedLines + diff.stats.removedLines, diff.stats.beforeLines);
  assert.equal(diff.stats.unchangedLines + diff.stats.addedLines, diff.stats.afterLines);
  assert.match(diff.unifiedDiff, /\+ ins/);
  assert.match(diff.unifiedDiff, /- old-1/);
  assert.match(diff.unifiedDiff, /\+ new-1/);

  const bigA = Array.from({ length: 200 }, (_, i) => `before-line-${i}-xxxxxxxxxxxx`).join('\n');
  const bigB = Array.from({ length: 200 }, (_, i) => `after-line-${i}-yyyyyyyyyyyy`).join('\n');
  const trunc = archiveDiff.diffArchivedTexts(bigA, bigB, { maxDiffChars: 1024, contextLines: 1 });
  assert.equal(trunc.truncated, true);
  assert.ok(trunc.unifiedDiff.length <= 1024);
});

test('connection.js includes remote relay liveness contracts (PR #162)', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'overlay/dist/connection.js'), 'utf8');
  for (const token of [
    'EXTENSION_PROBE_TIMEOUT_MS',
    'EXTENSION_RECONNECT_GRACE_MS',
    'UNKNOWN_SESSION_MESSAGE',
    'class RelayRequestError',
    'extension_reconnecting',
    'unknown_session',
    'waitOutReconnectWindow(',
    'probeExtensionResponsive(',
    'measureExtensionState(',
    'isSessionUnknown(',
    'isExtensionReconnecting(',
  ]) {
    assert.ok(src.includes(token), `Missing expected relay liveness token: ${token}`);
  }
});

test('standalone package.json has zero @vibebrowser/mcp overwrite dependency and NOTICE + core entrypoints exist', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies?.['@vibebrowser/mcp'], undefined);
  assert.equal(pkg.optionalDependencies?.['@vibebrowser/mcp'], undefined);
  assert.equal(pkg.devDependencies?.['@vibebrowser/mcp'], undefined);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'NOTICE')), true);
  for (const f of ['browser-cli.js', 'browser-main.js', 'chrome-use-connection.js', 'cli.js', 'devtools-fallback.js', 'index.js', 'ollama.js', 'relay-daemon.js', 'types.js', 'version.js']) {
    assert.equal(fs.existsSync(path.join(REPO_ROOT, 'overlay/dist', f)), true, `Missing standalone entrypoint: ${f}`);
  }
});

test('auth-recovery-policy.json ships with an empty services list in public distribution', () => {
  const policy = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'overlay/dist/auth-recovery-policy.json'), 'utf8'));
  assert.deepEqual(policy.services, []);
});

test('repository privacy & sanitization gate: zero hardcoded local user paths, personal GAS URLs, real Access domains, or tokens', () => {
  const forbidden = [
    /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\(?!<)/i,
    /[D-Z]:\\(?:UserSoftware|Users)\\/i,
    /C:[/\\]Apps[/\\]vibe-cloudflare/i,
    /https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,}/i,
    /https:\/\/(?!your-team\.|example\.)[a-z0-9-]+\.cloudflareaccess\.com/i,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /(?<![A-Za-z0-9_-])sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{40,}/,
    /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{45,})/,
    /(?<![A-Za-z0-9_-])eyJhIjoi[A-Za-z0-9_+/=-]{70,}/,
  ];
  const violations = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(full); continue; }
      if (!/\.(js|mjs|cjs|ts|json|jsonc|ps1|py|md|yml|yaml)$/i.test(ent.name)) continue;
      if (full === fileURLToPath(import.meta.url)) continue;
      const txt = fs.readFileSync(full, 'utf8');
      for (const rx of forbidden) {
        if (rx.test(txt)) violations.push({ file: path.relative(REPO_ROOT, full), pattern: rx.toString() });
      }
    }
  }
  walk(REPO_ROOT);
  assert.deepEqual(violations, []);
});
