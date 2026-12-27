// Identity Service: autentikasi (JWT), pengguna, dan kredensial API dataset. DB sendiri: akp_identity (MySQL)
import crypto from 'node:crypto';
import { createService, openDb, useOutbox, subscribe, signJwt, HttpError, uid, now } from '../../shared/lib.js';
const db = await openDb('identity', [
  `CREATE TABLE IF NOT EXISTS users(id VARCHAR(64) PRIMARY KEY, email VARCHAR(190) NOT NULL UNIQUE, name VARCHAR(190), role VARCHAR(20), salt VARCHAR(40), hash VARCHAR(100))`,
  `CREATE TABLE IF NOT EXISTS api_tokens(id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(64), dataset_id VARCHAR(64), request_id VARCHAR(64), token_hash VARCHAR(100),
    masked VARCHAR(80), pending_secret VARCHAR(120) NULL, created VARCHAR(40), UNIQUE KEY uq_user_ds (user_id, dataset_id))`]);
const emit = await useOutbox(db, 'identity');
const svc = createService('identity', 4001);
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const pub = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

// Seed akun demo
for (const [id, email, name, role, pw] of [['u_applicant', 'pemohon@kai.example', 'Dewi Pemohon', 'applicant', 'pemohon123'],
  ['u_reviewer', 'reviewer@kai.example', 'Rudi Reviewer', 'reviewer', 'reviewer123'],
  ['u_validator', 'validator@kai.example', 'Vina Validator', 'validator', 'validator123'],
  ['u_admin', 'admin@kai.example', 'Adi Admin', 'admin', 'admin123']]) {
  const salt = crypto.randomBytes(8).toString('hex');
  await db.run('INSERT IGNORE INTO users VALUES(?,?,?,?,?,?)', [id, email, name, role, salt, hashPw(pw, salt)]);
}

svc.post('/auth/login', async (ctx) => {
  const { email, password } = ctx.body;
  const u = await db.get('SELECT * FROM users WHERE email=?', [String(email || '').toLowerCase()]);
  const ok = u && crypto.timingSafeEqual(Buffer.from(hashPw(String(password || ''), u.salt)), Buffer.from(u.hash));
  if (!ok) throw new HttpError(401, 'Email atau kata sandi salah');
  return { token: signJwt({ sub: u.id, role: u.role, name: u.name }), user: pub(u) };
});
svc.post('/auth/register', async (ctx) => {
  const { email, name, password } = ctx.body;
  if (!/^\S+@\S+\.\S+$/.test(email || '') || !name || String(password || '').length < 8) throw new HttpError(422, 'Email valid, nama, dan kata sandi minimal 8 karakter wajib');
  const salt = crypto.randomBytes(8).toString('hex'); const id = uid('u');
  try { await db.run('INSERT INTO users VALUES(?,?,?,?,?,?)', [id, email.toLowerCase(), name, 'applicant', salt, hashPw(password, salt)]); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'Email sudah terdaftar'); throw e; }
  ctx.status = 201; return { id, email, name, role: 'applicant' };
});
svc.get('/me', async (ctx) => {
  const u = await db.get('SELECT * FROM users WHERE id=?', [ctx.auth().id]);
  if (!u) throw new HttpError(404, 'Pengguna tidak ada'); return pub(u);
});
svc.get('/tokens', async (ctx) => (await db.all('SELECT id,dataset_id,request_id,masked,created,pending_secret IS NOT NULL AS secret_available FROM api_tokens WHERE user_id=?', [ctx.auth().id]))
  .map((t) => ({ ...t, secret_available: !!t.secret_available })));
svc.post('/tokens/:id/claim', async (ctx) => { // secret hanya bisa diambil SEKALI (dikunci agar dua klik bersamaan tidak lolos)
  const user = ctx.auth();
  return db.tx(async (t) => {
    const tk = await t.get('SELECT * FROM api_tokens WHERE id=? AND user_id=? FOR UPDATE', [ctx.params.id, user.id]);
    if (!tk) throw new HttpError(404, 'Token tidak ditemukan');
    if (!tk.pending_secret) throw new HttpError(409, 'Token sudah pernah diambil; hanya hash yang tersimpan');
    await t.run('UPDATE api_tokens SET pending_secret=NULL WHERE id=?', [tk.id]);
    return { id: tk.id, dataset_id: tk.dataset_id, token: tk.pending_secret };
  });
});
svc.get('/internal/users/:id', async (ctx) => { // dipanggil SINKRON oleh request-service
  ctx.internal();
  const u = await db.get('SELECT * FROM users WHERE id=?', [ctx.params.id]);
  if (!u) throw new HttpError(404, 'Pengguna tidak ada'); return pub(u);
});

await subscribe(svc, db, {
  'dataset.access.granted': async (t, p, e) => {
    const secret = `djed_live_${p.datasetId.replace(/^ds_/i, '').slice(0, 8)}_${crypto.randomBytes(12).toString('hex')}`;
    const r = await t.run('INSERT IGNORE INTO api_tokens VALUES(?,?,?,?,?,?,?,?)', [uid('tok'), p.userId, p.datasetId, p.requestId,
      crypto.createHash('sha256').update(secret).digest('hex'), secret.slice(0, 14) + '••••••••' + secret.slice(-4), secret, now()]);
    if (r.changes) await emit(t, 'credential.issued', { userId: p.userId, datasetId: p.datasetId, requestId: p.requestId }, e.cid);
  },
});
svc.listen();
