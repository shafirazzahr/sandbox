// Pustaka bersama (infrastruktur, BUKAN logika bisnis): HTTP mini-framework, JWT, DB, outbox, subscribe, sync call + circuit breaker.
import http from 'node:http';
import crypto from 'node:crypto';
import mysql from 'mysql2/promise';

const env = (k, d) => process.env[k] || d;
export const URLS = {
  broker: env('BROKER_URL', 'http://localhost:4000'),
  identity: env('IDENTITY_URL', 'http://localhost:4001'),
  request: env('REQUEST_URL', 'http://localhost:4002'),
  gpu: env('GPU_URL', 'http://localhost:4003'),
  catalog: env('CATALOG_URL', 'http://localhost:4004'),
  survey: env('SURVEY_URL', 'http://localhost:4005'),
  notification: env('NOTIFICATION_URL', 'http://localhost:4006'),
};
export const SECRET = env('JWT_SECRET', 'dev-secret-ganti-di-produksi');
export const INTERNAL_KEY = env('INTERNAL_KEY', 'dev-internal-key');
export const uid = (p) => p + '_' + crypto.randomBytes(5).toString('hex');
export const now = () => new Date().toISOString();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// ---- JWT HS256 ----
const b64 = (s) => Buffer.from(s).toString('base64url');
const sig = (d) => crypto.createHmac('sha256', SECRET).update(d).digest('base64url');
export function signJwt(payload, ttl = 3600) {
  const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttl }));
  return `${h}.${p}.${sig(h + '.' + p)}`;
}
export function verifyJwt(t) {
  try {
    const [h, p, s] = String(t).split('.');
    const e = sig(h + '.' + p);
    if (!s || s.length !== e.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(e))) return null;
    const d = JSON.parse(Buffer.from(p, 'base64url'));
    return d.exp > Date.now() / 1000 ? d : null;
  } catch { return null; }
}

// ---- Database per service (MySQL): tiap service = 1 database + 1 user MySQL sendiri ----
// Nama database: <DB_PREFIX>_<service> (default akp_identity, akp_request, ...). User default: akp_<service>.
export async function openDb(name, statements) {
  const database = `${env('DB_PREFIX', 'sandbox')}_${name}`;
  const base = { host: env('MYSQL_HOST', '127.0.0.1'), port: +env('MYSQL_PORT', 3306), charset: 'utf8mb4',
    user: env('MYSQL_USER', `sandbox_${name}`), password: process.env.MYSQL_PASSWORD ?? 'akp_demo_pw',
    allowPublicKeyRetrieval: true }; // MySQL 8 (caching_sha2_password) tanpa TLS di localhost; untuk produksi pakai TLS (ssl) dan hapus opsi ini
  let lastErr;
  for (let i = 0; i < 30; i++) { // tunggu MySQL siap (mis. baru dinyalakan)
    try {
      const c = await mysql.createConnection(base);
      try { await c.query(`CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4`); } catch { /* user terbatas: database dibuat oleh db:setup */ }
      await c.end(); lastErr = null; break;
    } catch (e) { lastErr = e; if (e.code === 'ER_ACCESS_DENIED_ERROR') break; await sleep(1000); }
  }
  if (lastErr) { console.error(`[${name}] Tidak dapat terhubung ke MySQL (${base.host}:${base.port}, user ${base.user}): ${lastErr.code || lastErr.message}\n  -> Pastikan service MySQL berjalan dan "npm run db:setup" sudah dijalankan.`); process.exit(1); }
  const pool = mysql.createPool({ ...base, database, waitForConnections: true, connectionLimit: 10 });
  const mk = (ex) => ({
    all: async (sql, p = []) => (await ex.query(sql, p))[0],
    get: async (sql, p = []) => (await ex.query(sql, p))[0][0],
    run: async (sql, p = []) => { const [r] = await ex.query(sql, p); return { changes: r.affectedRows, insertId: r.insertId }; },
  });
  const db = {
    ...mk(pool), database,
    // Transaksi async: fn menerima executor `t` (all/get/run) pada satu koneksi. Error di dalam fn -> ROLLBACK.
    async tx(fn) {
      const c = await pool.getConnection();
      try {
        await c.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED'); await c.beginTransaction();
        const r = await fn(mk(c)); await c.commit(); return r;
      } catch (e) { try { await c.rollback(); } catch { /* koneksi sudah putus */ } throw e; } finally { c.release(); }
    },
  };
  for (const st of statements) await pool.query(st);
  return db;
}

