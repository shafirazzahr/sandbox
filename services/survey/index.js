// Survey & Assessment Service: self-assessment data (klasifikasi risiko) + survei kepuasan. DB sendiri: akp_survey (MySQL)
import { createService, openDb, useOutbox, HttpError, uid, now } from '../../shared/lib.js';
const db = await openDb('survey', [
  `CREATE TABLE IF NOT EXISTS assessments(id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(64), answers TEXT, category VARCHAR(80), explanation TEXT, created VARCHAR(40), KEY ix_user (user_id))`,
  `CREATE TABLE IF NOT EXISTS satisfaction(id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(64), mode VARCHAR(20), answers MEDIUMTEXT, created VARCHAR(40), KEY ix_user (user_id))`]);
const emit = await useOutbox(db, 'survey');
const svc = createService('survey', 4005);
const YNU = ['yes', 'no', 'unknown'];
// Logika klasifikasi risiko dipindah dari frontend ke backend (sumber kebenaran tunggal)
function classify({ riskUnacceptable: a, riskSpecificData: b, riskSignificantImpact: c }) {
  if (a === 'yes') return ['Risiko tidak dapat diterima', 'Hentikan penggunaan sampai risiko ditinjau dan ditangani pihak berwenang.'];
  if (a === 'unknown') return ['Kategori risiko belum dapat ditentukan', 'Kriteria risiko tidak dapat diterima belum dapat dipastikan; selesaikan penilaian tersebut.'];
  if (b === 'yes' || c === 'yes') return ['Risiko tinggi', 'Terapkan pengamanan yang sesuai dan lakukan penilaian risiko mendalam sebelum penggunaan.'];
  if (b === 'unknown' || c === 'unknown') return ['Kategori risiko belum dapat ditentukan', 'Lengkapi informasi penggunaan data pribadi spesifik dan dampak sistem.'];
  return ['Risiko rendah', 'Kriteria risiko tidak dapat diterima maupun risiko tinggi tidak teridentifikasi; tetap tinjau kontrol keamanan.'];
}
svc.post('/surveys/assessment', async (ctx) => {
  const u = ctx.auth(); const answers = ctx.body.answers;
  if (!answers || ['riskUnacceptable', 'riskSpecificData', 'riskSignificantImpact'].some((k) => !YNU.includes(answers[k])))
    throw new HttpError(422, "answers.riskUnacceptable/riskSpecificData/riskSignificantImpact harus 'yes' | 'no' | 'unknown'");
  const [category, explanation] = classify(answers); const id = uid('asm');
  await db.tx(async (t) => {
    await t.run('INSERT INTO assessments VALUES(?,?,?,?,?,?)', [id, u.id, JSON.stringify(answers), category, explanation, now()]);
    await emit(t, 'survey.submitted', { userId: u.id, kind: 'assessment', category }, ctx.cid);
  });
  ctx.status = 201; return { id, category, explanation };
});
svc.post('/surveys/satisfaction', async (ctx) => {
  const u = ctx.auth(); const { mode, answers } = ctx.body;
  if (typeof mode !== 'string' || mode.length > 20 || !answers || typeof answers !== 'object') throw new HttpError(422, 'mode (string) dan answers (object) wajib');
  const id = uid('sat');
  await db.tx(async (t) => {
    await t.run('INSERT INTO satisfaction VALUES(?,?,?,?,?)', [id, u.id, mode, JSON.stringify(answers).slice(0, 20000), now()]);
    await emit(t, 'survey.submitted', { userId: u.id, kind: 'satisfaction', mode }, ctx.cid);
  });
  ctx.status = 201; return { id };
});
svc.get('/surveys/mine', async (ctx) => { const u = ctx.auth();
  return { assessments: await db.all('SELECT id,category,created FROM assessments WHERE user_id=?', [u.id]), satisfaction: await db.all('SELECT id,mode,created FROM satisfaction WHERE user_id=?', [u.id]) }; });
svc.get('/surveys/stats', async (ctx) => { ctx.auth('admin', 'reviewer');
  return { assessments_by_category: await db.all('SELECT category,COUNT(*) n FROM assessments GROUP BY category'),
    satisfaction_total: (await db.get('SELECT COUNT(*) n FROM satisfaction')).n }; });
svc.listen();
