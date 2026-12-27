// GPU Scheduling Service: alokasi kuota, reservasi kapasitas, antrean job (simulasi Slurm). DB sendiri: akp_gpu (MySQL)
import { createService, openDb, useOutbox, subscribe, HttpError, uid, now } from '../../shared/lib.js';
const TOTAL_GPU = +process.env.TOTAL_GPU || 4;
const db = await openDb('gpu', [
  `CREATE TABLE IF NOT EXISTS allocations(id VARCHAR(64) PRIMARY KEY, request_id VARCHAR(64) NOT NULL UNIQUE, owner_id VARCHAR(64), gpu INT, hours_quota INT,
    hours_used INT NOT NULL DEFAULT 0, created VARCHAR(40), KEY ix_owner (owner_id))`,
  `CREATE TABLE IF NOT EXISTS reservations(id VARCHAR(64) PRIMARY KEY, owner_id VARCHAR(64), allocation_id VARCHAR(64), start VARCHAR(10), days INT, gpu INT, hours INT,
    status VARCHAR(12) NOT NULL DEFAULT 'ACTIVE', created VARCHAR(40), KEY ix_owner (owner_id))`,
  `CREATE TABLE IF NOT EXISTS jobs(id VARCHAR(64) PRIMARY KEY, owner_id VARCHAR(64), name VARCHAR(190), gpu INT, status VARCHAR(12), created VARCHAR(40), KEY ix_owner (owner_id))`,
  `CREATE TABLE IF NOT EXISTS gpu_capacity_lock(id INT PRIMARY KEY)`]);
await db.run('INSERT IGNORE INTO gpu_capacity_lock VALUES(1)');
const emit = await useOutbox(db, 'gpu');
const svc = createService('gpu', 4003);
if (process.env.DEMO_SEED !== '0') // alokasi untuk pengajuan demo 002 (kuota 192 jam, sama dengan portal GPU)
  await db.run("INSERT IGNORE INTO allocations(id,request_id,owner_id,gpu,hours_quota,created) VALUES('alc_demo','req_demo_002','u_applicant',4,192,?)", [now()]);
const DAY = 86400000;
const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s));
const today = () => new Date().toISOString().slice(0, 10);
async function occupancy(ex, from, days) {
  const rows = await ex.all("SELECT start,days,gpu FROM reservations WHERE status='ACTIVE'");
  return Array.from({ length: days }, (_, i) => {
    const d = addDays(from, i);
    const used = rows.filter((r) => d >= r.start && d < addDays(r.start, r.days)).reduce((s, r) => s + r.gpu, 0);
    return { date: d, used, free: Math.max(0, TOTAL_GPU - used) };
  });
}
// Kapasitas cluster dipakai bersama semua pengguna: reservasi/pembatalan diserialkan dengan mengunci satu baris.
const lockCapacity = (t) => t.get('SELECT id FROM gpu_capacity_lock WHERE id=1 FOR UPDATE');