// ---- Mini HTTP framework ----
async function readBody(req) {
  if (['GET', 'HEAD', 'DELETE'].includes(req.method)) return null;
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 1e6) throw new HttpError(413, 'Payload terlalu besar'); chunks.push(c); }
  if (!chunks.length) return null;
  try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new HttpError(400, 'JSON tidak valid'); }
}
export function createService(name, port) {
  const routes = [];
  const add = (m, p, h) => {
    const keys = [];
    const re = new RegExp('^' + p.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    routes.push({ m, re, keys, h });
  };
  const svc = {
    name, port, url: env('SELF_URL', `http://localhost:${port}`),
    get: (p, h) => add('GET', p, h), post: (p, h) => add('POST', p, h), delete: (p, h) => add('DELETE', p, h),
    listen() {
      add('GET', '/health', () => ({ service: name, status: 'up', uptime: Math.round(process.uptime()) }));
      http.createServer(async (req, res) => {
        const t0 = Date.now(); const u = new URL(req.url, 'http://x'); let status = 200, out;
        const cid = req.headers['x-correlation-id'] || uid('cid');
        try {
          const r = routes.find((r) => r.m === req.method && r.re.test(u.pathname));
          if (!r) throw new HttpError(404, 'Endpoint tidak ditemukan');
          const m = u.pathname.match(r.re);
          const body = await readBody(req);
          const h = req.headers;
          const user = h['x-user-id'] ? { id: h['x-user-id'], role: h['x-user-role'], name: decodeURIComponent(h['x-user-name'] || '') } : null;
          const ctx = {
            params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])),
            query: Object.fromEntries(u.searchParams), body: body || {}, user, cid, status: 200,
            auth(...roles) {
              if (!user) throw new HttpError(401, 'Autentikasi diperlukan');
              if (roles.length && !roles.includes(user.role)) throw new HttpError(403, `Peran '${user.role}' tidak diizinkan`);
              return user;
            },
            internal() { if (h['x-internal-key'] !== INTERNAL_KEY) throw new HttpError(403, 'Endpoint internal'); },
          };
          out = await r.h(ctx); status = ctx.status;
        } catch (e) {
          status = e.status || 500; out = { error: e.message };
          if (status === 500) console.error(`[${name}]`, e);
        }
        res.writeHead(status, { 'content-type': 'application/json', 'x-correlation-id': cid });
        res.end(JSON.stringify(out ?? null));
        if (u.pathname !== '/health') console.log(`[${name}] ${req.method} ${u.pathname} ${status} ${Date.now() - t0}ms cid=${cid}`);
      }).listen(port, () => console.log(`[${name}] listening :${port}`));
    },
  };
  return svc;
}

// ---- Komunikasi SINKRON antar-layanan (timeout + circuit breaker) ----
const breakers = {};
export async function call(base, p, { method = 'GET', body, cid, timeout = 3000 } = {}) {
  const b = (breakers[base] ??= { fails: 0, openUntil: 0 });
  if (Date.now() < b.openUntil) throw new HttpError(503, 'Layanan dependensi sedang tidak tersedia (circuit breaker terbuka)');
  try {
    const res = await fetch(base + p, {
      method, signal: AbortSignal.timeout(timeout),
      headers: { 'content-type': 'application/json', 'x-internal-key': INTERNAL_KEY, 'x-correlation-id': cid || '' },
      body: body ? JSON.stringify(body) : undefined,
    });
    b.fails = 0;
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new HttpError(res.status, data?.error || 'Error dari layanan dependensi');
    return data;
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (++b.fails >= 3) b.openUntil = Date.now() + 10000;
    throw new HttpError(503, 'Layanan dependensi tidak merespons');
  }
}

// ---- Komunikasi ASINKRON: transactional outbox -> broker, dan subscriber idempoten ----
export async function useOutbox(db, source) {
  await db.run(`CREATE TABLE IF NOT EXISTS outbox(seq BIGINT AUTO_INCREMENT PRIMARY KEY, id VARCHAR(64) NOT NULL UNIQUE, topic VARCHAR(120),
    payload MEDIUMTEXT, cid VARCHAR(64), created VARCHAR(40), sent TINYINT NOT NULL DEFAULT 0, KEY ix_sent (sent, seq))`);
  let busy = false;
  setInterval(async () => {
    if (busy) return; busy = true;
    try {
      for (const r of await db.all('SELECT * FROM outbox WHERE sent=0 ORDER BY seq LIMIT 20')) {
        const res = await fetch(URLS.broker + '/publish', {
          method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(3000),
          body: JSON.stringify({ id: r.id, topic: r.topic, payload: JSON.parse(r.payload), source, cid: r.cid }),
        });
        if (!res.ok) break; await db.run('UPDATE outbox SET sent=1 WHERE id=?', [r.id]);
      }
    } catch { /* broker/DB sementara tidak tersedia: event tetap aman di outbox, dicoba lagi */ }
    busy = false;
  }, 400).unref();
  // emit(t, ...) dipanggil DI DALAM transaksi `t` yang sama dengan perubahan state
  return (t, topic, payload, cid) => t.run('INSERT INTO outbox(id,topic,payload,cid,created) VALUES(?,?,?,?,?)', [uid('evt'), topic, JSON.stringify(payload), cid || null, now()]);
}
export async function subscribe(svc, db, handlers) { // handlers[topic] = async (t, payload, event)
  await db.run('CREATE TABLE IF NOT EXISTS processed_events(id VARCHAR(64) PRIMARY KEY)');
  svc.post('/events', async (ctx) => {
    const e = ctx.body; const h = handlers[e.topic];
    if (!h) return { ignored: true };
    // penanda "sudah diproses" + efek handler dalam SATU transaksi -> pengiriman ganda tidak berdampak ganda
    const dup = await db.tx(async (t) => {
      if (!(await t.run('INSERT IGNORE INTO processed_events(id) VALUES(?)', [e.id])).changes) return true;
      await h(t, e.payload, e); return false;
    });
    return dup ? { duplicate: true } : { ok: true };
  });
  (async () => {
    for (;;) {
      try {
        const r = await fetch(URLS.broker + '/subscribe', {
          method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(2000),
          body: JSON.stringify({ service: svc.name, url: svc.url + '/events', topics: Object.keys(handlers) }),
        });
        if (r.ok) return;
      } catch { /* broker belum siap */ }
      await sleep(1000);
    }
  })();
}
