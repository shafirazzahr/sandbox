// Data Catalog & Governance Service: dataset, skema, lineage, hak akses. DB sendiri: akp_catalog (MySQL)
import fs from 'node:fs';
import { createService, openDb, useOutbox, subscribe, HttpError, uid, now } from '../../shared/lib.js';
const db = await openDb('catalog', [
  `CREATE TABLE IF NOT EXISTS datasets(id VARCHAR(64) PRIMARY KEY, name VARCHAR(255), description TEXT, owner VARCHAR(190), classification VARCHAR(20),
    has_pii TINYINT, schema_json MEDIUMTEXT, created VARCHAR(40))`,
  `CREATE TABLE IF NOT EXISTS lineage(id BIGINT AUTO_INCREMENT PRIMARY KEY, dataset_id VARCHAR(64), stage VARCHAR(80), detail VARCHAR(255), KEY ix_ds (dataset_id))`,
  `CREATE TABLE IF NOT EXISTS dataset_grants(id BIGINT AUTO_INCREMENT PRIMARY KEY, dataset_id VARCHAR(64), user_id VARCHAR(64), request_id VARCHAR(64),
    created VARCHAR(40), UNIQUE KEY uq_ds_user (dataset_id, user_id))`,
  // Permohonan akses dataset (data_sandbox.html): dimiliki catalog-service, database sendiri
  `CREATE TABLE IF NOT EXISTS access_requests(seq BIGINT AUTO_INCREMENT PRIMARY KEY, id VARCHAR(32) NOT NULL UNIQUE, dataset_id VARCHAR(64) NOT NULL,
    dataset_title VARCHAR(255), requester_id VARCHAR(64) NOT NULL, requester_name VARCHAR(190), requester_role VARCHAR(20), institution VARCHAR(255),
    purpose VARCHAR(255), justification TEXT, duration VARCHAR(40), gpu_package_id VARCHAR(40), gpu_package_label VARCHAR(255),
    status VARCHAR(30) NOT NULL, submitted_at VARCHAR(40), reviewed_at VARCHAR(40) NULL, reviewed_by VARCHAR(190) NULL, review_notes TEXT NULL,
    KEY ix_ar_user (requester_id), KEY ix_ar_ds (dataset_id))`,
  // Pengajuan tambah dataset (Tambah Data) -> divalidasi Admin Validator -> masuk tabel datasets
  `CREATE TABLE IF NOT EXISTS dataset_submissions(seq BIGINT AUTO_INCREMENT PRIMARY KEY, id VARCHAR(32) NOT NULL UNIQUE, owner_id VARCHAR(64) NOT NULL,
    owner_name VARCHAR(190), owner_role VARCHAR(20), title VARCHAR(255) NOT NULL, short_desc TEXT, full_desc MEDIUMTEXT, domain VARCHAR(100), kbli VARCHAR(10),
    visibility VARCHAR(10), sensitivity VARCHAR(20), layer VARCHAR(10), format VARCHAR(10), version VARCHAR(20), size_label VARCHAR(30), record_count BIGINT,
    license VARCHAR(255), changelog TEXT, fulfilled_need_id VARCHAR(40) NULL, upload_json TEXT NULL, status VARCHAR(30) NOT NULL, submitted_at VARCHAR(40),
    validated_by VARCHAR(190) NULL, validated_at VARCHAR(40) NULL, validation_notes TEXT NULL, KEY ix_dsub_owner (owner_id), KEY ix_dsub_status (status))`,
  // Skema kolom dan contoh baris yang dibaca dari berkas unggahan
  `CREATE TABLE IF NOT EXISTS dataset_previews(dataset_id VARCHAR(64) PRIMARY KEY, preview_json MEDIUMTEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS private_datasets(dataset_id VARCHAR(64) PRIMARY KEY, owner_id VARCHAR(64) NOT NULL)`,
  // Riwayat versi dataset (Manajemen Data: ubah/perbarui menambah satu entri versi)
  `CREATE TABLE IF NOT EXISTS dataset_versions(seq BIGINT AUTO_INCREMENT PRIMARY KEY, dataset_id VARCHAR(64) NOT NULL, version VARCHAR(20), vdate VARCHAR(10), author VARCHAR(190),
    author_role VARCHAR(20), changes TEXT, upload_json TEXT NULL, KEY ix_dv_ds (dataset_id))`,
  // Usulan kebutuhan data dari pengguna -> dipenuhi Admin -> ditautkan ke dataset
  `CREATE TABLE IF NOT EXISTS data_needs(seq BIGINT AUTO_INCREMENT PRIMARY KEY, id VARCHAR(32) NOT NULL UNIQUE, requester_id VARCHAR(64) NOT NULL, requester_name VARCHAR(190),
    requester_org VARCHAR(255), title VARCHAR(255) NOT NULL, kbli VARCHAR(10), preferred_format VARCHAR(10), urgency VARCHAR(30), coverage VARCHAR(255), description TEXT, justification TEXT,
    provider_id VARCHAR(64) NULL, provider_name VARCHAR(190) NULL, provider_org VARCHAR(255) NULL, claimed_at VARCHAR(40) NULL, status VARCHAR(30) NOT NULL DEFAULT '',
    linked_dataset_id VARCHAR(64) NULL, submitted_at VARCHAR(40), KEY ix_need_req (requester_id))`]);
