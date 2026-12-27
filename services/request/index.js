// Request Workflow Service: pengajuan -> review -> validasi -> (saga provisioning). DB sendiri: akp_request (MySQL)
import { createService, openDb, useOutbox, subscribe, call, URLS, HttpError, uid, now } from '../../shared/lib.js';
const db = await openDb('request', [
  `CREATE TABLE IF NOT EXISTS requests(id VARCHAR(64) PRIMARY KEY, applicant_id VARCHAR(64), applicant_name VARCHAR(190), title VARCHAR(255), purpose TEXT,
    gpu INT, hours INT, dataset_ids TEXT, status VARCHAR(24), provisioning TEXT, created VARCHAR(40), updated VARCHAR(40), KEY ix_applicant (applicant_id))`,
  `CREATE TABLE IF NOT EXISTS request_history(id BIGINT AUTO_INCREMENT PRIMARY KEY, request_id VARCHAR(64), actor VARCHAR(190), action VARCHAR(40), note TEXT,
    ts VARCHAR(40), KEY ix_req (request_id))`]);
const emit = await useOutbox(db, 'request');
const svc = createService('request', 4002);
const view = (r) => ({ ...r, dataset_ids: JSON.parse(r.dataset_ids), provisioning: JSON.parse(r.provisioning) });
const log = (t, id, actor, action, note) => t.run('INSERT INTO request_history(request_id,actor,action,note,ts) VALUES(?,?,?,?,?)', [id, actor, action, note || null, now()]);
const getReq = async (ex, id, lock = false) => { const r = await ex.get(`SELECT * FROM requests WHERE id=?${lock ? ' FOR UPDATE' : ''}`, [id]); if (!r) throw new HttpError(404, 'Pengajuan tidak ditemukan'); return r; };

if (process.env.DEMO_SEED !== '0') { // data demo yang sama dengan kartu pengajuan 002 & 003 di UI
  const ins = (...a) => db.run('INSERT IGNORE INTO requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', a);
  await ins('req_demo_002', 'u_applicant', 'Dewi Pemohon', 'Analitik Prediktif Kepadatan Penumpang', 'Pengajuan contoh yang sudah selesai', 2, 192, JSON.stringify(['DS-KOM-001']), 'PROVISIONED', JSON.stringify({ gpu: true, credentials: ['DS-KOM-001'] }), now(), now());
  if ((await ins('req_demo_003', 'u_applicant', 'Dewi Pemohon', 'Deteksi Anomali Telemetri Sensor Rel', 'Pengajuan contoh menunggu review', 2, 192, JSON.stringify(['DS-KOM-001', 'DS-KOM-002']), 'SUBMITTED', JSON.stringify({ gpu: false, credentials: [] }), now(), now())).changes)
    await log(db, 'req_demo_003', 'Dewi Pemohon', 'SUBMITTED');
}