svc.get('/internal/capacity', (ctx) => { ctx.internal(); return { total_gpu: TOTAL_GPU }; });
svc.get('/gpu/capacity', async (ctx) => {
  ctx.auth(); const from = validDate(ctx.query.from) ? ctx.query.from : today();
  return { total_gpu: TOTAL_GPU, days: await occupancy(db, from, Math.min(+ctx.query.days || 14, 180)) };
});
svc.get('/gpu/allocations', async (ctx) => db.all('SELECT * FROM allocations WHERE owner_id=?', [ctx.auth().id]));
svc.get('/gpu/reservations', async (ctx) => db.all('SELECT * FROM reservations WHERE owner_id=? ORDER BY start DESC', [ctx.auth().id]));
svc.post('/gpu/reservations', async (ctx) => {
  const u = ctx.auth('applicant', 'admin'); const { start, days, gpu } = ctx.body;
  if (!validDate(start) || start < today() || !Number.isInteger(days) || days < 1 || days > 30 || !Number.isInteger(gpu) || gpu < 1)
    throw new HttpError(422, 'start (YYYY-MM-DD, tidak boleh lampau), days (1-30), gpu (>=1) wajib');
  const res = await db.tx(async (t) => {
    await lockCapacity(t);
    const hours = gpu * days * 24;
    const alloc = await t.get('SELECT * FROM allocations WHERE owner_id=? AND gpu>=? AND hours_quota-hours_used>=? ORDER BY created LIMIT 1 FOR UPDATE', [u.id, gpu, hours]);
    if (!alloc) throw new HttpError(409, 'Tidak ada alokasi yang cukup (jumlah GPU maksimum atau sisa kuota jam tidak memadai)');
    const full = (await occupancy(t, start, days)).find((o) => o.free < gpu);
    if (full) throw new HttpError(409, `Kapasitas tidak cukup pada ${full.date} (tersisa ${full.free} GPU)`);
    const id = uid('rsv');
    await t.run('INSERT INTO reservations(id,owner_id,allocation_id,start,days,gpu,hours,created) VALUES(?,?,?,?,?,?,?,?)', [id, u.id, alloc.id, start, days, gpu, hours, now()]);
    await t.run('UPDATE allocations SET hours_used=hours_used+? WHERE id=?', [hours, alloc.id]);
    await emit(t, 'gpu.reservation.created', { ownerId: u.id, reservationId: id, start, days, gpu }, ctx.cid);
    return t.get('SELECT * FROM reservations WHERE id=?', [id]);
  });
  ctx.status = 201; return res;
});
svc.delete('/gpu/reservations/:id', async (ctx) => {
  const u = ctx.auth();
  return db.tx(async (t) => {
    await lockCapacity(t);
    const r = await t.get("SELECT * FROM reservations WHERE id=? AND owner_id=? AND status='ACTIVE' FOR UPDATE", [ctx.params.id, u.id]);
    if (!r) throw new HttpError(404, 'Reservasi aktif tidak ditemukan');
    await t.run("UPDATE reservations SET status='CANCELLED' WHERE id=?", [r.id]);
    await t.run('UPDATE allocations SET hours_used=hours_used-? WHERE id=?', [r.hours, r.allocation_id]);
    return { cancelled: r.id };
  });
});
svc.get('/gpu/jobs', async (ctx) => db.all('SELECT * FROM jobs WHERE owner_id=? ORDER BY created DESC LIMIT 30', [ctx.auth().id]));
svc.post('/gpu/jobs', async (ctx) => {
  const u = ctx.auth('applicant', 'admin'); const { name, gpu } = ctx.body;
  if (!name || !Number.isInteger(gpu) || gpu < 1) throw new HttpError(422, 'name & gpu wajib');
  const a = await db.get('SELECT MAX(gpu) g FROM allocations WHERE owner_id=?', [u.id]);
  if (!a.g || gpu > a.g) throw new HttpError(409, 'Tidak ada alokasi GPU yang mencukupi untuk job ini');
  const id = uid('job'); await db.run("INSERT INTO jobs VALUES(?,?,?,?,'QUEUED',?)", [id, u.id, name, gpu, now()]);
  ctx.status = 201; return db.get('SELECT * FROM jobs WHERE id=?', [id]);
});
// Simulasi scheduler Slurm: QUEUED -> RUNNING -> COMPLETED
let sched = false;
setInterval(async () => {
  if (sched) return; sched = true;
  try {
    await db.tx(async (t) => {
      for (const j of await t.all("SELECT * FROM jobs WHERE status='RUNNING' FOR UPDATE")) {
        await t.run("UPDATE jobs SET status='COMPLETED' WHERE id=?", [j.id]);
        await emit(t, 'gpu.job.completed', { ownerId: j.owner_id, jobId: j.id, name: j.name });
      }
      let free = TOTAL_GPU - (await t.get("SELECT CAST(COALESCE(SUM(gpu),0) AS SIGNED) s FROM jobs WHERE status='RUNNING'")).s;
      for (const j of await t.all("SELECT * FROM jobs WHERE status='QUEUED' ORDER BY created FOR UPDATE"))
        if (j.gpu <= free) { free -= j.gpu; await t.run("UPDATE jobs SET status='RUNNING' WHERE id=?", [j.id]); }
    });
  } catch (e) { console.error('[gpu] scheduler', e.message); }
  sched = false;
}, 4000).unref();

await subscribe(svc, db, {
  'request.approved': async (t, p, e) => {
    await t.run('INSERT IGNORE INTO allocations(id,request_id,owner_id,gpu,hours_quota,created) VALUES(?,?,?,?,?,?)', [uid('alc'), p.requestId, p.applicantId, p.gpu, p.hours, now()]);
    const a = await t.get('SELECT id FROM allocations WHERE request_id=?', [p.requestId]);
    await emit(t, 'gpu.allocation.created', { requestId: p.requestId, ownerId: p.applicantId, allocationId: a.id, gpu: p.gpu, hours: p.hours }, e.cid);
  },
});
svc.listen();