const emit = await useOutbox(db, 'catalog');
const svc = createService('catalog', 4004);
const seed = [
  ['ds_penumpang', 'Volume Penumpang KA Harian', 'Agregat jumlah penumpang per stasiun, relasi, dan kelas per hari.', 'Direktorat Angkutan', 'internal', 0,
    [['tanggal', 'date'], ['kode_stasiun', 'string'], ['relasi', 'string'], ['kelas', 'string'], ['jumlah_penumpang', 'integer']]],
  ['ds_jadwal', 'Jadwal & Realisasi Perjalanan KA', 'Jadwal rencana vs realisasi keberangkatan/kedatangan untuk analisis keterlambatan.', 'Direktorat Operasi', 'public', 0,
    [['no_ka', 'string'], ['stasiun', 'string'], ['jadwal', 'timestamp'], ['realisasi', 'timestamp'], ['delay_menit', 'integer']]],
  ['ds_sensor_rel', 'Telemetri Sensor Rel & Wesel (IoT)', 'Getaran, suhu, dan status wesel dari sensor sepanjang lintas.', 'Direktorat Prasarana', 'internal', 0,
    [['sensor_id', 'string'], ['petak_jalan', 'string'], ['waktu', 'timestamp'], ['getaran_mm_s', 'float'], ['status_wesel', 'string']]],
  ['ds_tiket_pii', 'Transaksi Tiket (Pseudonim)', 'Transaksi pembelian tiket; identitas penumpang dipseudonimkan.', 'Direktorat Komersial', 'restricted', 1,
    [['passenger_token', 'string (SHA-256 salted, PII)'], ['no_ka', 'string'], ['kode_stasiun_asal', 'string'], ['kode_stasiun_tujuan', 'string'], ['nilai_transaksi', 'integer']]],
  ['ds_insiden', 'Laporan Insiden & Perawatan Sarana', 'Riwayat gangguan, perawatan lokomotif/kereta, dan suku cadang.', 'Direktorat Sarana', 'internal', 0,
    [['id_sarana', 'string'], ['jenis_gangguan', 'string'], ['tanggal', 'date'], ['durasi_jam', 'float'], ['tindakan', 'string']]],
];
for (const [id, name, desc, owner, cls, pii, schema] of seed) {
  if ((await db.run('INSERT IGNORE INTO datasets VALUES(?,?,?,?,?,?,?,?)', [id, name, desc, owner, cls, pii, JSON.stringify(schema.map(([c, t]) => ({ column: c, type: t }))), now()])).changes)
    for (const [s, d] of [['Raw (Bronze)', 'Ingest dari sistem sumber operasional.'], ['Standardisasi (Silver)', pii ? 'Pseudonimisasi PII dan penyelarasan skema.' : 'Pembersihan dan penyelarasan skema.'], ['Curated (Gold)', 'Siap dipakai untuk AI Engineering Sandbox.']])
      await db.run('INSERT INTO lineage(dataset_id,stage,detail) VALUES(?,?,?)', [id, s, d]);
}
try { // dataset dari UI data_sandbox.html -> katalog menjadi sumber kebenaran untuk validasi sinkron
  for (const d of JSON.parse(fs.readFileSync(new URL('./seed-datasets.json', import.meta.url))))
    if ((await db.run('INSERT IGNORE INTO datasets VALUES(?,?,?,?,?,?,?,?)', [d.id, d.name, d.name, 'DJED Komdigi', 'internal', 0, '[]', now()])).changes)
      await db.run('INSERT INTO lineage(dataset_id,stage,detail) VALUES(?,?,?)', [d.id, 'Curated (Gold)', 'Siap dipakai untuk AI Engineering Sandbox.']);
} catch { /* seed opsional */ }
const view = ({ schema_json, ...d }) => ({ ...d, has_pii: !!d.has_pii, schema: JSON.parse(schema_json) });
svc.get('/catalog/datasets', async (ctx) => {
  const u = ctx.auth(); const q = `%${(ctx.query.q || '').toLowerCase()}%`; // dataset Private hanya tampil untuk pemiliknya
  return (await db.all('SELECT * FROM datasets WHERE (lower(name) LIKE ? OR lower(description) LIKE ?) AND (id NOT IN (SELECT dataset_id FROM private_datasets) OR id IN (SELECT dataset_id FROM private_datasets WHERE owner_id=?)) ORDER BY name', [q, q, u.id])).map(view);
});
svc.get('/catalog/datasets/:id', async (ctx) => {
  const u = ctx.auth(); const d = await db.get('SELECT * FROM datasets WHERE id=?', [ctx.params.id]);
  if (!d) throw new HttpError(404, 'Dataset tidak ditemukan');
  const priv = await db.get('SELECT owner_id FROM private_datasets WHERE dataset_id=?', [d.id]);
  if (priv && priv.owner_id !== u.id && !['admin', 'validator'].includes(u.role)) throw new HttpError(404, 'Dataset tidak ditemukan');
  return { ...view(d), lineage: await db.all('SELECT stage,detail FROM lineage WHERE dataset_id=? ORDER BY id', [d.id]),
    has_access: !!(await db.get('SELECT 1 x FROM dataset_grants WHERE dataset_id=? AND user_id=?', [d.id, u.id])) };
});
svc.get('/catalog/grants', async (ctx) => db.all('SELECT dataset_id,request_id,created FROM dataset_grants WHERE user_id=?', [ctx.auth().id]));
svc.get('/internal/datasets', async (ctx) => { // dipanggil SINKRON oleh request-service
  ctx.internal(); const ids = String(ctx.query.ids || '').split(',').filter(Boolean);
  return ids.length ? db.all('SELECT id,name FROM datasets WHERE id IN (?)', [ids]) : [];
});

