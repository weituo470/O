import electron from 'electron';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const fixture = args.length === 1 && args[0] === '--fixture';
if (args.length && !fixture) {
  console.error('Usage: dev.mjs [--fixture]');
  process.exit(2);
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.ALL_DATA_DIR ||= fileURLToPath(new URL('../.local/dev-data', import.meta.url));
const entry = fixture ? fileURLToPath(new URL('./fixture-desktop.mjs', import.meta.url)) : root;
const child = spawn(electron, [entry], { cwd: root, env, stdio: 'inherit' });
child.once('error', (err) => { console.error(err.message); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
