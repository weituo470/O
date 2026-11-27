import electron from 'electron';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, createReadStream, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDemo } from './demo-sources.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const at = (...parts) => join(root, ...parts);
const hashFile = async (path) => {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
};
if (process.platform !== 'win32' || !['x64', 'arm64'].includes(process.arch)) throw new Error('Windows x64 or arm64 required');
const meta = JSON.parse(readFileSync(at('package.json'), 'utf8'));
const version = meta.version;
const release = at('release');
mkdirSync(release, { recursive: true });
const key = createHash('sha256');
function include(relative) {
  for (const file of readdirSync(at(relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(relative, file.name);
    if (file.isDirectory()) include(path);
    else key.update(path).update(readFileSync(at(path)));
  }
}
include('dist');
include('integrations/dsh-locator');
include('integrations/settlement-bridge');
for (const file of ['pnpm-lock.yaml', 'package.json', 'THIRD_PARTY_NOTICES.md', 'scripts/demo-sources.mjs', 'scripts/package-win.mjs','scripts/dsh-bridge-setup.ps1']) {
  key.update(readFileSync(at(file)));
}
const name = `ALL-${version}-win-${process.arch}-${key.digest('hex').slice(0, 10)}`;
const target = join(release, name);
const zip = join(release, name + '.zip');
const partialZip = join(release, name + '.partial.zip');
const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
const latest = join(release, 'LATEST.json');
function copySynthetic(source, dest) {
  mkdirSync(dest, { recursive: true });
  for (const file of readdirSync(source, { withFileTypes: true })) {
    const a = join(source, file.name), b = join(dest, file.name);
    if (file.isDirectory()) copySynthetic(a, b);
    else if (file.isFile()) writeFileSync(b, readFileSync(a));
  }
}
if (!existsSync(zip) || !existsSync(join(target, 'ALL.exe'))) {
  if (existsSync(target)) throw new Error('Incomplete package directory exists; remove it manually before retrying');
  cpSync(dirname(electron), target, { recursive: true, force: false, errorOnExist: true });
  renameSync(join(target, 'electron.exe'), join(target, 'ALL.exe'));
  const wer = join(target, 'electron_wer.dll');
  if (existsSync(wer)) renameSync(wer, join(target, 'ALL_wer.dll'));
  const app = join(target, 'resources', 'app');
  mkdirSync(app, { recursive: true });
  cpSync(at('dist'), join(app, 'dist'), { recursive: true });
  cpSync(at('integrations','dsh-locator'),join(app,'integrations','dsh-locator'),{recursive:true});
  cpSync(at('integrations','settlement-bridge'),join(app,'integrations','settlement-bridge'),{recursive:true});
  mkdirSync(join(app,'scripts'),{recursive:true});
  cpSync(at('scripts','dsh-bridge-setup.ps1'),join(app,'scripts','dsh-bridge-setup.ps1'));
  cpSync(at('THIRD_PARTY_NOTICES.md'), join(app, 'THIRD_PARTY_NOTICES.md'));
  for (const pkg of ['react', 'react-dom']) {
    cpSync(at('node_modules', pkg, 'LICENSE'), join(app, 'LICENSE-' + pkg + '.txt'));
  }
  writeFileSync(join(app, 'package.json'), JSON.stringify({
    name: meta.name, productName: meta.productName, version, type: meta.type, main: meta.main,
  }));
  for (const source of createDemo().configs) {
    copySynthetic(source.root, join(app, 'demo', source.provider));
  }
  writeFileSync(join(target, 'README.txt'), '\uFEFFALL Windows candidate / ' + version
    + '\r\nRun ALL.exe in this directory. Keep the files together.\r\nUse ALL.exe --demo for synthetic data; normal startup does not scan user sessions.\r\n');
  const packed = spawnSync(tar, ['-a', '-cf', partialZip, '-C', release, name], { stdio: 'inherit', windowsHide: true });
  if (packed.error || packed.status !== 0) throw new Error('Could not archive the package');
  renameSync(partialZip, zip);
}
const report = { name, version, architecture: process.arch, electron: meta.devDependencies.electron,
  zip, exe: join(target, 'ALL.exe'), sha256: await hashFile(zip) };
writeFileSync(latest, JSON.stringify(report, null, 2) + '\n');
writeFileSync(zip + '.sha256', report.sha256 + '  ' + name + '.zip\n');
console.log(JSON.stringify(report, null, 2));
