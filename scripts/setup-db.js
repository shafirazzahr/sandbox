// Membuat 7 database + 7 user MySQL (database-per-service). Jalankan sekali: npm run db:setup
import fs from 'node:fs';
import readline from 'node:readline/promises';
import mysql from 'mysql2/promise';
const host = process.env.MYSQL_HOST || '127.0.0.1', port = +(process.env.MYSQL_PORT || 3306), user = process.env.MYSQL_ROOT_USER || 'root';
let password = process.env.MYSQL_ROOT_PASSWORD;
if (password === undefined) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  password = await rl.question(`Password MySQL untuk user '${user}' (${host}:${port}) [Enter jika kosong]: `); rl.close();
}
try {
  const c = await mysql.createConnection({ host, port, user, password, multipleStatements: true, allowPublicKeyRetrieval: true });
  await c.query(fs.readFileSync(new URL('../database/init.sql', import.meta.url), 'utf8'));
  const [rows] = await c.query("SHOW DATABASES LIKE 'sandbox\\_%'"); await c.end();
  console.log('\nBerhasil. Database tersedia:', rows.map((r) => Object.values(r)[0]).join(', '));
  console.log('Lanjutkan dengan: npm start');
} catch (e) {
  console.error(`\nGagal: ${e.code || ''} ${e.message}`);
  if (e.code === 'ECONNREFUSED') console.error('-> MySQL belum berjalan. Buka services.msc, cari "MySQL80", lalu Start.');
  if (e.code === 'ER_ACCESS_DENIED_ERROR') console.error('-> Password root salah.');
  process.exit(1);
}