// ---------- Pengajuan tambah dataset (Tambah Data) ----------
let SEED_MAX = 0; // ID dataset baru melanjutkan nomor dataset bawaan: DS-KOM-022, 023, ...
try { for (const d of JSON.parse(fs.readFileSync(new URL('./seed-datasets.json', import.meta.url)))) SEED_MAX = Math.max(SEED_MAX, +String(d.id).replace(/\D/g, '') || 0); } catch { SEED_MAX = 21; }
const KBLI = ['KBLI 1', 'KBLI 2', 'KBLI 3', 'KBLI 4'], VIS = ['Public', 'Private'], SENS = ['Publik Terbuka', 'Terbatas', 'Rahasia'], LAYERS = ['Gold', 'Silver', 'Bronze'], FORMATS = ['Parquet', 'JSONL', 'CSV', 'GeoJSON'];
const DOMAINS = ['Ekonomi dan Keuangan', 'Energi, SDA dan Lingkungan', 'Kesehatan', 'Ketahanan Pangan', 'Pendidikan', 'Pertahanan', 'Perumahan', 'Politik, Hukum, dan Keamanan', 'Reformasi Birokrasi', 'Seni, Budaya & Ekraf'];
const CLASS = { 'Publik Terbuka': 'public', Terbatas: 'internal', Rahasia: 'restricted' };
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
const oneOf = (v, list, label) => { if (!list.includes(v)) throw new HttpError(400, `${label} tidak valid`); return v; };
const int = (v, min, max, dflt) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : dflt; };
// Field yang ditampilkan UI tanpa escape HTML (layer, format, versi, ukuran) dibatasi ketat ke pola aman.
const label = (v, re, dflt, name) => { const x = clean(v, 30) || dflt; if (!re.test(x)) throw new HttpError(400, `${name} tidak valid`); return x; };
function cleanUpload(u) {
  if (!u || typeof u !== 'object') return null;
  const size = (x) => { const t = clean(x, 20); return /^[0-9.,]{1,12}\s?[A-Za-z]{1,3}$/.test(t) ? t : ''; };
  return { sourceType: u.sourceType === 'folder' ? 'folder' : 'file', label: clean(u.label, 255), fileCount: int(u.fileCount, 0, 1e6, 0), totalSizeBytes: int(u.totalSizeBytes, 0, 1e15, 0),
    totalSizeLabel: size(u.totalSizeLabel), selectedAt: clean(u.selectedAt, 40), uploadedAt: clean(u.uploadedAt, 40), uploadedBy: clean(u.uploadedBy, 190), remainingCount: int(u.remainingCount, 0, 1e6, 0),
    files: (Array.isArray(u.files) ? u.files : []).slice(0, 8).map((f) => ({ name: clean(f && f.name, 255), relativePath: clean(f && f.relativePath, 500), size: int(f && f.size, 0, 1e15, 0), sizeLabel: size(f && f.sizeLabel) })) };
}
const dsView = (r, me) => ({ id: r.id, mine: r.owner_id === me.id, ownerRole: r.owner_role, ownerName: r.owner_name, title: r.title, shortDescription: r.short_desc, fullDescription: r.full_desc,
  domain: r.domain, kbliSector: r.kbli, visibility: r.visibility, sensitivity: r.sensitivity, layer: r.layer, format: r.format, version: r.version, sizeLabel: r.size_label,
  recordCount: Number(r.record_count), license: r.license, changelog: r.changelog || '', fulfilledNeedId: r.fulfilled_need_id || null, upload: r.upload_json ? JSON.parse(r.upload_json) : null,
  approvalStatus: r.status, submittedAt: r.submitted_at, validatedBy: r.validated_by, validatedAt: r.validated_at, validationNotes: r.validation_notes || '' });
