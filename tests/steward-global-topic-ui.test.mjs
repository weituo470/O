// Exercise the real O composer, preload, IPC routing, local lookup and original
// locators. All source stores, the O profile and the OS ports are isolated.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';

const exact='找出关于  灯塔慢慢  的会话',unknown='找出关于  竹篱紫滩轴承  的会话';
const screenshotDir=fileURLToPath(new URL('../.local/qa/global-topic/',import.meta.url));
const shots=['same-name-two-tools','no-evidence','global-filename-evidence','review-access'];
const wait=n=>new Promise(r=>setTimeout(r,n));
if(!process.versions.electron){
  const {test}=await import('node:test');
  test('global topic from composer: original unscoped request never reaches model; same titles resolve to two distinct tools/IDs and a miss reports scope',{skip:process.platform!=='win32',timeout:75000},()=>{
    const root=mkdtempSync(join(tmpdir(),'o-global-topic-')),home=join(root,'home'),roam=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
    for(const p of [roam,local,join(home,'Desktop'),join(home,'Documents'),screenshotDir])mkdirSync(p,{recursive:true});
    const run=spawnSync(fileURLToPath(new URL('../node_modules/electron/dist/electron.exe',import.meta.url)),[fileURLToPath(import.meta.url)],{
      timeout:63000,windowsHide:true,encoding:'utf8',env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
        USERPROFILE:home,HOME:home,APPDATA:roam,LOCALAPPDATA:local,TEMP:root,TMP:root,O_GLOBAL_TEST:root}});
    assert.equal(run.status,0,[run.error?.message,run.stderr,run.stdout].filter(Boolean).join('\n'));
    for(const name of shots){const png=readFileSync(join(screenshotDir,name+'.png'));assert.equal(png.readUInt32BE(0),0x89504e47);assert.ok(png.length>9000);}
    console.log('Isolated real-renderer evidence: '+screenshotDir);
  });
}else{
  const {app}=await import('electron');
  async function run(){
    const base=process.env.O_GLOBAL_TEST;assert.ok(base,'synthetic test root required');
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    const home=process.env.USERPROFILE;assert.equal(home,join(base,'home'));
    configureDesktop(join(base,'profile'));app.setPath('desktop',join(home,'Desktop'));app.setPath('documents',join(home,'Documents'));
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.setFocusable(false);w.setOpacity(0);w.setSkipTaskbar(true);w.setIgnoreMouseEvents(true);w.webContents.setBackgroundThrottling(false);});
    const name='灯塔慢慢 · 港口照明方案',secret='PRIVATE_TEST_MARKER';
    const a={provider:'antigravity',root:join(base,'antigravity'),profile:'isolated-a'},c={provider:'claude',root:join(base,'claude'),profile:'isolated-c'};
    const ids={antigravity:randomUUID(),claude:randomUUID()};mkdirSync(a.root);mkdirSync(c.root);
    const native=new DatabaseSync(join(a.root,'conversation_summaries.db'));native.exec('CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT,last_modified_time TEXT,nesting_depth INTEGER,killed INTEGER,preview TEXT)');
    const put=native.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,0,0,?)');
    const artifactId=randomUUID(),filename='studio_business_card_front.png';
    put.run(ids.antigravity,name,'2026-11-29T12:00:00Z','');put.run(artifactId,'灯光控制台','2026-12-01T12:00:00Z',secret);native.close();
    const products=join(a.root,'brain',artifactId);mkdirSync(products,{recursive:true});writeFileSync(join(products,filename),secret);
    writeFileSync(join(c.root,'conversations.json'),JSON.stringify([{uuid:ids.claude,name,updated_at:'2026-12-01T12:00:00Z',chat_messages:[]}]));
    const d={provider:'dsh',root:join(base,'dsh'),profile:'isolated-d'};
    const ddir=join(d.root,'sessions',randomUUID()),dlog=join(ddir,'session.jsonl');
    mkdirSync(ddir,{recursive:true});writeFileSync(dlog,[
      {type:'session',id:randomUUID(),createdAt:'2026-12-01T12:00:00Z'},
      {type:'session/title',data:{title:'打样工序'}},
      {type:'user',data:{text:secret}},
    ].map(v=>JSON.stringify(v)).join('\n')+'\n');
    const port={register:()=>false,unregister(){}},sources=[a,c,d],model=[],network=[],decisions=[];
    const {win,openSteward,stewardWindow}=await startDesktop({show:false,sources,shortcutPort:port,stewardShortcutPort:port,
      io:{observeRequest:(url)=>{if(/^(?:https?|wss?):/i.test(url))network.push(url);}},
      launchPorts:{}, // Local locator only; never open a tool or actual browser.
      topicMetadataFixture:{confirm:async()=>{const d=decisions.shift();assert.ok(d,'unexpected metadata permission prompt');return d;}},
      intentFixture:async()=>{model.push('intent');throw Error('unexpected model intent');},
      stewardEngine:async()=>{model.push('engine');throw Error('unexpected model chat');},
      stewardApiFetch:async()=>{model.push('fetch');throw Error('unexpected model API');},
      stewardModels:{options:[],defaultModel:null,catalogNote:'isolated'}});
    await openSteward();const w=stewardWindow();w.setAlwaysOnTop(false);w.setContentSize(890,930);w.showInactive();
    const js=s=>w.webContents.executeJavaScript(s),read=()=>js("window.allDesktop.steward({op:'state'})"),q=JSON.stringify;
    const until=async(f,desc)=>{for(let i=0;i<160;i++){if(await f())return;await wait(45);}throw Error(desc+': '+await js('document.body.innerText.slice(-1700)'));};
    await until(()=>win.webContents.executeJavaScript('window.allDesktop.getWorkspaceStatus().then(s=>s.sessions===4)'),'three test sources indexed');
    const send=async text=>{
      const before=(await read()).messages.at(-1)?.id??0;
      await until(()=>js("!!document.querySelector('.steward-footer textarea')"),'composer mounted');
      await js("(()=>{const e=document.querySelector('.steward-footer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,"+q(text)+");e.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await until(()=>js("document.querySelector('.steward-footer button[type=submit]')?.disabled===false"),'can submit');
      await js("document.querySelector('.steward-footer button[type=submit]').click()");
      await until(async()=>{const m=(await read()).messages.slice(-2);return m[0]?.id>before&&m[0].text===text&&m[1]?.role==='assistant';},'persisted pair');
      const answer=(await read()).messages.at(-1);assert.equal(answer.origin?.kind,'local',text+' incorrectly routed to model');
      await until(()=>js("document.querySelectorAll('.steward-message.assistant').length>0"),'reply rendered');
      return answer;
    };
    const capture=async name=>{
      await js("[...document.querySelectorAll('.steward-message.assistant')].at(-1)?.scrollIntoView({block:'center'})");
      await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await wait(280);
      writeFileSync(join(screenshotDir,name+'.png'),(await w.webContents.capturePage()).toPNG());
    };
    const answer=await send(exact);assert.deepEqual(answer.suggestions.map(l=>[l.provider,l.title]).sort(),[['antigravity',name],['claude',name]]);
    assert.ok(Object.values(ids).every(id=>answer.text.includes(id)));assert.match(answer.text,/标题/u);assert.ok(!answer.text.includes(secret));
    const btns="[...document.querySelectorAll('.steward-message.assistant')].at(-1)?.querySelectorAll('.steward-resume')";
    await until(()=>js('('+btns+')?.length===2'),'two independent actions');await capture(shots[0]);
    for(const [p,label] of [['antigravity','Antigravity'],['claude','Claude']]){
      await js('Array.from('+btns+').find(b=>b.textContent.includes('+q(label)+')).click()');
      await until(()=>js("document.querySelector('.steward-feedback')?.textContent.includes("+q(ids[p])+")"),'original native ID, '+label);
    }
    // The recovery button must not opportunistically read transcripts or grant
    // consent. Observe reads only after the initial title-index scan is finished.
    const beforePermissions=(await read()).learning;assert.ok(!beforePermissions.permitted.includes('dsh'));
    const extraReads=[],restore=[];
    for(const op of ['openSync','readFileSync','createReadStream']){
      const saved=fs[op];restore.push(()=>{fs[op]=saved;});
      fs[op]=function(path,...args){if(path===dlog)extraReads.push(op);return saved.call(this,path,...args);};
    }
    syncBuiltinESMExports();decisions.push('cancel');
    const none=await send(unknown);assert.ok(!none.suggestion&&!none.suggestions?.length);assert.match(none.text,/未|无|没有/u);assert.match(none.text,/范围|索引|标题/u);
    assert.doesNotMatch(none.text,/截图发我|把.{0,16}(?:标题|搜索结果).{0,6}发(?:给)?我/u);assert.ok(!none.text.includes(name)&&!none.text.includes(secret));
    await capture(shots[1]);
    const accessBtn="[...document.querySelectorAll('.steward-message.assistant')].at(-1)?.querySelectorAll('button')";
    await until(()=>js('Array.from('+accessBtn+'??[]).some(b=>b.textContent.includes("查看检索权限"))'),'inspect permissions action on miss');
    await js('Array.from('+accessBtn+').find(b=>b.textContent.includes("查看检索权限")).click()');
    await until(()=>js("document.querySelector('.steward-notebook h2')?.textContent==='总管记忆'"),'opens existing source/learning notebook');
    const afterPermissions=(await read()).learning;
    assert.deepEqual(afterPermissions.permitted,beforePermissions.permitted);assert.equal(afterPermissions.enabled,beforePermissions.enabled);
    assert.deepEqual(extraReads,[]);assert.ok(!await js('document.body.innerText.includes('+q(secret)+')'));
    await capture(shots[3]);
    for(const fn of restore)fn();syncBuiltinESMExports();
    await js("document.querySelector('.steward-notebook header button').click()");
    decisions.push('once');const byFile=await send('帮我找之前关于名片设计的会话');
    assert.deepEqual((byFile.suggestions??[byFile.suggestion]).map(s=>[s.provider,s.title]),[['antigravity','灯光控制台']]);
    assert.ok(byFile.text.includes(artifactId)&&byFile.text.includes(filename)&&!byFile.text.includes(secret));
    await until(()=>js('Array.from('+btns+'??[]).filter(b=>b.textContent.includes("灯光控制台")).length===1'),'individual filename evidence locator');await capture(shots[2]);
    // Stale mixed-source history must not keep a revoked title/ID/action. It is
    // fine to suppress the whole receipt rather than leak the absent provider.
    sources.splice(sources.indexOf(c),1);const stale=(await read()).messages.find(m=>m.id===answer.id);
    assert.ok(stale&&!stale.text.includes(ids.claude));assert.ok(!(stale.suggestions??[stale.suggestion]).some(x=>x?.provider==='claude'));
    const current=await send(exact),kept=current.suggestions??[current.suggestion];assert.equal(kept.length,1);assert.equal(kept[0]?.provider,'antigravity');
    assert.deepEqual(model,[]);assert.deepEqual(network,[]);assert.deepEqual(decisions,[]);app.quit();
  }
  void run().catch(e=>{console.error(e);app.exit(1);});
}
