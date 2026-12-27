import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const SERVICES = [
  ['event-broker', 'services/event-broker/index.js'], ['identity', 'services/identity/index.js'],
  ['request', 'services/request/index.js'], ['gpu', 'services/gpu/index.js'],
  ['catalog', 'services/catalog/index.js'], ['survey', 'services/survey/index.js'],
  ['notification', 'services/notification/index.js'], ['gateway', 'gateway/index.js'],
];
export function launch(name, env = {}, quiet = false) {
  const file = SERVICES.find((s) => s[0] === name)[1];
  const p = spawn(process.execPath, ['--no-warnings', file], { cwd: ROOT, env: { ...process.env, ...env }, stdio: quiet ? 'ignore' : 'inherit' });
  p.svcName = name; return p;
}
