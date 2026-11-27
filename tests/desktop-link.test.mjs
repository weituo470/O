import assert from 'node:assert/strict';
import test from 'node:test';
import { publicDesktopHome, sameHome, threadLink } from '../dist/desktop/main/launch/desktop-link.mjs';
import { makeContinuation } from '../dist/desktop/main/launch/codex.mjs';

const home='C:\\Users\\Example\\.codex', profile='one', cwd='D:\\Example';
const s={provider:'codex',profile,root:home};
const t={provider:'codex',profile,configuredProfile:profile,nativeId:'36a38c80-dc75-4c18-88c2-d10000000000',title:'Synthetic',
  cwd,inactive:false,stale:false,canResume:true};
const bin='C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe';
function ports(accepted=true){
  const seen={desktop:[],terminals:0,discovery:0};
  return {seen,p:{desktopHome:home,roots:{programFiles:'C:\\Program Files',windows:'C:\\Windows'},
    directoryExists:p=>p===home||p===cwd||p==='D:\\backup',
    openDesktop:async id=>{seen.desktop.push(id);return accepted;},
    discover:async()=>{seen.discovery++;return {codex:bin,terminal:'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.0.0.0_x64__8wekyb3d8bbwe\\wt.exe',powershell:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'};},
    openTerminal:async()=>{seen.terminals++;return true;}
  }};
}
test('native desktop opens only the selected local UUID; no cwd required and no automatic second launch',async()=>{
  const {p,seen}=ports(), run=makeContinuation([s],p);
  assert.equal(threadLink(t.nativeId),'codex://threads/'+t.nativeId);
  for(const invalid of ['new','latest',t.nativeId+'?prompt=bad','//bad'])assert.throws(()=>threadLink(invalid));
  assert.deepEqual(await run(t,'open'),{outcome:'requested',reason:'desktop_requested',fallback:null,fallbackKind:'command'});
  assert.equal((await run({...t,cwd:null},'open')).fallbackKind,'reference');
  assert.deepEqual(seen,{desktop:[t.nativeId,t.nativeId],terminals:0,discovery:0});
  const no=ports(false); const rejected=await makeContinuation([s],no.p)(t,'open');
  assert.equal(rejected.reason,'desktop_unavailable');assert.equal(no.seen.terminals,0);
  assert.equal((await run(t,'terminal')).reason,'terminal_requested');
  const copy=await run(t,'copy');assert.equal(copy.reason,'manual_command');assert.ok(copy.fallback.includes(bin)&&copy.fallback.includes(t.nativeId));
  assert.equal(seen.terminals,1);assert.equal(seen.desktop.length,2);
  for(const state of ['background','foreground']) {
    const receipt=await makeContinuation([s],{...p,openDesktop:async()=>state})(t,'open');
    assert.equal(receipt.reason,'desktop_requested');assert.equal(receipt.desktopForeground,state==='foreground');
  }
});
test('custom homes, stale/disabled sessions, fixtures and other providers never dispatch a desktop URI',async()=>{
  const {p,seen}=ports();
  assert.equal(publicDesktopHome('C:\\Users\\Example',{}),home);
  assert.equal(publicDesktopHome('C:\\Users\\Example',{CODEX_HOME:'D:\\backup'}),null);
  assert.equal(publicDesktopHome('C:\\Users\\Example',{CODEX_SQLITE_HOME:'D:\\sql'}),null);
  assert.ok(sameHome('c:/users/Example/.codex/',home));
  assert.equal((await makeContinuation([{...s,root:'D:\\backup'}],p)(t,'open')).reason,'terminal_requested');
  for(const x of [{...t,stale:true},{...t,inactive:true},{...t,provider:'dsh'},{...t,nativeId:'new'}])await makeContinuation([s],p)(x,'open');
  for(const action of ['open','terminal','copy'])assert.equal((await makeContinuation([s],p,true)(t,action)).reason,'preview_only');
  assert.equal(seen.desktop.length,0);assert.equal(seen.terminals,1);
});
