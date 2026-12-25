import test from 'node:test';
import assert from 'node:assert/strict';
import { redirectAfterConsent } from '../src/consent-redirect.js';

const cookie = '__Host-oauth-consent-123=abc; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0';
test('Gemini redirect becomes a clean top-level navigation and keeps the library cookie', async () => {
  const redirectTo = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-x?code=example&state=an_example';
  const result = redirectAfterConsent(redirectTo, new Headers({ 'Set-Cookie': cookie, Location: redirectTo }));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('Location'), null);
  assert.equal(result.headers.get('Set-Cookie'), cookie);
  assert.equal(result.headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.equal(result.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
  assert.equal(result.headers.get('Referrer-Policy'), 'no-referrer');
  assert.match(result.headers.get('Content-Security-Policy'), /form-action 'none'/);
  const html = await result.text();
  assert.match(html, /http-equiv="refresh"/);
  assert.match(html, /oauth-redirect\.googleusercontent\.com/);
  assert.match(html, /code=example&#38;state=an_example/);
  assert.match(html, /rel="noreferrer"/);
});

test('other OAuth redirect destinations preserve the existing 302 response', () => {
  for (const redirectTo of [
    'https://chatgpt.com/connector_platform_oauth_redirect?code=x',
    'http://127.0.0.1:43000/callback?code=x',
    'http://localhost:8765/callback?code=x',
    'http://[::1]:8765/callback?code=x',
    'https://oauth-redirect.googleusercontent.com.evil.test/cb',
  ]) {
    const result = redirectAfterConsent(redirectTo, new Headers({ 'Set-Cookie': cookie }));
    assert.equal(result.status, 302);
    assert.equal(result.headers.get('Location'), redirectTo);
    assert.equal(result.headers.get('Set-Cookie'), cookie);
  }
});

test('dangerous schemes, HTTP downgrade, and header injection are rejected', () => {
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'http://oauth-redirect.googleusercontent.com/r/downgrade',
    'http://evil.example/callback',
    'https://chatgpt.com/cb\r\nSet-Cookie: evil=1',
    '',
    '//evil.example/cb',
  ]) {
    assert.throws(() => redirectAfterConsent(bad, new Headers({ 'Set-Cookie': cookie })));
  }
});
