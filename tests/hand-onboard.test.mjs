// Exercise the real Electron UI/preload, permission registry, worker and search.
// Only temporary explicitly supplied sources; never launch DSH or scan the host.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const script=fileURLToPath(import.meta.url),project=dirname(dirname(script));
async function probe(){
  const {app}=await import('electron');
  const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
  const base=process.env.ALL_QA_HAND_ONBOARD;
  assert.equal(dirname(realpathSync(base)),realpathSync(tmpdir()));
  const home=join(base,'home'),root=join(home,'.dsh'),codex=join(home,'.codex');
  const cwd=join(base,'dsh_gpt'),id=randomUUID(),path=join(root,'sessions','work','session-'+id,'session.v4.jsonl');
  mkdirSync(cwd,{recursive:true});mkdirSync(dirname(path),{recursive:true});
  mkdirSync(join(codex,'sessions'),{recursive:true});
  writeFileSync(path,[{type:'session',version:4,id:'session-'+id,cwd,createdAt:Date.now()},
    {type:'session/title',seq:0,time:Date.now(),data:{title:'atomic'}}].map(r=>JSON.stringify(r)).join('\n')+'\n');
  configureDesktop(join(base,'workspace'));
  let picks=0;
  const {win}=await startDesktop({show:false,sourceDefaults:{dsh:root},
    sourcePicker:async p=>{assert.equal(p,'codex');picks++;return codex;},
    shortcutPort:{register:()=>true,unregister:()=>{}}});
  const call=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')');
  const wait=async(fn,label)=>{for(let i=0;i<160;i++){const x=await fn();if(x)return x;await new Promise(r=>setTimeout(r,50));}
    throw Error('UI missing: '+label+'; '+await call(()=>document.body.innerText.slice(0,1000)));};
  // Simulate foreground visibility for the production status poll without
  // showing a window on the user's desktop or sending real global keystrokes.
  await call(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});});
  await call(async()=>{
    const b=window.allDesktop,s=await b.sourcePermissions({op:'pick',provider:'codex'});
    return b.sourcePermissions({op:'enable',provider:'codex',token:s.draft.token});
  });
  await wait(()=>call(()=>{const b=[...document.querySelectorAll('.app-nav button')].find(x=>x.textContent==='手边');
    if(b)b.click();return !!b;}),'hand button');
  await wait(()=>call(()=>{const el=document.querySelector('#hand-search');if(!el)return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'atomic');
    el.dispatchEvent(new Event('input',{bubbles:true}));return true;}),'search input');
  const scope=await wait(()=>call(()=>{
    const btn=document.querySelector('[data-connect-default="dsh"]');return btn?.closest('.hand-search-scope')?.innerText;
  }),'unconnected DSH prompt');
  assert.match(scope,/已接入的会话来源：Codex/);assert.ok(scope.includes(root));
  assert.match(scope,/不保存正文，不上传/);assert.match(scope,/接入 DSH 并搜索/);
  assert.equal(picks,1);
  const before=await call(async()=>({sources:(await window.allDesktop.sourcePermissions({op:'list'})).enabled.map(x=>x.provider),
    n:(await window.allDesktop.searchTitles('atomic')).length}));
  assert.deepEqual(before,{sources:['codex'],n:0},'looking at search results is not consent');
  await call(()=>document.querySelector('[data-connect-default="dsh"]').click());
  const row=await wait(()=>call(()=>[...document.querySelectorAll('.hand-page .item-entry')]
    .find(x=>x.querySelector('strong')?.textContent==='atomic')?.textContent),'atomic reappears with the same query');
  assert.match(row,/DSH/);assert.equal(picks,1,'no new directory picker for a discovered default');
  assert.equal(await call(()=>document.querySelector('#hand-search').value),'atomic');
  const after=await call(async()=>({sources:(await window.allDesktop.sourcePermissions({op:'list'})).enabled.map(x=>x.provider),
    ids:(await window.allDesktop.searchTitles('atomic')).map(x=>x.nativeId)}));
  assert.deepEqual(after,{sources:['codex','dsh'],ids:[id]});
  writeFileSync(join(base,'result.json'),JSON.stringify({ok:true}));app.quit();
}
if(process.versions.electron){
  const {app}=await import('electron');void probe().catch(e=>{console.error(e);app.exit(1);});
}else{
  const {default:test}=await import('node:test');const {default:bin}=await import('electron');
  test('hand: Codex-only search → disclose DSH scope → one consent → atomic without leaving or retyping',t=>{
    const tmp=realpathSync(tmpdir()),base=mkdtempSync(join(tmp,'all-hand-onboard-'));
    t.after(()=>{if(dirname(realpathSync(base))!==tmp || !/^all-hand-onboard-[A-Za-z0-9]+$/.test(basename(base)))throw Error('unsafe fixture');
      try{rmSync(base,{recursive:true,force:true,maxRetries:3,retryDelay:100});}catch(e){if(!['EPERM','EBUSY','ENOTEMPTY'].includes(e.code))throw e;}});
    const home=join(base,'home'),local=join(home,'local'),roaming=join(home,'roaming');
    for(const p of [local,roaming])mkdirSync(p,{recursive:true});
    const result=spawnSync(bin,[script],{cwd:project,encoding:'utf8',windowsHide:true,timeout:45000,env:{
      SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,HOME:home,USERPROFILE:home,
      TEMP:tmp,TMP:tmp,APPDATA:roaming,LOCALAPPDATA:local,ALL_QA_HAND_ONBOARD:base}});
    assert.ifError(result.error);assert.equal(result.status,0,result.stderr||result.stdout);
    assert.equal(JSON.parse(readFileSync(join(base,'result.json'),'utf8')).ok,true);
  });
}