// Validasi isian dataset (dipakai pengajuan baru dan perubahan Manajemen Data).
function parseDataset(b) {
  const title = clean(b.title, 255), shortDesc = clean(b.short_description, 1000);
  if (!title || !shortDesc) throw new HttpError(400, 'Judul dan deskripsi singkat wajib diisi');
  return { title, shortDesc, fullDesc: clean(b.full_description, 8000) || shortDesc, domain: oneOf(clean(b.domain, 100), DOMAINS, 'Domain'), kbli: oneOf(clean(b.kbli_sector, 10), KBLI, 'Sektor KBLI'),
    vis: oneOf(clean(b.visibility, 10) || 'Public', VIS, 'Visibilitas'), sens: oneOf(clean(b.sensitivity, 20), SENS, 'Sensitivitas'), layer: oneOf(clean(b.layer, 10), LAYERS, 'Layer'),
    format: oneOf(clean(b.format, 10), FORMATS, 'Format'), version: label(b.version, /^[A-Za-z0-9][A-Za-z0-9._+-]{0,19}$/, 'v1.0.0', 'Versi'),
    size: label(b.size_label, /^[0-9.,]{1,12}\s?[A-Za-z]{1,3}$/, '250 MB', 'Ukuran'), records: int(b.record_count, 0, 1e12, 100000), license: clean(b.license, 255) || 'CC-BY-4.0 Indonesia Open AI',
    changelog: clean(b.changelog, 2000), upload: cleanUpload(b.upload) };
}
function cleanPreview(p) {
  if (!p || !Array.isArray(p.schema) || !Array.isArray(p.samples)) return null;
  const schema = p.schema.slice(0, 60).map((c) => ({ name: clean(c && c.name, 120), type: clean(c && c.type, 30), nullable: !!(c && c.nullable), desc: clean(c && c.desc, 300), rule: clean(c && c.rule, 120), pii: null }))
    .filter((c) => c.name && c.name !== '__proto__');
  const samples = p.samples.slice(0, 10).map((r) => Object.fromEntries(schema.map((c) => [c.name, clean(r && r[c.name], 200)])));
  return schema.length ? { fileName: clean(p.fileName, 255), schema, samples } : null;
}
async function savePreview(t, id, raw) {
  const p = cleanPreview(raw);
  if (p) await t.run('REPLACE INTO dataset_previews(dataset_id,preview_json) VALUES(?,?)', [id, JSON.stringify(p)]);
}
const verView = (v) => ({ version: v.version, date: v.vdate, author: v.author, authorRole: v.author_role, changes: v.changes, upload: v.upload_json ? JSON.parse(v.upload_json) : null });
async function dsViews(rows, me, q = db) {
  if (!rows.length) return [];
  const vs = await q.all(`SELECT * FROM dataset_versions WHERE dataset_id IN (${rows.map(() => '?').join(',')}) ORDER BY seq DESC`, rows.map((r) => r.id));
  const ps = await q.all(`SELECT * FROM dataset_previews WHERE dataset_id IN (${rows.map(() => '?').join(',')})`, rows.map((r) => r.id));
  return rows.map((r) => { const list = vs.filter((v) => v.dataset_id === r.id).map(verView), p = ps.find((x) => x.dataset_id === r.id); return { ...dsView(r, me), preview: p ? JSON.parse(p.preview_json) : null, versions: list, updatedAt: list[0]?.date || String(r.submitted_at).slice(0, 10) }; });
}
const initialChange = (rec) => rec.changelog || (rec.upload ? `Pengajuan awal bersama ${rec.upload.label} (${rec.upload.totalSizeLabel}).` : 'Pengajuan awal dataset.');
// Pengguna atau Admin mengajukan dataset baru; status awal selalu 'Menunggu Validasi'. ID ditetapkan server.
svc.post('/catalog/dataset-submissions', async (ctx) => {
  const u = ctx.auth('applicant', 'admin'); const b = ctx.body;
  const needId = u.role === 'admin' ? clean(b.fulfilled_need_id, 40) : '';
  if (needId && !/^NEED-[0-9]{4}-[0-9]{3,6}$/.test(needId)) throw new HttpError(400, 'ID kebutuhan data tidak valid');
  const rec = parseDataset(b);
  const row = await db.tx(async (t) => {
    const ins = await t.run('INSERT INTO dataset_submissions(id,owner_id,owner_name,owner_role,title,short_desc,full_desc,domain,kbli,visibility,sensitivity,layer,format,version,size_label,record_count,license,changelog,fulfilled_need_id,upload_json,status,submitted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [`tmp_${uid('d')}`, u.id, u.name, u.role, rec.title, rec.shortDesc, rec.fullDesc, rec.domain, rec.kbli, rec.vis, rec.sens, rec.layer, rec.format, rec.version, rec.size, rec.records, rec.license, rec.changelog,
        needId || null, rec.upload ? JSON.stringify(rec.upload) : null, 'Menunggu Validasi', now()]);
    const id = `DS-KOM-${String(SEED_MAX + ins.insertId).padStart(3, '0')}`;
    await t.run('UPDATE dataset_submissions SET id=? WHERE seq=?', [id, ins.insertId]);
    await savePreview(t, id, b.preview);
    await t.run('INSERT INTO dataset_versions(dataset_id,version,vdate,author,author_role,changes,upload_json) VALUES(?,?,?,?,?,?,?)',
      [id, rec.version, now().slice(0, 10), u.name, u.role, initialChange(rec), rec.upload ? JSON.stringify(rec.upload) : null]);
    if (needId) { // admin memenuhi kebutuhan data: usulan otomatis ditautkan dan masuk tahap kurasi
      const need = await t.get('SELECT * FROM data_needs WHERE id=? FOR UPDATE', [needId]);
      if (need) {
        if (!need.provider_id) await t.run('UPDATE data_needs SET provider_id=?,provider_name=?,provider_org=?,claimed_at=? WHERE id=?', [u.id, u.name, 'Admin · DJED Komdigi', now(), needId]);
        await t.run("UPDATE data_needs SET status='Dalam Kurasi',linked_dataset_id=? WHERE id=?", [id, needId]);
      }
    }
    await emit(t, 'dataset.submission.created', { datasetId: id, title: rec.title, ownerId: u.id, visibility: rec.vis }, ctx.cid);
    return t.get('SELECT * FROM dataset_submissions WHERE seq=?', [ins.insertId]);
  });
  ctx.status = 201; return (await dsViews([row], u))[0];
});
// Pengguna: miliknya + dataset Public yang sudah disetujui. Admin/validator/reviewer: seluruh pengajuan.
svc.get('/catalog/dataset-submissions', async (ctx) => {
  const u = ctx.auth();
  const rows = u.role === 'applicant' ? await db.all("SELECT * FROM dataset_submissions WHERE owner_id=? OR (status='Disetujui' AND visibility='Public') ORDER BY seq DESC", [u.id])
    : await db.all('SELECT * FROM dataset_submissions ORDER BY seq DESC');
  return dsViews(rows, u);
});
// Hanya Admin Validator. Setuju -> dataset masuk katalog (tabel datasets) dan dapat dipakai pengajuan GPU & permohonan akses.
svc.post('/catalog/dataset-submissions/:id/validation', async (ctx) => {
  const u = ctx.auth('validator'); const approve = ctx.body.decision === 'approve';
  if (!approve && ctx.body.decision !== 'reject') throw new HttpError(400, "decision harus 'approve' atau 'reject'");
  const note = clean(ctx.body.note, 1000);
  if (!approve && !note) throw new HttpError(400, 'Alasan penolakan wajib diisi');
  const row = await db.tx(async (t) => {
    const r = await t.get('SELECT * FROM dataset_submissions WHERE id=? FOR UPDATE', [ctx.params.id]);
    if (!r) throw new HttpError(404, 'Pengajuan dataset tidak ditemukan');
    if (r.status !== 'Menunggu Validasi') throw new HttpError(409, `Pengajuan sudah berstatus '${r.status}'`);
    const status = approve ? 'Disetujui' : 'Ditolak';
    const notes = approve ? (note || (r.visibility === 'Private' ? 'Disetujui (ACC) oleh Admin Validator. Dataset berstatus Private sehingga hanya dapat dilihat oleh pemilik data.'
      : 'Disetujui (ACC) oleh Admin Validator dan dipublikasikan ke Katalog Dataset untuk seluruh pengguna.')) : note;
    await t.run('UPDATE dataset_submissions SET status=?,validated_by=?,validated_at=?,validation_notes=? WHERE id=?', [status, u.name, now(), notes, r.id]);
    if (approve) {
      if ((await t.run('INSERT IGNORE INTO datasets VALUES(?,?,?,?,?,?,?,?)', [r.id, r.title, r.short_desc, r.owner_name || 'Pengguna', CLASS[r.sensitivity] || 'internal', 0, '[]', now()])).changes) {
        await t.run('INSERT INTO lineage(dataset_id,stage,detail) VALUES(?,?,?)', [r.id, 'Pengajuan Dataset', `Diajukan oleh ${r.owner_name} (${r.visibility}).`]);
        await t.run('INSERT INTO lineage(dataset_id,stage,detail) VALUES(?,?,?)', [r.id, `Kurasi AI (${r.layer})`, 'Divalidasi Admin Validator dan masuk katalog.']);
      }
      if (r.visibility === 'Private') await t.run('INSERT IGNORE INTO private_datasets VALUES(?,?)', [r.id, r.owner_id]);
    }
    if (r.fulfilled_need_id) { // sinkronkan status usulan kebutuhan data yang dipenuhi dataset ini
      const need = await t.get('SELECT * FROM data_needs WHERE id=? FOR UPDATE', [r.fulfilled_need_id]);
      if (need && approve) {
        if (!need.provider_id) await t.run('UPDATE data_needs SET provider_id=?,provider_name=?,provider_org=?,claimed_at=? WHERE id=?', [r.owner_id, r.owner_name, 'Admin · DJED Komdigi', now(), need.id]);
        await t.run("UPDATE data_needs SET status='Tersedia di Katalog',linked_dataset_id=? WHERE id=?", [r.id, need.id]);
        await emit(t, 'dataset.need.updated', { needId: need.id, title: need.title, requesterId: need.requester_id, status: 'Tersedia di Katalog' }, ctx.cid);
      } else if (need && need.provider_id) await t.run("UPDATE data_needs SET status='Menunggu Peninjauan' WHERE id=?", [need.id]);
    }
    await emit(t, 'dataset.submission.decided', { datasetId: r.id, title: r.title, ownerId: r.owner_id, status, note: notes }, ctx.cid);
    return t.get('SELECT * FROM dataset_submissions WHERE id=?', [r.id]);
  });
  return (await dsViews([row], u))[0];
});
// ---------- Manajemen Data: Admin mengubah / menghapus dataset (Public, atau Private miliknya sendiri) ----------
const adminCanManage = (r, u) => r.visibility === 'Public' || r.owner_id === u.id;
svc.post('/catalog/dataset-submissions/:id/update', async (ctx) => {
  const u = ctx.auth('admin'); const rec = parseDataset(ctx.body);
  const row = await db.tx(async (t) => {
    const r = await t.get('SELECT * FROM dataset_submissions WHERE id=? FOR UPDATE', [ctx.params.id]);
    if (!r || !adminCanManage(r, u)) throw new HttpError(404, 'Dataset tidak ditemukan');
    if (rec.vis === 'Private' && r.owner_id !== u.id) throw new HttpError(403, 'Hanya pemilik data yang dapat menjadikan dataset berstatus Private');
    const versionChanged = r.version !== rec.version || !!rec.changelog || !!rec.upload || r.visibility !== rec.vis;
    await t.run('UPDATE dataset_submissions SET title=?,short_desc=?,full_desc=?,domain=?,kbli=?,visibility=?,sensitivity=?,layer=?,format=?,version=?,size_label=?,record_count=?,license=?,upload_json=COALESCE(?,upload_json) WHERE id=?',
      [rec.title, rec.shortDesc, rec.fullDesc, rec.domain, rec.kbli, rec.vis, rec.sens, rec.layer, rec.format, rec.version, rec.size, rec.records, rec.license, rec.upload ? JSON.stringify(rec.upload) : null, r.id]);
    await savePreview(t, r.id, ctx.body.preview);
    if (versionChanged) await t.run('INSERT INTO dataset_versions(dataset_id,version,vdate,author,author_role,changes,upload_json) VALUES(?,?,?,?,?,?,?)',
      [r.id, rec.version, now().slice(0, 10), u.name, 'admin', rec.changelog || (rec.upload ? `Unggah paket data terbaru (${rec.upload.label}, ${rec.upload.fileCount} berkas · ${rec.upload.totalSizeLabel}).` : 'Pembaruan metadata & atribut dataset oleh Pemilik Data.'), rec.upload ? JSON.stringify(rec.upload) : null]);
    if (r.status === 'Disetujui') { // katalog ikut diperbarui; visibilitas Private disinkronkan
      await t.run('UPDATE datasets SET name=?,description=?,classification=? WHERE id=?', [rec.title, rec.shortDesc, CLASS[rec.sens] || 'internal', r.id]);
      if (rec.vis === 'Private') await t.run('INSERT IGNORE INTO private_datasets VALUES(?,?)', [r.id, r.owner_id]); else await t.run('DELETE FROM private_datasets WHERE dataset_id=?', [r.id]);
    }
    await emit(t, 'dataset.updated', { datasetId: r.id, title: rec.title, ownerId: r.owner_id, actorId: u.id }, ctx.cid);
    return t.get('SELECT * FROM dataset_submissions WHERE id=?', [r.id]);
  });
  return (await dsViews([row], u))[0];
});
svc.delete('/catalog/dataset-submissions/:id', async (ctx) => {
  const u = ctx.auth('admin');
  await db.tx(async (t) => {
    const r = await t.get('SELECT * FROM dataset_submissions WHERE id=? FOR UPDATE', [ctx.params.id]);
    if (!r || !adminCanManage(r, u)) throw new HttpError(404, 'Dataset tidak ditemukan');
    for (const tbl of ['dataset_versions', 'lineage', 'private_datasets', 'dataset_grants']) await t.run(`DELETE FROM ${tbl} WHERE dataset_id=?`, [r.id]);
    await t.run('DELETE FROM datasets WHERE id=?', [r.id]);
    await t.run("UPDATE access_requests SET status='Ditolak',reviewed_at=?,reviewed_by='Sistem',review_notes='Dataset dihapus dari katalog oleh Admin.' WHERE dataset_id=? AND status='Menunggu Verifikasi'", [now(), r.id]);
    await t.run("UPDATE data_needs SET linked_dataset_id=NULL,status=IF(provider_id IS NULL,'','Dalam Kurasi') WHERE linked_dataset_id=?", [r.id]);
    await t.run('DELETE FROM dataset_submissions WHERE id=?', [r.id]);
    await t.run('DELETE FROM dataset_previews WHERE dataset_id=?', [r.id]);
    await emit(t, 'dataset.deleted', { datasetId: r.id, title: r.title, ownerId: r.owner_id, actorId: u.id }, ctx.cid);
  });
  return { deleted: ctx.params.id };
});

