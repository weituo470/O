// Windows local QA. Pass the official desktop-bundled Codex CLI (not the
// desktop GUI). Only "--version" and "debug prompt-input" are ever invoked.
// No login, exec/resume, user prompt, remote model, raw prompt artifact, or
// machine Agent/ALL state is required. Run after "pnpm build".
import { spawnSync } from 'node:child_process';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { setTaskPolicy } from '../dist/desktop/main/task-policy.mjs';
import { SETTLEMENT_RULE } from '../dist/desktop/main/task-settlement.mjs';

const onWindows=process.platform==='win32';
if(!onWindows)throw Error('This probe requires the Microsoft Store Codex Windows package.');
const programFiles=resolve(process.env.ProgramFiles||'C:\\Program Files');
const packaged=path=>typeof path==='string'&&isAbsolute(path)&&resolve(path).toLowerCase().startsWith(join(programFiles,'WindowsApps','OpenAI.Codex_').toLowerCase())
  &&/\\app\\resources\\codex\.exe$/iu.test(path)&&existsSync(path);
const cli=[process.argv[2],...(process.env.PATH||'').split(';').map(p=>join(p,'codex.exe'))].find(packaged);
if(!cli)throw Error('Pass an installed OpenAI.Codex WindowsApps app/resources/codex.exe path.');
const root=realpathSync(tmpdir()),dir=mkdtempSync(join(root,'all-codex-offline-prompt-'));
const home=join(dir,'home'),codeHome=join(home,'.codex'),work=join(dir,'workspace'),roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
// Child keys are allowlisted. Do not inherit any OPENAI/other API key, auth
// path, real desktop socket, MCP config, provider URL, SSH agent or user PATH.
const env={
  SystemRoot:process.env.SystemRoot, WINDIR:process.env.WINDIR, COMSPEC:process.env.COMSPEC,
  HOME:home,USERPROFILE:home,CODEX_HOME:codeHome,APPDATA:roaming,LOCALAPPDATA:local,TEMP:dir,TMP:dir,
  PATH:join(process.env.SystemRoot,'System32'),
  ALL_PROXY:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost',
  OPENAI_BASE_URL:'http://127.0.0.1:1/v1',OTEL_SDK_DISABLED:'true',
};
function run(args){
  const p=spawnSync(cli,args,{env,cwd:work,windowsHide:true,timeout:22000,maxBuffer:12_000_000,encoding:'utf8'});
  // Never print stdout or stderr from prompt rendering, even in error paths.
  if(p.status!==0)throw Error('Native '+args.join(' ')+' failed: '+(p.error?.code||p.status||'no status')+'. No prompt logged.');
  return p.stdout;
}
function renderedRule(){
  const output=run(['debug','prompt-input']);
  let tree;
  try{tree=JSON.parse(output);}catch{throw Error('Native prompt was not valid JSON; its contents were not logged.');}
  const leaves=[];function descend(x){if(typeof x==='string')leaves.push(x);else if(x&&typeof x==='object')Object.values(x).forEach(descend);}
  descend(tree);
  // Avoid interpreting empty/unknown JSON as an apparently successful "off".
  if(!leaves.some(s=>s.length>80))throw Error('No prompt input text was found in debug output.');
  return leaves.some(s=>s.replaceAll('\r\n','\n').includes(SETTLEMENT_RULE));
}
try{
  for(const p of [work,codeHome,roaming,local])mkdirSync(p,{recursive:true});
  writeFileSync(join(codeHome,'config.toml'),[
    'model = "gpt-5-codex"','model_provider = "all_offline_fixture"','sandbox_mode = "read-only"',
    'check_for_update_on_startup = false','[analytics]','enabled = false',
    '[model_providers.all_offline_fixture]','name = "offline fixture"','base_url = "http://127.0.0.1:1/v1"',
    'wire_api = "responses"','requires_openai_auth = false','request_max_retries = 0','stream_max_retries = 0',''
  ].join('\n'),'utf8');
  const version=run(['--version']).trim();
  if(!/^codex-cli\s+[A-Za-z0-9.()+-]{1,80}(?:\s+\([^\r\n]{1,60}\))?$/u.test(version))throw Error('Unrecognized Codex CLI version; no renderer output logged.');
  const before=renderedRule();
  assert.equal(setTaskPolicy('codex',true,home).status,'installed');
  const afterInstall=renderedRule();
  assert.equal(setTaskPolicy('codex',false,home).status,'available');
  const afterRemove=renderedRule();
  console.log(JSON.stringify({cli:version,command:'debug prompt-input',before,afterInstall,afterRemove}));
  assert.deepEqual([before,afterInstall,afterRemove],[false,true,false]);
}finally{
  const abs=realpathSync(dir);
  if(dirname(abs).toLowerCase()!==root.toLowerCase()||!basename(abs).startsWith('all-codex-offline-prompt-')||lstatSync(dir).isSymbolicLink())
    throw Error('Unexpected temporary directory; cleanup refused.');
  rmSync(abs,{recursive:true,force:true,maxRetries:3,retryDelay:150});
}
