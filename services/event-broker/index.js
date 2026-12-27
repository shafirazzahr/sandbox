// Event Broker (pub/sub durable, at-least-once, retry + exponential backoff + dead-letter). DB sendiri: akp_broker (MySQL)
// Antarmuka HTTP sengaja sederhana; di produksi ganti dengan RabbitMQ/Kafka tanpa mengubah kontrak event antar service.
import { createService, openDb, HttpError, now } from '../../shared/lib.js';
const db = await openDb('broker', [
  `CREATE TABLE IF NOT EXISTS messages(seq BIGINT AUTO_INCREMENT PRIMARY KEY, id VARCHAR(64) NOT NULL UNIQUE, topic VARCHAR(120), source VARCHAR(40),
    cid VARCHAR(64), payload MEDIUMTEXT, created VARCHAR(40))`,
  `CREATE TABLE IF NOT EXISTS subscriptions(service VARCHAR(40), topic VARCHAR(120), url VARCHAR(255), PRIMARY KEY(service, topic))`,
  `CREATE TABLE IF NOT EXISTS deliveries(id BIGINT AUTO_INCREMENT PRIMARY KEY, message_id VARCHAR(64), service VARCHAR(40), url VARCHAR(255),
    status VARCHAR(10) NOT NULL DEFAULT 'pending', attempts INT NOT NULL DEFAULT 0, next_at BIGINT NOT NULL DEFAULT 0, last_error VARCHAR(255),
    UNIQUE KEY uq_msg_svc (message_id, service), KEY ix_due (status, next_at))`]);
const MAX_ATTEMPTS = 8;
const svc = createService('event-broker', 4000);

svc.post('/subscribe', async (ctx) => {
  const { service, url, topics } = ctx.body;
  if (!service || !url || !Array.isArray(topics)) throw new HttpError(422, 'service, url, topics wajib');
  for (const t of topics) await db.run('INSERT INTO subscriptions VALUES(?,?,?) ON DUPLICATE KEY UPDATE url=VALUES(url)', [service, t, url]);
  return { subscribed: topics };
});
svc.post('/publish', async (ctx) => {
  const { id, topic, payload, source, cid } = ctx.body;
  if (!id || !topic) throw new HttpError(422, 'id & topic wajib');
  return db.tx(async (t) => {
    const r = await t.run('INSERT IGNORE INTO messages(id,topic,source,cid,payload,created) VALUES(?,?,?,?,?,?)', [id, topic, source || null, cid || null, JSON.stringify(payload ?? {}), now()]);
    if (r.changes) for (const s of await t.all('SELECT * FROM subscriptions WHERE topic=?', [topic]))
      await t.run('INSERT IGNORE INTO deliveries(message_id,service,url) VALUES(?,?,?)', [id, s.service, s.url]);
    return { accepted: true, duplicate: !r.changes };
  });
});
svc.get('/stats', async () => {
  const n = async (sql) => (await db.get(sql)).n;
  return {
    messages: await n('SELECT COUNT(*) n FROM messages'), subscriptions: await n('SELECT COUNT(*) n FROM subscriptions'),
    delivered: await n("SELECT COUNT(*) n FROM deliveries WHERE status='done'"),
    pending: await n("SELECT COUNT(*) n FROM deliveries WHERE status='pending'"), dead: await n("SELECT COUNT(*) n FROM deliveries WHERE status='dead'"),
  };
});
svc.get('/messages', async (ctx) => {
  const rows = await db.all('SELECT * FROM messages ORDER BY seq DESC LIMIT ' + Math.min(+ctx.query.limit || 20, 100));
  const del = rows.length ? await db.all('SELECT message_id,service,status,attempts FROM deliveries WHERE message_id IN (?)', [rows.map((m) => m.id)]) : [];
  return rows.map((m) => ({ id: m.id, topic: m.topic, source: m.source, cid: m.cid, created: m.created,
    deliveries: del.filter((d) => d.message_id === m.id).map(({ service, status, attempts }) => ({ service, status, attempts })) }));
});
svc.get('/dlq', () => db.all("SELECT * FROM deliveries WHERE status='dead'"));
svc.post('/dlq/:id/retry', async (ctx) => {
  await db.run("UPDATE deliveries SET status='pending',attempts=0,next_at=0 WHERE id=? AND status='dead'", [ctx.params.id]);
  return { requeued: true };
});

let busy = false;
setInterval(async () => {
  if (busy) return; busy = true;
  try {
    const due = await db.all("SELECT d.*, m.topic, m.payload, m.source, m.cid FROM deliveries d JOIN messages m ON m.id=d.message_id WHERE d.status='pending' AND d.next_at<=? ORDER BY d.id LIMIT 20", [Date.now()]);
    await Promise.all(due.map(async (d) => {
      try {
        const res = await fetch(d.url, { method: 'POST', signal: AbortSignal.timeout(4000),
          headers: { 'content-type': 'application/json', 'x-correlation-id': d.cid || '' },
          body: JSON.stringify({ id: d.message_id, topic: d.topic, payload: JSON.parse(d.payload), source: d.source, cid: d.cid }) });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        await db.run("UPDATE deliveries SET status='done',attempts=attempts+1 WHERE id=?", [d.id]);
      } catch (e) {
        const a = d.attempts + 1;
        await db.run('UPDATE deliveries SET attempts=?,status=?,next_at=?,last_error=? WHERE id=?',
          [a, a >= MAX_ATTEMPTS ? 'dead' : 'pending', Date.now() + Math.min(30000, 500 * 2 ** a), String(e.message).slice(0, 250), d.id]);
      }
    }));
  } catch (e) { console.error(e); }
  busy = false;
}, 300);
svc.listen();
