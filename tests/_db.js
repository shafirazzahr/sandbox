// Helper tes: database sementara berawalan acak, dibuat/dihapus lewat user root (MYSQL_ROOT_PASSWORD).
import mysql from 'mysql2/promise';
const NAMES = ['identity', 'request', 'gpu', 'catalog', 'survey', 'notification', 'broker'];
export function testDb() {
  const prefix = 'akpt' + Math.random().toString(36).slice(2, 7);
  const root = { host: process.env.MYSQL_HOST || '127.0.0.1', port: +(process.env.MYSQL_PORT || 3306), user: process.env.MYSQL_ROOT_USER || 'root', password: process.env.MYSQL_ROOT_PASSWORD ?? '', allowPublicKeyRetrieval: true };
  return {
    env: { DB_PREFIX: prefix, MYSQL_HOST: root.host, MYSQL_PORT: String(root.port), MYSQL_USER: root.user, MYSQL_PASSWORD: root.password },
    async drop() { const c = await mysql.createConnection(root); for (const n of NAMES) await c.query(`DROP DATABASE IF EXISTS \`${prefix}_${n}\``); await c.end(); },
  };
}
