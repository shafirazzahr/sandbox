import { SERVICES, launch } from './scripts/launcher.js';
const procs = SERVICES.map(([n]) => launch(n));
console.log('\n>>> Console: http://localhost:8080  (Ctrl+C untuk berhenti)\n');
const stop = () => { procs.forEach((p) => p.kill()); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