// ---------- Kebutuhan Data ----------
const NEED_BASE = 2; // usulan bawaan di halaman = NEED-2026-001 dan -002; usulan baru melanjutkan dari 003
const URGENCY = ['Normal', 'Tinggi', 'Prioritas Riset'], NEED_STATUS = ['Menunggu Peninjauan', 'Dalam Kurasi', 'Tersedia di Katalog'];
const needView = (r, me) => ({ id: r.id, mine: r.requester_id === me.id, requesterName: r.requester_name, requesterOrg: r.requester_org, title: r.title, kbliSector: r.kbli, preferredFormat: r.preferred_format,
  urgency: r.urgency, coveragePeriod: r.coverage, description: r.description, justification: r.justification, providerMine: !!r.provider_id && r.provider_id === me.id, providerAdminName: r.provider_name || '',
  providerAdminOrg: r.provider_org || '', claimedAt: r.claimed_at || '', status: r.status || '', linkedDatasetId: r.linked_dataset_id || null, submittedAt: r.submitted_at });
// Pengguna mengusulkan kebutuhan data yang belum ada di katalog.
svc.post('/catalog/data-needs', async (ctx) => {
  const u = ctx.auth('applicant'); const b = ctx.body;
  const title = clean(b.title, 255), desc = clean(b.description, 4000), just = clean(b.justification, 4000);
  if (!title || !desc || !just) throw new HttpError(400, 'Judul, deskripsi data, dan justifikasi wajib diisi');
  const rec = [clean(b.requester_name, 190) || u.name, clean(b.requester_org, 255) || '-', title, oneOf(clean(b.kbli_sector, 10), KBLI, 'Sektor KBLI'),
    oneOf(clean(b.preferred_format, 10) || 'Parquet', FORMATS, 'Format'), oneOf(clean(b.urgency, 30) || 'Normal', URGENCY, 'Urgensi'), clean(b.coverage_period, 255) || 'Fleksibel', desc, just];
  const row = await db.tx(async (t) => {
    const ins = await t.run("INSERT INTO data_needs(id,requester_id,requester_name,requester_org,title,kbli,preferred_format,urgency,coverage,description,justification,status,submitted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,'',?)",
      [`tmp_${uid('n')}`, u.id, ...rec, now()]);
    const id = `NEED-2026-${String(NEED_BASE + ins.insertId).padStart(3, '0')}`;
    await t.run('UPDATE data_needs SET id=? WHERE seq=?', [id, ins.insertId]);
    await emit(t, 'dataset.need.created', { needId: id, title, requesterId: u.id }, ctx.cid);
    return t.get('SELECT * FROM data_needs WHERE seq=?', [ins.insertId]);
  });
  ctx.status = 201; return needView(row, u);
});
// Daftar usulan terlihat oleh semua pengguna dan admin (sama seperti di halaman).
svc.get('/catalog/data-needs', async (ctx) => { const u = ctx.auth(); return (await db.all('SELECT * FROM data_needs ORDER BY seq DESC')).map((r) => needView(r, u)); });
async function needTx(ctx, role, fn) {
  const u = ctx.auth(role);
  const row = await db.tx(async (t) => {
    const n = await t.get('SELECT * FROM data_needs WHERE id=? FOR UPDATE', [ctx.params.id]);
    if (!n) throw new HttpError(404, 'Usulan kebutuhan data tidak ditemukan');
    await fn(t, n, u); return t.get('SELECT * FROM data_needs WHERE id=?', [n.id]);
  });
  return needView(row, u);
}
// Admin bersedia memenuhi usulan (hanya satu admin penyedia per usulan).
svc.post('/catalog/data-needs/:id/claim', (ctx) => needTx(ctx, 'admin', async (t, n, u) => {
  if (n.provider_id) throw new HttpError(409, 'Usulan ini sudah dipenuhi admin lain');
  await t.run("UPDATE data_needs SET provider_id=?,provider_name=?,provider_org=?,claimed_at=?,status='Menunggu Peninjauan' WHERE id=?", [u.id, u.name, 'Admin · DJED Komdigi', now(), n.id]);
  await emit(t, 'dataset.need.updated', { needId: n.id, title: n.title, requesterId: n.requester_id, status: 'Menunggu Peninjauan' }, ctx.cid);
}));
svc.post('/catalog/data-needs/:id/unclaim', (ctx) => needTx(ctx, 'admin', async (t, n, u) => {
  if (n.provider_id !== u.id) throw new HttpError(403, 'Hanya admin penyedia yang boleh membatalkan');
  await t.run("UPDATE data_needs SET provider_id=NULL,provider_name=NULL,provider_org=NULL,claimed_at=NULL,status='' WHERE id=?", [n.id]);
}));
svc.post('/catalog/data-needs/:id/status', (ctx) => needTx(ctx, 'admin', async (t, n) => {
  const status = oneOf(clean(ctx.body.status, 30), NEED_STATUS, 'Status');
  if (!n.provider_id) throw new HttpError(409, 'Usulan belum memiliki admin penyedia');
  await t.run('UPDATE data_needs SET status=? WHERE id=?', [status, n.id]);
  await emit(t, 'dataset.need.updated', { needId: n.id, title: n.title, requesterId: n.requester_id, status }, ctx.cid);
}));

