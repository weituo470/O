import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,existsSync,readFileSync,realpathSync,writeFileSync,rmdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {dshPowerShellEnv} from '../dist/desktop/main/launch/dsh-powershell.mjs';

const setup=fileURLToPath(new URL('../scripts/dsh-bridge-setup.ps1',import.meta.url));
const isWindows=process.platform==='win32';
const skip=!isWindows;
const pkg='all-dsh-locator';
test('Windows PowerShell bridge does not inherit an incompatible launcher module path',{skip},()=>{
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const parent={...process.env,psmodulepath:'X:\\wrong-modules',PSModulePath:'X:\\also-wrong'};
  const env=dshPowerShellEnv(ps,parent);
  assert.equal(parent.PSModulePath,'X:\\also-wrong');
  assert.deepEqual(Object.keys(env).filter(k=>k.toLowerCase()==='psmodulepath'),['PSModulePath']);
  assert.equal(execFileSync(ps,['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; (Get-Command Get-FileHash).Name; Add-Type -AssemblyName UIAutomationClient"],{env,windowsHide:true,encoding:'utf8'}).trim(),'Get-FileHash');
});
function fixture(t){
  const temp=realpathSync(tmpdir()),root=join(temp,'all-dsh-setup-'+randomUUID().replaceAll('-','')),dir=join(root,'profiles','desktop');
  mkdirSync(dir,{recursive:true});
  t.after(()=>{assert.equal(dirname(realpathSync(root)),temp);assert.match(basename(root),/^all-dsh-setup-[a-f0-9]{32}$/);
    rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  writeFileSync(join(root,'.synthetic-fixture'),'ALL-DSH-SETUP-FIXTURE-v1');
  const manifest=join(dir,'package.json'), modules=join(dir,'node_modules'),dest=join(modules,pkg);
  const original=JSON.stringify({private:true,description:'synthetic',dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}},null,2)+'\n';
  writeFileSync(manifest,original); const yaml=join(dir,'cordis.patch.yml');writeFileSync(yaml,'# user-owned synthetic patch\n[]\n');
  function run(mode,consent=true){
    const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const r=spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-File',setup,'-Mode',mode,'-SourceRoot',root,'-Fixture',...(consent?['-Consent']:[])],
      {encoding:'utf8',windowsHide:true,timeout:30000});
    assert.ifError(r.error);const out=JSON.parse(r.stdout.replace(/^\uFEFF/u,'').trim());assert.equal(r.status,out.ok?0:1,r.stderr);return out;
  }
  return {root,dir,dest,manifest,original,run,yaml};
}
test('DSH setup: explicit consent, scoped install, repeat, friendly lock refusal and pristine removal',{skip},t=>{
  const f=fixture(t);
  assert.equal(f.run('Status',false).state,'not-installed');assert.equal(f.run('Install',false).code,'consent_required');
  const lock=join(f.dir,'lock');writeFileSync(lock,'synthetic lock');
  assert.equal(f.run('Install').code,'profile_busy');assert.equal(readFileSync(lock,'utf8'),'synthetic lock');rmSync(lock);
  const r=f.run('Install');assert.deepEqual([r.ok,r.state,r.restartRequired],[true,'enabled',true],JSON.stringify(r));
  assert.ok(readFileSync(join(f.dest,'client.js'),'utf8').includes(JSON.stringify(f.root)));
  assert.equal(JSON.parse(readFileSync(f.manifest)).dsh.profile.bundles.at(-1),pkg);
  assert.equal(readFileSync(join(f.dir,'.all-dsh-locator-v1','package.before.json'),'utf8'),f.original);
  assert.equal(f.run('Status',false).state,'enabled');assert.equal(f.run('Install').restartRequired,false);
  assert.equal(f.run('Remove',false).code,'consent_required');assert.equal(f.run('Remove').state,'not-installed');
  assert.equal(readFileSync(f.manifest,'utf8'),f.original);assert.equal(readFileSync(f.yaml,'utf8'),'# user-owned synthetic patch\n[]\n');
  assert.equal(existsSync(f.dest),false);
});
test('DSH setup: preserve intervening edits and refuse tampered or preexisting assets',{skip},t=>{
  const f=fixture(t);mkdirSync(f.dest,{recursive:true});writeFileSync(join(f.dest,'untouched'),'KEEP');
  assert.equal(f.run('Install').code,'conflict');assert.equal(readFileSync(join(f.dest,'untouched'),'utf8'),'KEEP');
  rmSync(join(f.dest,'untouched'));rmdirSync(f.dest); // empty local test directory
  assert.equal(f.run('Install').ok,true);
  const client=join(f.dest,'client.js'),pristine=readFileSync(client);writeFileSync(client,'// user edit');
  assert.equal(f.run('Remove').code,'files_changed');assert.equal(readFileSync(client,'utf8'),'// user edit');
  writeFileSync(client,pristine);
  writeFileSync(f.manifest,readFileSync(f.manifest,'utf8').replace('synthetic','new-description'));
  assert.equal(f.run('Remove').ok,true);assert.equal(readFileSync(f.manifest,'utf8'),f.original.replace('synthetic','new-description'));
});
// Read-only use of the audited official profile loader, running as a windowless
// temporary Electron app. No real account, session data or live DSH process.
test('installed official Desktop app boot resolves the synthetic profile bundle and composes its entry',{
  skip:skip || process.env.ALL_DSH_SETUP_OFFICIAL!=='1'},t=>{
  const f=fixture(t);assert.equal(f.run('Install').ok,true);
  const asar=join(process.env.LOCALAPPDATA,'Programs','DeepSeek Harness','resources','app.asar');
  const electron=createRequire(import.meta.url)('electron');
  const program=join(f.root,'loader.cjs'), output=join(f.root,'actual-loader.json');
  writeFileSync(program, `const {app}=require('electron'),fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
app.setPath('userData',process.env.ALL_DATA);app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
(async()=>{const asar=process.env.ALL_TEST_ASAR,root=process.env.DSH_HOME;
const base=path.join(asar,'dsh'), boot=await import(pathToFileURL(path.join(base,'node_modules','@deepseek-ai','dsh-app-boot','lib','index.js')));
const profile=boot.loadProfile('ALL isolated verifier','desktop',path.join(base,'package.json'),root,{userLayer:false});
const bundle=profile.layers.find(x=>x.packageName==='all-dsh-locator');
if(!bundle)throw Error(JSON.stringify(profile.skippedBundles));
const composed=boot.composeEntries(profile.layers.map(x=>x.patches));
fs.writeFileSync(process.env.ALL_OUT,JSON.stringify({name:bundle.packageName,patchPaths:bundle.patchPaths,entries:composed.filter(x=>x.id==='all-dsh-locator')}));
app.exit(0);})().catch(e=>{console.error(e); app.exit(1);});`);
  const user=join(f.root,'user'),local=join(user,'Local'),roam=join(user,'Roaming'),data=join(user,'u');
  [local,roam,data].forEach(p=>mkdirSync(p,{recursive:true}));
  const r=spawnSync(electron,[program,'--user-data-dir='+data],{windowsHide:true,timeout:30000,encoding:'utf8',
    env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:tmpdir(),TMP:tmpdir(),USERPROFILE:user,HOME:user,LOCALAPPDATA:local,APPDATA:roam,
      DSH_HOME:f.root,DSH_TELEMETRY_DISABLED:'1',ALL_TEST_ASAR:asar,ALL_DATA:data,ALL_OUT:output}});
  assert.ifError(r.error);assert.equal(r.status,0,r.stderr||r.stdout);
  const manifest=JSON.parse(readFileSync(output));assert.deepEqual(manifest.patchPaths,[join(f.dest,'cordis.patch.yml')]);
  assert.equal(manifest.entries.length,1);assert.equal(manifest.entries[0].name,pkg);
});
