// A form POST followed by Google's relay redirects can be blocked by CSP form-action
// in Chromium. A fresh document navigation is not part of the form redirect chain.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function validateRedirectTarget(redirectTo) {
  if (typeof redirectTo !== 'string' || !redirectTo || /[\r\n]/.test(redirectTo)) {
    throw new Error('Invalid redirect URI');
  }
  const target = new URL(redirectTo);
  const isHttps = target.protocol === 'https:';
  const isLoopbackHttp = target.protocol === 'http:' && LOOPBACK_HOSTS.has(target.hostname.toLowerCase());
  if (!isHttps && !isLoopbackHttp) {
    throw new Error(`Unsupported redirect URI scheme: ${target.protocol}`);
  }
  return target;
}

export function redirectAfterConsent(redirectTo, headers) {
  const target = validateRedirectTarget(redirectTo);
  if (target.protocol !== 'https:' || target.hostname !== 'oauth-redirect.googleusercontent.com') {
    headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers });
  }

  const safeUrl = redirectTo.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
  headers.delete('Location');
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Content-Security-Policy', "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");

  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="0;url=${safeUrl}"><title>認証を完了しています</title></head><body><p>認証を完了しています。画面が切り替わらない場合は<a href="${safeUrl}" rel="noreferrer">こちらから続行</a>してください。</p></body></html>`;
  return new Response(html, { status: 200, headers });
}
