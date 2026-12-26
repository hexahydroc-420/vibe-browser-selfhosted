import crypto from 'node:crypto';

export function resolveExpectedToken(overrideToken = undefined) {
  const raw = overrideToken !== undefined ? overrideToken : process.env.VIBE_LOCAL_AUTH_TOKEN;
  if (typeof raw !== 'string') return '';
  return raw.trim();
}

export function verifyLocalBearer(authHeader, expectedToken = undefined) {
  const expected = resolveExpectedToken(expectedToken);
  if (!expected) {
    return { ok: true, mode: 'disabled' };
  }
  if (typeof authHeader !== 'string') {
    return { ok: false, mode: 'enforced', reason: 'missing_header' };
  }
  const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!m) {
    return { ok: false, mode: 'enforced', reason: 'invalid_scheme' };
  }
  const provided = m[1].trim();
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) {
    return { ok: false, mode: 'enforced', reason: 'token_mismatch' };
  }
  const matched = crypto.timingSafeEqual(a, b);
  return matched
    ? { ok: true, mode: 'enforced' }
    : { ok: false, mode: 'enforced', reason: 'token_mismatch' };
}

export function localAuthStatus() {
  const enabled = resolveExpectedToken().length > 0;
  return {
    enabled,
    mode: enabled ? 'bearer_required' : 'loopback_open',
    envVar: 'VIBE_LOCAL_AUTH_TOKEN',
  };
}
