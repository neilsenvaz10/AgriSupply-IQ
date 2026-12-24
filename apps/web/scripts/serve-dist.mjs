/**
 * Zero-dependency production static server for `apps/web/dist`.
 *
 * Serves compiled static files ONLY (never Vite dev server), enforces path-traversal protection,
 * SPA fallback to `index.html`, immutable caching for hashed `/assets/*`, `no-cache` for
 * `index.html`, and strict security headers including HSTS and CSP.
 *
 * Environment variables:
 *   WEB_HOST            Bind address (default: 0.0.0.0)
 *   WEB_PORT            Listening port (default: 8080)
 *   CSP_API_ORIGIN      Exact HTTPS API origin to inject into CSP connect-src (required if set in prod)
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST_DIR = resolve(fileURLToPath(new URL('../dist', import.meta.url)));
const HOST = process.env['WEB_HOST']?.trim() || '0.0.0.0';
const PORT = Number(process.env['WEB_PORT'] || 8080);

const API_ORIGIN = (() => {
  const raw = (process.env['CSP_API_ORIGIN'] || process.env['VITE_API_BASE_URL'] || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.origin : '';
  } catch {
    return '';
  }
})();

const CONNECT_SRC = [
  "'self'",
  ...(API_ORIGIN ? [API_ORIGIN] : []),
  'https://identitytoolkit.googleapis.com',
  'https://securetoken.googleapis.com',
  'https://firebaseinstallations.googleapis.com',
  'https://www.googleapis.com',
  'https://www.google.com/recaptcha/',
].join(' ');

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/ https://apis.google.com",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: https://www.gstatic.com",
  'frame-src https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/ https://*.firebaseapp.com',
  `connect-src ${CONNECT_SRC}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  'upgrade-insecure-requests',
].join('; ');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const BLOCKED_FILES = new Set(['/_headers', '/_redirects']);

function setSecurityHeaders(res) {
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Content-Security-Policy', CSP);
}

function sendFile(res, filePath, cacheControl, headOnly) {
  const mime = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
  const stat = statSync(filePath);
  setSecurityHeaders(res);
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Length', String(stat.size));
  res.setHeader('Cache-Control', cacheControl);
  res.statusCode = 200;
  if (headOnly) {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
}

const server = createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    setSecurityHeaders(res);
    res.setHeader('Allow', 'GET, HEAD');
    res.statusCode = 405;
    res.end('Method Not Allowed');
    return;
  }
  const headOnly = req.method === 'HEAD';
  const rawPath = (req.url || '/').split('?')[0];
  if (rawPath === '/healthz') {
    setSecurityHeaders(res);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 200;
    res.end(headOnly ? undefined : JSON.stringify({ status: 'ok', service: 'fasalytics-web' }));
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    setSecurityHeaders(res);
    res.statusCode = 400;
    res.end('Bad Request');
    return;
  }
  if (decoded.includes('\0') || BLOCKED_FILES.has(decoded)) {
    setSecurityHeaders(res);
    res.statusCode = 404;
    res.end('Not Found');
    return;
  }

  const normalized = normalize(decoded).replace(/^(\.\.[/\\])+/, '');
  const candidate = resolve(join(DIST_DIR, normalized));
  if (
    !candidate.startsWith(`${DIST_DIR}/`) &&
    !candidate.startsWith(`${DIST_DIR}\\`) &&
    candidate !== DIST_DIR
  ) {
    setSecurityHeaders(res);
    res.statusCode = 404;
    res.end('Not Found');
    return;
  }

  if (decoded !== '/' && existsSync(candidate) && statSync(candidate).isFile()) {
    const isAsset = decoded.startsWith('/assets/');
    sendFile(
      res,
      candidate,
      isAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
      headOnly,
    );
    return;
  }

  // If a missing static asset was requested (with a file extension), return 404 rather than HTML.
  if (decoded.startsWith('/assets/') || extname(decoded) !== '') {
    setSecurityHeaders(res);
    res.statusCode = 404;
    res.end('Not Found');
    return;
  }

  const indexFile = join(DIST_DIR, 'index.html');
  sendFile(res, indexFile, 'no-cache', headOnly);
});

server.listen(PORT, HOST, () => {
  process.stdout.write(
    `${JSON.stringify({ time: new Date().toISOString(), level: 'info', msg: 'web static server listening', host: HOST, port: PORT, apiOriginConfigured: API_ORIGIN !== '' })}\n`,
  );
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
  });
}
