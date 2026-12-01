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
import { FlowStore } from '../dist/desktop/main/items/flow.mjs';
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
  test('Hand: selecting the older of two identically named Antigravity sessions preserves its exact ID, even after resorting',async t=>{
    const f=synthetic(temp(t)), local=openWorkspace(':memory:');
    try {
      const second=randomUUID(),title='反重力测试会话';
      f.put.run(second,title,'2026-11-27T17:11:00Z',0,0,secret);
      scanIntoIndex(local,[f.ag]);
      const index=new IndexReader(local),flow=new FlowStore(local,()=>[f.ag]);
      const hits=index.search(title),ids=hits.map(row=>row.nativeId);
      assert.deepEqual(ids,[second,f.aid]);
      // Keep the reference from the clicked row, not its title or list position.
      const select=row=>({provider:row.provider,profile:row.profile,nativeId:row.nativeId});
      const selected=select(hits[1]);
      f.db.prepare('UPDATE conversation_summaries SET last_modified_time=? WHERE conversation_id=?')
        .run('2026-11-30T02:00:00Z',f.aid);
      scanIntoIndex(local,[f.ag]);assert.deepEqual(index.search(title).map(row=>row.nativeId),[f.aid,second]);
      const noExternalActions=new Proxy({},{get:(_,key)=>()=>assert.fail('unexpected external action: '+String(key))});
      for(const [ref,otherId] of [[selected,second],[select(hits[0]),f.aid]]){
        const out=await flow.continueSession(ref,'open',noExternalActions,false);
        assert.equal(out.outcome,'manual');assert.equal(out.reason,'desktop_reference');
        assert.ok(out.fallback.includes(ref.nativeId));assert.ok(!out.fallback.includes(otherId));
      }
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
  test('Antigravity desktop history: an indexed UUID is not a desktop navigation capability or permission to clone into the CLI',async()=>{
    const src={provider:'antigravity',profile:'main',root:'synthetic'},target={provider:'antigravity',profile:'main',configuredProfile:'main',
      nativeId:randomUUID(),title:'同名测试会话',stale:false,inactive:false,canResume:false,cwd:null};
    // This is a locator-only installation. Even an explicit open/terminal must not
    // probe another agent, create a new conversation, or request a guessed URI.
    const ports=new Proxy({},{get:(_,k)=>assert.fail('unexpected OS/CLI dispatch: '+String(k))});
    const run=makeContinuation([src],ports);
    for(const action of ['open','terminal','copy']){
      const result=await run(target,action);
      assert.equal(result.outcome,'manual');assert.match(result.fallback,new RegExp(target.nativeId));
      assert.doesNotMatch(result.fallback,/antigravity:\/\/|agy\s+(?:-c|--conversation)|https?:\/\//i);
    }
    for(const t of [{...target,inactive:true},{...target,profile:'other'},{...target,nativeId:target.nativeId+'?x=1'}]){
      const result=await run(t,'open');assert.equal(result.outcome,'unavailable');assert.equal(result.fallback,null);
    }
    assert.equal((await makeContinuation([src],ports,false,()=>false)(target,'open')).outcome,'unavailable');
  });
  test('Electron: authorize default roots, search titles, open references, then revoke', {skip:process.platform!=='win32'},t=>{
    const data=temp(t),f=synthetic(data);f.db.close();
    const home=join(data,'home'),roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
    for(const d of [roaming,local])mkdirSync(d,{recursive:true});
    let screenshot='';
    if(process.env.O_QA_AGY_SHOT==='1'){
      const qa=fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(qa,{recursive:true});
      screenshot=join(mkdtempSync(join(qa,'agy-locator-')),'desktop-fallback.png');
    }
    const proc=spawnSync(realpathForElectron(),[fileURLToPath(import.meta.url)],{encoding:'utf8',windowsHide:true,timeout:40000,
      env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
        USERPROFILE:home,HOME:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:data,TEMP:data,ALL_NEW_SOURCES_QA:data,O_QA_AGY_FIXTURE_SCREEN:screenshot}});
    assert.equal(proc.status,0,[proc.error?.message,proc.stdout,proc.stderr].join('\n'));
    if(screenshot){assert.equal(readFileSync(screenshot).readUInt32BE(0),0x89504e47);t.diagnostic('Isolated Antigravity locator screenshot: '+screenshot);}
  });
  function realpathForElectron(){return fileURLToPath(new URL('../node_modules/electron/dist/electron.exe',import.meta.url));}
} else {
  const {app}=await import('electron');
  async function probe(){
    const base=process.env.ALL_NEW_SOURCES_QA;
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    configureDesktop(join(base,'workspace'));
    const opened=[], clipboard=[], port={register:()=>false,unregister(){}};
    let agyTarget=null;
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
    const {win}=await startDesktop({show:false,shortcutPort:port,stewardShortcutPort:port,
      sourceDefaults:{antigravity:join(base,'agy'),claude:join(base,'claude')},
      launchPorts:{openClaudeWeb:async u=>{opened.push(u);}},io:{writeClipboard:s=>clipboard.push(s)}});
    const ev=s=>win.webContents.executeJavaScript(s);
    const q=s=>'document.querySelector('+JSON.stringify(s)+')';
    const click=s=>ev(q(s)+'.click()');
    const ask=cmd=>ev('window.allDesktop.sourcePermissions('+JSON.stringify(cmd)+')');
    const until=async fn=>{for(let i=0;i<160;i++){const x=await fn();if(x)return x;await new Promise(r=>setTimeout(r,45));}throw Error('UI not ready');};
    if(process.env.O_QA_AGY_FIXTURE_SCREEN){win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setSkipTaskbar(true);win.setContentSize(1550,1000);win.showInactive();}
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
      if(provider==='claude'){
        assert.deepEqual(opened,['https://claude.ai/chat/'+id]);
        assert.equal(await ev('Boolean('+q('[data-testid=hand-copy-title]')+')'),false);
      }else{
        assert.deepEqual(opened,[]);assert.deepEqual(clipboard,[],'viewing a locator does not overwrite the clipboard');
        if(process.env.O_QA_AGY_FIXTURE_SCREEN){
          const rect=await ev(`(async()=>{const wrap=document.querySelector('.hand-result-scroll'),row=document.querySelector('#hand-session-0').closest('li');
            wrap.scrollIntoView({block:'nearest'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
            const a=wrap.getBoundingClientRect(),b=row.getBoundingClientRect(),last=document.querySelector('[data-testid=hand-copy-title]').getBoundingClientRect();
            if(last.bottom>a.bottom+2||!row.textContent.includes('不能一键'))throw Error('fallback or copy title not visible');
            return {x:Math.ceil(a.left),y:Math.ceil(a.top),width:Math.floor(a.width),height:Math.floor(Math.min(a.bottom,b.bottom+5)-a.top)};})()`);
          const img=await win.webContents.capturePage(rect);assert.ok(!img.isEmpty());const bytes=img.toPNG();assert.ok(bytes.length>8500);
          writeFileSync(process.env.O_QA_AGY_FIXTURE_SCREEN,bytes);
        }
        await click('[data-testid=hand-copy-title]');
        await until(()=>clipboard.length>0);assert.equal(clipboard.at(-1),title,'only the searchable indexed title, not ID or instructions');
        agyTarget=await ev("window.allDesktop.searchTitles('反重力测试会话').then(([s])=>({provider:s.provider,profile:s.profile,nativeId:s.nativeId}))");
      }
      await click('[data-testid=hand-copy]');
      await until(()=>clipboard.at(-1)?.includes(id));
    }
    await ask({op:'disable',provider:'claude'});
    assert.deepEqual(await ev("window.allDesktop.searchTitles('Claude 测试会话')"),[]);
    await set('Claude 测试会话');
    await until(()=>ev("!document.querySelector('#hand-session-0')"));
    assert.deepEqual((await ask({op:'list'})).enabled.map(x=>x.provider),['antigravity']);
    await ask({op:'disable',provider:'antigravity'});
    const size=clipboard.length;
    assert.ok(agyTarget);
    await ev("window.allDesktop.continueSession("+JSON.stringify({...agyTarget,title:'不可信的标题'})+",'copy-title').catch(()=>null)");
    assert.equal(clipboard.length,size,'revoked locator cannot copy a former or renderer-supplied title');
    app.quit();
  }
  void probe().catch(e=>{console.error(e);app.exit(1);});
}
