// API Gateway: satu pintu masuk. Autentikasi JWT, rate limiting, routing, correlation-id, timeout, serving UI.
// Endpoint /internal/* TIDAK PERNAH diteruskan. Header x-user-* dari klien selalu dibuang lalu diisi ulang dari JWT.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { URLS, verifyJwt, uid } from '../shared/lib.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const PORT = +process.env.PORT || 8080;
const ROUTES = [['/api/auth', URLS.identity], ['/api/me', URLS.identity], ['/api/tokens', URLS.identity], ['/api/requests', URLS.request],
  ['/api/gpu', URLS.gpu], ['/api/catalog', URLS.catalog], ['/api/surveys', URLS.survey], ['/api/notifications', URLS.notification]];
const PUBLIC = new Set(['POST /api/auth/login', 'POST /api/auth/register']);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const buckets = new Map();
function limited(key, max) {
  const n = Date.now(); let b = buckets.get(key);
  if (!b || b.reset < n) { b = { c: 0, reset: n + 60000 }; buckets.set(key, b); }
  return ++b.c > max;
}
setInterval(() => buckets.forEach((v, k) => v.reset < Date.now() && buckets.delete(k)), 60000).unref();
const send = (res, status, obj, cid) => { res.writeHead(status, { 'content-type': 'application/json', 'x-correlation-id': cid }); res.end(JSON.stringify(obj)); };
async function readBuf(req) { const c = []; let n = 0; for await (const x of req) { n += x.length; if (n > 1e6) throw Object.assign(new Error('Payload terlalu besar'), { status: 413 }); c.push(x); } return Buffer.concat(c); }
async function forward(req, res, target, p, user, cid) {
  const headers = { 'content-type': req.headers['content-type'] || 'application/json', 'x-correlation-id': cid };
  if (user) Object.assign(headers, { 'x-user-id': user.sub, 'x-user-role': user.role, 'x-user-name': encodeURIComponent(user.name || '') });
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBuf(req);
  try {
    const r = await fetch(target + p, { method: req.method, headers, body, signal: AbortSignal.timeout(8000) });
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json', 'x-correlation-id': cid });
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    send(res, e.name === 'TimeoutError' ? 504 : 503, { error: e.name === 'TimeoutError' ? 'Layanan tujuan timeout' : 'Layanan tujuan tidak tersedia' }, cid);
  }
}
http.createServer(async (req, res) => {
  const t0 = Date.now(); const u = new URL(req.url, 'http://x'); const cid = uid('cid'); const ip = req.socket.remoteAddress;
  res.on('finish', () => console.log(JSON.stringify({ svc: 'gateway', m: req.method, p: u.pathname, s: res.statusCode, ms: Date.now() - t0, cid })));
  try {
    if (u.pathname.startsWith('/api/')) {
      if (limited('all:' + ip, 600)) return send(res, 429, { error: 'Terlalu banyak permintaan' }, cid);
      if (u.pathname === '/api/auth/login' && limited('login:' + ip, +process.env.LOGIN_RATE_MAX || 20)) return send(res, 429, { error: 'Terlalu banyak percobaan login' }, cid);
      if (u.pathname === '/api/health') {
        const all = { gateway: URLS.broker && 'up' };
        await Promise.all(Object.entries(URLS).map(async ([n, base]) => {
          try { const r = await fetch(base + '/health', { signal: AbortSignal.timeout(1000) }); all[n] = r.ok ? 'up' : 'down'; } catch { all[n] = 'down'; }
        }));
        return send(res, 200, all, cid);
      }
      const key = `${req.method} ${u.pathname}`; let user = null;
      if (!PUBLIC.has(key)) {
        const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
        user = m && verifyJwt(m[1]);
        if (!user) return send(res, 401, { error: 'Token tidak valid atau kedaluwarsa' }, cid);
      }
      if (u.pathname === '/api/events/stats' || u.pathname === '/api/events/messages')
        return forward(req, res, URLS.broker, u.pathname.replace('/api/events', '') + u.search, user, cid);
      const route = ROUTES.find(([pre]) => u.pathname === pre || u.pathname.startsWith(pre + '/'));
      if (!route) return send(res, 404, { error: 'Rute tidak ada' }, cid);
      return forward(req, res, route[1], u.pathname.slice(4) + u.search, user, cid);
    }
    // static UI
    let f = path.normalize(path.join(WEB, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname)));
    if (!f.startsWith(WEB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  } catch (e) { send(res, e.status || 500, { error: e.message }, cid); }
}).listen(PORT, () => console.log(`[gateway] listening :${PORT}`));
