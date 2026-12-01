import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDemo } from './demo-sources.mjs';

// Native Apple Silicon candidate. Input is a pinned official Electron archive and
// its published checksum list; run the ordinary app build before invoking this.
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('Apple Silicon macOS required');
const [zipPath, sumsPath, outputPath, ...extra] = process.argv.slice(2);
if (!zipPath || !sumsPath || !outputPath || extra.length) throw Error('Usage: pnpm package:mac <electron-arm64.zip> <SHASUMS256.txt> <output-directory>');
const source = fileURLToPath(new URL('../', import.meta.url));
const meta = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
const electron = meta.devDependencies.electron;
const filename = `electron-v${electron}-darwin-arm64.zip`;
const input = resolve(zipPath);
const output = resolve(outputPath);
const sha = p => createHash('sha256').update(readFileSync(p)).digest('hex');
const sums = readFileSync(sumsPath,'utf8').split(/\r?\n/).map(line=>line.trim().split(/\s+/));
const matches = sums.filter(([,file])=>file?.replace(/^\*/, '')===filename);
if (basename(input)!==filename || matches.length!==1 || !/^[a-fA-F0-9]{64}$/.test(matches[0][0]) ||
    sha(input)!==matches[0][0].toLowerCase()) throw Error('Electron archive version or checksum mismatch');
const run = (bin,args) => execFileSync(bin,args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const base = mkdtempSync(join(tmpdir(),'o-package-'));
const payload = join(base,'payload');
const bundle = join(payload,'O.app');
const bundleId = 'com.weituo470.o';
mkdirSync(payload);
run('/usr/bin/ditto',['-x','-k',input,base]);
renameSync(join(base,'Electron.app'),bundle);
const contents = join(bundle,'Contents');
const app = join(contents,'Resources','app');
mkdirSync(app);
const copy = (from,to=from) => cpSync(join(source,from),join(app,to),{recursive:true,errorOnExist:true,force:false});
copy('dist/desktop');
copy('dist/renderer');
copy('THIRD_PARTY_NOTICES.md');
copy('integrations/settlement-bridge');
for(const dep of ['react','react-dom']){
  const staged='licenses/LICENSE-'+dep+'.txt';
  copy(existsSync(join(source,staged))?staged:'node_modules/'+dep+'/LICENSE','LICENSE-'+dep+'.txt');
}
writeFileSync(join(app,'package.json'),JSON.stringify({
  name:meta.name,productName:meta.productName,version:meta.version,type:meta.type,main:meta.main,
}));
for(const config of createDemo().configs) {
  const target=join(app,'demo',config.provider);
  mkdirSync(join(app,'demo'),{recursive:true});
  cpSync(config.root,target,{recursive:true,errorOnExist:true,force:false});
}
const prop = (file,key,value) => run('/usr/bin/plutil',['-replace',key,'-string',value,file]);
const info = join(contents,'Info.plist');
prop(info,'CFBundleName','O');
prop(info,'CFBundleDisplayName','O');
prop(info,'CFBundleIdentifier',bundleId);
prop(info,'CFBundleShortVersionString',meta.version);
prop(info,'CFBundleVersion',meta.version);
// Electron uses its original executable name to detect development mode.
renameSync(join(contents,'MacOS','Electron'),join(contents,'MacOS','O'));
prop(info,'CFBundleExecutable','O');
const frameworks = join(contents,'Frameworks');
for(const name of readdirSync(frameworks).filter(name=>name.startsWith('Electron Helper')&&name.endsWith('.app'))) {
  const helper=join(frameworks,name);
  const file=join(helper,'Contents','Info.plist');
  const id=run('/usr/bin/plutil',['-extract','CFBundleIdentifier','raw',file]);
  if(!id.startsWith('com.github.Electron.'))throw Error('Unexpected Electron helper identity');
  prop(file,'CFBundleIdentifier',bundleId+id.slice('com.github.Electron'.length));
  const display=name.slice(0,-4).replace(/^Electron/,'O');
  prop(file,'CFBundleDisplayName',display);
  prop(file,'CFBundleName',display);
  const executable=name.slice(0,-4); // pinned Electron helpers use their bundle basename
  renameSync(join(helper,'Contents','MacOS',executable),join(helper,'Contents','MacOS',display));
  prop(file,'CFBundleExecutable',display);
  renameSync(helper,join(frameworks,display+'.app'));
}
// This is for local verification, not a Developer ID signature or notarization.
run('/usr/bin/codesign',['--force','--deep','--sign','-',bundle]);
run('/usr/bin/codesign',['--verify','--deep','--strict',bundle]);
const appsLink=join(payload,'Applications');
symlinkSync('/Applications',appsLink);
if(readlinkSync(appsLink)!=='/Applications')throw Error('Invalid install shortcut');
mkdirSync(output,{recursive:true});
const name=`O-${meta.version}-mac-arm64-internal.dmg`;
const path=join(output,name);
if(existsSync(path))throw Error('Refusing to overwrite '+path);
run('/usr/bin/hdiutil',['create','-srcfolder',payload,'-volname','O Internal Preview','-format','UDZO',path]);
run('/usr/bin/hdiutil',['verify',path]);
const hash=sha(path);
writeFileSync(path+'.sha256',`${hash}  ${name}\n`);
console.log(JSON.stringify({ path,bundle,sha256:hash,bundleId,electron,version:meta.version,signing:'ad-hoc',notarized:false }));