svc.post('/requests', async (ctx) => {
  const u = ctx.auth('applicant');
  const { title, purpose, gpu, hours, dataset_ids } = ctx.body;
  if (!title || !purpose || !Number.isInteger(gpu) || gpu < 1 || !Number.isInteger(hours) || hours < 1 || !Array.isArray(dataset_ids))
    throw new HttpError(422, 'title, purpose, gpu (int>=1), hours (int>=1), dataset_ids[] wajib');
  // --- 3 pemanggilan SINKRON ke service lain (butuh jawaban sekarang) ---
  await call(URLS.identity, `/internal/users/${u.id}`, { cid: ctx.cid });
  const cap = await call(URLS.gpu, '/internal/capacity', { cid: ctx.cid });
  if (gpu > cap.total_gpu) throw new HttpError(422, `Permintaan ${gpu} GPU melebihi kapasitas cluster (${cap.total_gpu})`);
  if (dataset_ids.length) {
    const found = await call(URLS.catalog, `/internal/datasets?ids=${encodeURIComponent(dataset_ids.join(','))}`, { cid: ctx.cid });
    const missing = dataset_ids.filter((d) => !found.some((f) => f.id === d));
    if (missing.length) throw new HttpError(422, `Dataset tidak dikenal: ${missing.join(', ')}`);
  }
  const id = uid('req');
  await db.tx(async (t) => {
    await t.run('INSERT INTO requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', [id, u.id, u.name, title, purpose, gpu, hours, JSON.stringify(dataset_ids),
      'SUBMITTED', JSON.stringify({ gpu: false, credentials: [] }), now(), now()]);
    await log(t, id, u.name, 'SUBMITTED'); await emit(t, 'request.submitted', { requestId: id, applicantId: u.id, title }, ctx.cid);
  });
  ctx.status = 201; return view(await getReq(db, id));
});
svc.get('/requests', async (ctx) => {
  const u = ctx.auth();
  const rows = u.role === 'applicant' ? await db.all('SELECT * FROM requests WHERE applicant_id=? ORDER BY created DESC, id DESC', [u.id]) : await db.all('SELECT * FROM requests ORDER BY created DESC, id DESC');
  return rows.map(view);
});
svc.get('/requests/:id', async (ctx) => {
  const u = ctx.auth(); const r = await getReq(db, ctx.params.id);
  if (u.role === 'applicant' && r.applicant_id !== u.id) throw new HttpError(403, 'Bukan pengajuan Anda');
  return { ...view(r), history: await db.all('SELECT actor,action,note,ts FROM request_history WHERE request_id=? ORDER BY id', [r.id]) };
});
async function decide(ctx, role, from, okStatus, okEvent) {
  const u = ctx.auth(role, 'admin'); const { decision, note } = ctx.body;
  if (!['approve', 'reject'].includes(decision)) throw new HttpError(422, "decision harus 'approve' atau 'reject'");
  return db.tx(async (t) => {
    const r = await getReq(t, ctx.params.id, true); // kunci baris: dua keputusan bersamaan tidak bisa lolos keduanya
    if (r.status !== from) throw new HttpError(409, `Status saat ini ${r.status}; diperlukan ${from}`);
    await t.run('UPDATE requests SET status=?,updated=? WHERE id=?', [decision === 'approve' ? okStatus : 'REJECTED', now(), r.id]);
    await log(t, r.id, u.name, decision.toUpperCase(), note);
    const base = { requestId: r.id, applicantId: r.applicant_id, title: r.title, note: note || null };
    if (decision === 'reject') await emit(t, 'request.rejected', base, ctx.cid);
    else if (okEvent === 'request.approved') await emit(t, 'request.approved', { ...base, gpu: r.gpu, hours: r.hours, datasetIds: JSON.parse(r.dataset_ids) }, ctx.cid);
    else await emit(t, okEvent, base, ctx.cid);
    return view(await getReq(t, r.id));
  });
}
svc.post('/requests/:id/review', (ctx) => decide(ctx, 'reviewer', 'SUBMITTED', 'UNDER_VALIDATION', 'request.reviewed'));
svc.post('/requests/:id/validate', (ctx) => decide(ctx, 'validator', 'UNDER_VALIDATION', 'APPROVED', 'request.approved'));

// Saga: APPROVED -> (gpu alokasi + kredensial dataset) -> PROVISIONED
// Baris dikunci (FOR UPDATE) karena event gpu & credential bisa tiba bersamaan di proses berbeda.
async function progress(t, requestId, mutate, cid) {
  const r = await getReq(t, requestId, true); const p = JSON.parse(r.provisioning); mutate(p);
  const ds = JSON.parse(r.dataset_ids); let status = r.status;
  if (status === 'APPROVED' && p.gpu && ds.every((d) => p.credentials.includes(d))) {
    status = 'PROVISIONED'; await log(t, r.id, 'system', 'PROVISIONED');
    await emit(t, 'request.provisioned', { requestId: r.id, applicantId: r.applicant_id, title: r.title }, cid);
  }
  await t.run('UPDATE requests SET provisioning=?,status=?,updated=? WHERE id=?', [JSON.stringify(p), status, now(), r.id]);
}
await subscribe(svc, db, {
  'gpu.allocation.created': (t, p, e) => progress(t, p.requestId, (s) => { s.gpu = true; }, e.cid),
  'credential.issued': (t, p, e) => progress(t, p.requestId, (s) => { if (!s.credentials.includes(p.datasetId)) s.credentials.push(p.datasetId); }, e.cid),
});
svc.listen();
