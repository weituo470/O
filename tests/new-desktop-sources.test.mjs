import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { linkSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs';
import { basename,dirname,join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inventory } from '../dist/desktop/main/sources/inventory.mjs';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';
import { IndexReader,scanIntoIndex } from '../dist/desktop/main/index/store.mjs';
import { makeContinuation } from '../dist/desktop/main/launch/codex.mjs';

const date='2026-11-26T12:00:00Z',secret='must not index transcript or export account data';
function synthetic(base) {
  const ag={provider:'antigravity',profile:'a',root:join(base,'agy')},claude={provider:'claude',profile:'b',root:join(base,'claude')};
  mkdirSync(ag.root,{recursive:true});mkdirSync(claude.root,{recursive:true});
  const aid=randomUUID(), cid=randomUUID(), path=join(ag.root,'conversation_summaries.db');
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,title TEXT,last_modified_time TEXT,nesting_depth INTEGER,killed INTEGER,preview TEXT);`);
  const put=db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?)');
  put.run(aid,'反重力测试会话',date,0,0,secret);put.run(randomUUID(),'内部子代理',date,1,0,secret);
  put.run(randomUUID(),'已终止会话',date,0,1,secret);
  const cpath=join(claude.root,'conversations.json'),row={uuid:cid,name:'Claude 测试会话',updated_at:date,chat_messages:[{text:secret}]};
  writeFileSync(cpath,JSON.stringify([{...row,name:'旧标题',updated_at:'2025-11-18'},row,{...row,uuid:randomUUID(),incognito:true}]));
  writeFileSync(join(claude.root,'users.json'),secret);
  return {ag,claude,aid,cid,db,put,path,cpath,row};
}
const temp=t=>{
  const root=realpathSync(tmpdir()), p=mkdtempSync(join(root,'all-new-sources-'));
  t.after(()=>{
    const path=realpathSync(p);
    assert.equal(dirname(path),root);assert.match(basename(path),/^all-new-sources-[a-z\d]+$/i);
    try{rmSync(path,{recursive:true,force:true,maxRetries:5,retryDelay:150});}
    catch(e){if(!['EPERM','EBUSY','ENOTEMPTY'].includes(e.code))throw e;t.diagnostic('Synthetic TEMP retained: OS locked profile files');}
  });
  return p;
};
if(!process.versions.electron){
  test('desktop sources: active WAL, guarded files, metadata-only refresh and basename',t=>{
    const f=synthetic(temp(t)), local=openWorkspace(':memory:');
    try {
      const wal=readFileSync(f.path+'-wal');
      const {reports}=inventory([f.ag,f.claude]);
      assert.deepEqual(reports.map(r=>[r.scope,r.status,r.uniqueSessions]),[['desktop-index','ready',1],['desktop-export','ready',1]]);
      assert.equal(reports[0].sessions[0].nativeId,f.aid);
      assert.equal(reports[1].sessions[0].title,'Claude 测试会话');
      assert.deepEqual(readFileSync(f.path+'-wal'),wal);
      scanIntoIndex(local,[f.ag,f.claude]);
      assert.doesNotMatch(JSON.stringify(local.prepare('SELECT projection FROM index_file_projection').all()),new RegExp(secret));
      const idx=new IndexReader(local);assert.equal(idx.search('反重力')[0].nativeId,f.aid);assert.equal(idx.search(secret).length,0);
      f.db.prepare("UPDATE conversation_summaries SET title='实时更新' WHERE conversation_id=?").run(f.aid);
      writeFileSync(f.cpath,JSON.stringify([{...f.row,name:'Claude 更新'}]));
      scanIntoIndex(local,[f.ag,f.claude]);
      assert.equal(idx.search('实时更新')[0].nativeId,f.aid);assert.equal(idx.search('Claude 更新')[0].nativeId,f.cid);
      const unsafe=join(f.claude.root,'other');mkdirSync(unsafe);linkSync(f.cpath,join(unsafe,'conversations.json'));
      assert.equal(inventory([{...f.claude,root:unsafe}]).reports[0].issues[0].code,'linked_path');
    }finally{local.close();f.db.close();}
  });
  test('scope-checked locator never launches Antigravity, Claude uses an exact allowlisted chat URL',async()=>{
    const urls=[], id=randomUUID(),target={provider:'claude',nativeId:id,profile:'approved',configuredProfile:'approved',title:'测试',cwd:null,stale:false,inactive:false,canResume:false};
    const src={provider:'claude',profile:'approved',root:'unused'},p={openClaudeWeb:async url=>{urls.push(url);}};
    const run=makeContinuation([src],p), assertCopy=await run(target,'copy');
    assert.equal(assertCopy.reason,'desktop_reference');assert.equal(urls.length,0);
    assert.equal((await run(target,'open')).reason,'claude_web_requested');
    assert.deepEqual(urls,['https://claude.ai/chat/'+id]);
    await run({...target,nativeId:id+'?redirect=https://example.org'},'open');
    await makeContinuation([src],p,true)(target,'open');
    await makeContinuation([src],p,false,()=>false)(target,'open');
    await makeContinuation([{...src,provider:'antigravity'}],p)({...target,provider:'antigravity'},'open');
    assert.equal(urls.length,1);
  });
  test('Electron: authorize default roots, search titles, open references, then revoke', {skip:process.platform!=='win32'},t=>{
    const data=temp(t),f=synthetic(data);f.db.close();
    const home=join(data,'home'),roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
    for(const d of [roaming,local])mkdirSync(d,{recursive:true});
    const proc=spawnSync(realpathForElectron(),[fileURLToPath(import.meta.url)],{encoding:'utf8',windowsHide:true,timeout:40000,
      env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
        USERPROFILE:home,HOME:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:data,TEMP:data,ALL_NEW_SOURCES_QA:data}});
    assert.equal(proc.status,0,[proc.error?.message,proc.stdout,proc.stderr].join('\n'));
  });
  function realpathForElectron(){return fileURLToPath(new URL('../node_modules/electron/dist/electron.exe',import.meta.url));}
} else {
  const {app}=await import('electron');
  async function probe(){
    const base=process.env.ALL_NEW_SOURCES_QA;
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    configureDesktop(join(base,'workspace'));
    const opened=[], clipboard=[], port={register:()=>false,unregister(){}};
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.webContents.setBackgroundThrottling(false);});
    const {win}=await startDesktop({show:false,shortcutPort:port,stewardShortcutPort:port,
      sourceDefaults:{antigravity:join(base,'agy'),claude:join(base,'claude')},
      launchPorts:{openClaudeWeb:async u=>{opened.push(u);}},io:{writeClipboard:s=>clipboard.push(s)}});
    const ev=s=>win.webContents.executeJavaScript(s);
    const q=s=>'document.querySelector('+JSON.stringify(s)+')';
    const click=s=>ev(q(s)+'.click()');
    const ask=cmd=>ev('window.allDesktop.sourcePermissions('+JSON.stringify(cmd)+')');
    const until=async fn=>{for(let i=0;i<160;i++){const x=await fn();if(x)return x;await new Promise(r=>setTimeout(r,45));}throw Error('UI not ready');};
    const set=async text=>ev(`(()=>{const el=document.querySelector('#hand-search');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    const nav=label=>ev(`[...document.querySelectorAll('.app-nav button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`);
    await until(()=>ev("Boolean(document.querySelector('.app-nav'))"));
    assert.deepEqual((await ask({op:'discover-defaults'})).defaults.map(x=>x.provider),['antigravity','claude']);
    await nav('手边');
    for(const [provider,title] of [['antigravity','反重力测试会话'],['claude','Claude 测试会话']]){
      await set(title);
      const connect='[data-connect-default="'+provider+'"]';
      await until(()=>ev('Boolean('+q(connect)+')'));await click(connect);
      await until(()=>ev(q('#hand-session-0 strong')+'?.textContent==='+JSON.stringify(title)));
      await click('#hand-session-0');
      await until(()=>ev('Boolean('+q('[data-testid=session-locator]')+')'));
      const id=await ev(q('[data-testid=locator-id]')+'.textContent');
      if(provider==='claude')assert.deepEqual(opened,['https://claude.ai/chat/'+id]);else assert.deepEqual(opened,[]);
      await click('[data-testid=hand-copy]');
      await until(()=>clipboard.at(-1)?.includes(id));
    }
    await ask({op:'disable',provider:'claude'});
    assert.deepEqual(await ev("window.allDesktop.searchTitles('Claude 测试会话')"),[]);
    await set('Claude 测试会话');
    await until(()=>ev("!document.querySelector('#hand-session-0')"));
    assert.deepEqual((await ask({op:'list'})).enabled.map(x=>x.provider),['antigravity']);
    app.quit();
  }
  void probe().catch(e=>{console.error(e);app.exit(1);});
}
