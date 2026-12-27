// Notification Service: murni konsumen event (asinkron). DB sendiri: akp_notification (MySQL)
import { createService, openDb, subscribe, uid, now } from '../../shared/lib.js';
const db = await openDb('notification', [
  `CREATE TABLE IF NOT EXISTS notifications(seq BIGINT AUTO_INCREMENT PRIMARY KEY, id VARCHAR(64) NOT NULL UNIQUE, target VARCHAR(80), topic VARCHAR(120),
    title VARCHAR(255), body TEXT, created VARCHAR(40), KEY ix_target (target, seq))`]);
const svc = createService('notification', 4006);
const add = (t, target, topic, title, body) => t.run('INSERT INTO notifications(id,target,topic,title,body,created) VALUES(?,?,?,?,?,?)', [uid('ntf'), target, topic, title, body, now()]);
await subscribe(svc, db, {
  'dataset.need.created': (t, p) => add(t, 'role:admin', 'dataset.need.created', 'Usulan kebutuhan data baru', p.title),
  'dataset.need.updated': (t, p) => add(t, p.requesterId, 'dataset.need.updated', `Usulan kebutuhan data: ${p.status}`, p.title),
  'dataset.deleted': (t, p) => p.ownerId === p.actorId ? null : add(t, p.ownerId, 'dataset.deleted', 'Dataset Anda dihapus dari katalog oleh Admin', p.title),
  'dataset.updated': (t, p) => p.ownerId === p.actorId ? null : add(t, p.ownerId, 'dataset.updated', 'Dataset Anda diperbarui oleh Admin', p.title),
  'dataset.submission.created': (t, p) => add(t, 'role:validator', 'dataset.submission.created', 'Pengajuan tambah data menunggu validasi', p.title),
  'dataset.submission.decided': (t, p) => add(t, p.ownerId, 'dataset.submission.decided', `Pengajuan tambah data ${p.status === 'Disetujui' ? 'disetujui dan masuk katalog' : 'ditolak'}`, `${p.title}${p.status === 'Ditolak' && p.note ? ' — ' + p.note : ''}`),
  'dataset.access.requested': (t, p) => add(t, 'role:admin', 'dataset.access.requested', 'Permohonan akses dataset baru', p.datasetTitle),
  'dataset.access.decided': (t, p) => add(t, p.requesterId, 'dataset.access.decided', `Permohonan akses dataset ${p.status === 'Disetujui' ? 'disetujui' : 'ditolak'}`, `${p.datasetTitle}${p.status === 'Ditolak' && p.note ? ' — ' + p.note : ''}`),
  'request.submitted': (t, p) => add(t, 'role:reviewer', 'request.submitted', 'Pengajuan baru menunggu review', p.title),
  'request.reviewed': async (t, p) => { await add(t, p.applicantId, 'request.reviewed', 'Pengajuan lolos review', p.title); await add(t, 'role:validator', 'request.reviewed', 'Pengajuan menunggu validasi', p.title); },
  'request.rejected': (t, p) => add(t, p.applicantId, 'request.rejected', 'Pengajuan ditolak', `${p.title}${p.note ? ' — ' + p.note : ''}`),
  'request.approved': (t, p) => add(t, p.applicantId, 'request.approved', 'Pengajuan disetujui, provisioning berjalan', p.title),
  'gpu.allocation.created': (t, p) => add(t, p.ownerId, 'gpu.allocation.created', 'Alokasi GPU dibuat', `${p.gpu} GPU, kuota ${p.hours} jam`),
  'credential.issued': (t, p) => add(t, p.userId, 'credential.issued', 'Kredensial API dataset diterbitkan', p.datasetId),
  'request.provisioned': (t, p) => add(t, p.applicantId, 'request.provisioned', 'Semua sumber daya siap dipakai', p.title),
  'gpu.reservation.created': (t, p) => add(t, p.ownerId, 'gpu.reservation.created', 'Reservasi GPU dikonfirmasi', `${p.start} · ${p.days} hari · ${p.gpu} GPU`),
  'gpu.job.completed': (t, p) => add(t, p.ownerId, 'gpu.job.completed', 'Job selesai', p.name),
  'survey.submitted': (t, p) => add(t, 'role:admin', 'survey.submitted', 'Survei baru masuk', `${p.kind}${p.category ? ' · ' + p.category : ''}`),
});
svc.get('/notifications', async (ctx) => {
  const u = ctx.auth();
  return db.all('SELECT id,topic,title,body,created FROM notifications WHERE target IN (?,?) ORDER BY seq DESC LIMIT 50', [u.id, 'role:' + u.role]);
});
svc.listen();