// ---------- Permohonan akses dataset ----------
const DURATIONS = ['1 Bulan', '3 Bulan', '6 Bulan', '12 Bulan'];
const arView = (r, me) => ({ id: r.id, datasetId: r.dataset_id, datasetTitle: r.dataset_title, requesterRole: r.requester_role, requesterName: r.requester_name,
  mine: r.requester_id === me.id, institution: r.institution, purposeCategory: r.purpose, justification: r.justification, requestedDuration: r.duration,
  gpuPackageId: r.gpu_package_id || '', gpuPackageLabel: r.gpu_package_label || '', status: r.status, submittedAt: r.submitted_at,
  reviewedAt: r.reviewed_at, reviewedBy: r.reviewed_by, reviewNotes: r.review_notes });
const text = (v, max) => String(v ?? '').trim().slice(0, max);
// Pemohon membuat permohonan. Validasi dataset terjadi di database milik catalog sendiri (tanpa memanggil service lain).
svc.post('/catalog/access-requests', async (ctx) => {
  const u = ctx.auth('applicant'); const b = ctx.body;
  const justification = text(b.justification, 2000), institution = text(b.institution, 255);
  if (!justification || !institution) throw new HttpError(400, 'Institusi dan justifikasi penggunaan wajib diisi');
  const duration = DURATIONS.includes(b.duration) ? b.duration : '3 Bulan';
  const ds = await db.get('SELECT id,name FROM datasets WHERE id=?', [text(b.dataset_id, 64)]);
  if (!ds) throw new HttpError(404, 'Dataset tidak ditemukan di katalog');
  if (await db.get('SELECT 1 x FROM dataset_grants WHERE dataset_id=? AND user_id=?', [ds.id, u.id])) throw new HttpError(409, 'Anda sudah memiliki akses ke dataset ini');
  const row = await db.tx(async (t) => {
    await t.get('SELECT id FROM datasets WHERE id=? FOR UPDATE', [ds.id]); // serialkan permohonan pada dataset yang sama agar tidak ada permohonan ganda
    if (await t.get("SELECT 1 x FROM access_requests WHERE dataset_id=? AND requester_id=? AND status='Menunggu Verifikasi'", [ds.id, u.id]))
      throw new HttpError(409, 'Permohonan untuk dataset ini masih menunggu verifikasi');
    const ins = await t.run('INSERT INTO access_requests(id,dataset_id,dataset_title,requester_id,requester_name,requester_role,institution,purpose,justification,duration,gpu_package_id,gpu_package_label,status,submitted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [`tmp_${uid('r')}`, ds.id, ds.name, u.id, u.name, u.role, institution, text(b.purpose, 255) || '-', justification, duration,
        text(b.gpu_package_id, 40), text(b.gpu_package_label, 255), 'Menunggu Verifikasi', now()]);
    const id = `REQ-2026-${String(1000 + ins.insertId).padStart(4, '0')}`;
    await t.run('UPDATE access_requests SET id=? WHERE seq=?', [id, ins.insertId]);
    await emit(t, 'dataset.access.requested', { accessRequestId: id, datasetId: ds.id, datasetTitle: ds.name, requesterId: u.id }, ctx.cid);
    return t.get('SELECT * FROM access_requests WHERE seq=?', [ins.insertId]);
  });
  ctx.status = 201; return arView(row, u);
});
// Pemohon melihat miliknya; admin/validator/reviewer melihat semua antrean.
svc.get('/catalog/access-requests', async (ctx) => {
  const u = ctx.auth(); const own = u.role === 'applicant';
  const rows = own ? await db.all('SELECT * FROM access_requests WHERE requester_id=? ORDER BY seq DESC', [u.id])
    : await db.all('SELECT * FROM access_requests ORDER BY seq DESC');
  return rows.map((r) => arView(r, u));
});
// Admin memutuskan. Dikunci FOR UPDATE agar dua keputusan bersamaan tidak lolos keduanya.
svc.post('/catalog/access-requests/:id/decision', async (ctx) => {
  const u = ctx.auth('admin'); const approve = ctx.body.decision === 'approve';
  if (!approve && ctx.body.decision !== 'reject') throw new HttpError(400, "decision harus 'approve' atau 'reject'");
  const note = text(ctx.body.note, 1000) || (approve ? 'Disetujui sesuai ketentuan lisensi dan tata kelola data.' : 'Permohonan belum memenuhi syarat klasifikasi.');
  const row = await db.tx(async (t) => {
    const r = await t.get('SELECT * FROM access_requests WHERE id=? FOR UPDATE', [ctx.params.id]);
    if (!r) throw new HttpError(404, 'Permohonan tidak ditemukan');
    if (r.status !== 'Menunggu Verifikasi') throw new HttpError(409, `Permohonan sudah berstatus '${r.status}'`);
    const status = approve ? 'Disetujui' : 'Ditolak';
    await t.run('UPDATE access_requests SET status=?,reviewed_at=?,reviewed_by=?,review_notes=? WHERE id=?', [status, now(), u.name, note, r.id]);
    if (approve) await t.run('INSERT IGNORE INTO dataset_grants(dataset_id,user_id,request_id,created) VALUES(?,?,?,?)', [r.dataset_id, r.requester_id, r.id, now()]);
    await emit(t, 'dataset.access.decided', { accessRequestId: r.id, datasetId: r.dataset_id, datasetTitle: r.dataset_title, requesterId: r.requester_id, status, note }, ctx.cid);
    return t.get('SELECT * FROM access_requests WHERE id=?', [r.id]);
  });
  return arView(row, u);
});
await subscribe(svc, db, {
  'request.approved': async (t, p, e) => {
    for (const ds of p.datasetIds) {
      await t.run('INSERT IGNORE INTO dataset_grants(dataset_id,user_id,request_id,created) VALUES(?,?,?,?)', [ds, p.applicantId, p.requestId, now()]);
      await emit(t, 'dataset.access.granted', { userId: p.applicantId, datasetId: ds, requestId: p.requestId }, e.cid);
    }
  },
});
svc.listen();
