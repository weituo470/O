import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';

const self=fileURLToPath(import.meta.url),shots=fileURLToPath(new URL('../.local/qa/topic-search/',import.meta.url));
const topic='查找反重力里关于名片设计的会话';
const bodyOnly='松针徽章',miss='帮我找到我在反重力上开发的包含松针徽章的会话';
const chinese='名片设计：工作室双面排版',english='Studio Business Card Design',other='名片设计：其他工具的不同会话';
const unrelated='春季展台陈列';
const sleep=n=>new Promise(r=>setTimeout(r,n));

if(!process.versions.electron){
  const {test}=await import('node:test');
  test('real O composer: scoped Antigravity topic → authorized Chinese/English titles and precise clickable locator; no body or external call', {skip:process.platform!=='win32'},()=>{
    const root=mkdtempSync(join(tmpdir(),'o-topic-')),home=join(root,'home'),roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
    for(const d of [roaming,local,join(home,'Desktop'),join(home,'Documents'),shots])mkdirSync(d,{recursive:true});
    const run=spawnSync(fileURLToPath(new URL('../node_modules/electron/dist/electron.exe',import.meta.url)),[self],{windowsHide:true,encoding:'utf8',timeout:65000,
      env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,USERPROFILE:home,HOME:home,
        APPDATA:roaming,LOCALAPPDATA:local,TEMP:root,TMP:root,O_TOPIC_QA:root}});
    assert.equal(run.status,0,[run.error?.message,run.stdout,run.stderr].filter(Boolean).join('\n'));
    for(const name of ['chat-results','english-locator','title-only-miss']){
      const p=readFileSync(join(shots,name+'.png'));assert.equal(p.readUInt32BE(0),0x89504e47);assert.ok(p.length>8000);
    }
    console.log('Screenshots (real O, isolated data):',shots);
  });
}else{
  const {app}=await import('electron');
  async function run(){
    const base=process.env.O_TOPIC_QA;assert.ok(base);
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    configureDesktop(join(base,'profile'));const home=process.env.USERPROFILE;
    app.setPath('desktop',join(home,'Desktop'));app.setPath('documents',join(home,'Documents'));
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.setFocusable(false);w.setOpacity(0);w.setSkipTaskbar(true);w.setIgnoreMouseEvents(true);w.webContents.setBackgroundThrottling(false);});
    const a={provider:'antigravity',root:join(base,'agy'),profile:'sandbox-a'},c={provider:'claude',root:join(base,'claude'),profile:'sandbox-c'};
    for(const d of [a.root,c.root])mkdirSync(d,{recursive:true});
    const ag=new DatabaseSync(join(a.root,'conversation_summaries.db')),ids={[chinese]:randomUUID(),[english]:randomUUID()};
    ag.exec('CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT,last_modified_time TEXT,nesting_depth INTEGER,killed INTEGER,preview TEXT)');
    const entry=ag.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?)');
    for(const [ix,title] of [chinese,english,unrelated].entries())entry.run(ids[title]??randomUUID(),title,'2026-11-2'+(3-ix)+'T12:00:00Z',0,0,title===unrelated?bodyOnly:'');
    ag.close();
    writeFileSync(join(c.root,'conversations.json'),JSON.stringify([{uuid:randomUUID(),name:other,updated_at:'2026-11-28T12:00:00Z',chat_messages:[]}]));
    const sources=[a,c],port={register:()=>false,unregister(){}},model=[];
    const {win:main,openSteward,stewardWindow}=await startDesktop({show:false,sources,shortcutPort:port,stewardShortcutPort:port,
      stewardModels:{options:[],defaultModel:null,catalogNote:'QA'},stewardEngine:async brief=>{model.push(brief.question);return {reply:'MODEL-SENTINEL',sessionKey:null};},
      launchPorts:new Proxy({},{get:(_,key)=>()=>{throw Error('Unexpected OS launch '+String(key));}})});
    await openSteward();const w=stewardWindow();w.setAlwaysOnTop(false);w.setContentSize(840,930);w.showInactive();
    const js=s=>w.webContents.executeJavaScript(s),state=()=>js("window.allDesktop.steward({op:'state'})"),last=async()=>(await state()).messages.at(-1);
    const q=JSON.stringify,until=async(fn,label)=>{for(let i=0;i<170;i++){if(await fn())return;await sleep(40);}throw Error(label+': '+await js('document.body.innerText.slice(-1200)'));};
    const send=async text=>{
      const prior=(await last())?.id??0;
      await js(`(()=>{const el=document.querySelector('.steward-footer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${q(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await until(()=>js("document.querySelector('.steward-footer button[type=submit]')?.disabled===false"),'composer ready');
      await js("document.querySelector('.steward-footer button[type=submit]').click()");
      await until(async()=>{const tail=(await state()).messages.slice(-2);return tail[0]?.id>prior&&tail[0].text===text&&tail[1]?.role==='assistant';},'durable paired result');
      await until(()=>js(`[...document.querySelectorAll('.steward-message')].at(-2)?.textContent.includes(${q(text)})&&document.querySelectorAll('.steward-message.assistant').length>0`),'rendered real pair');
      return last();
    };
    const shot=async name=>{
      // Capture only this isolated O renderer, after compositor catches up with DOM.
      await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await sleep(320);
      const p=(await w.webContents.capturePage()).toPNG();assert.ok(p.length>8000);writeFileSync(join(shots,name+'.png'),p);
    };
    await until(async()=>(await main.webContents.executeJavaScript('window.allDesktop.getWorkspaceStatus()')).sessions===4,'two authorized native sources imported');
    await until(()=>js("!!document.querySelector('.steward-footer textarea')"),'chat');
    const answer=await send(topic);
    assert.equal(answer.origin?.kind,'local');const links=answer.suggestions??(answer.suggestion?[answer.suggestion]:[]);
    assert.deepEqual(links.map(x=>x.title).sort(),[chinese,english].sort());assert.ok(links.every(x=>x.provider==='antigravity'));
    assert.doesNotMatch(answer.text,new RegExp(other+'|'+unrelated+'|MODEL-SENTINEL|截图发我'));
    assert.match(answer.text,/①[^\n]*名片设计/u);assert.match(answer.text,/②[^\n]*Studio Business Card Design/u);
    const buttons="[...document.querySelectorAll('.steward-message.assistant')].at(-1).querySelectorAll('.steward-resume')";
    await until(()=>js('Array.from('+buttons+').length===2'),'two clickable evidence rows');
    await shot('chat-results');
    await js('Array.from('+buttons+').find(b=>b.textContent.includes('+q(english)+')).click()');
    await until(()=>js('document.querySelector(".steward-feedback")?.textContent.includes('+q(ids[english])+')'),'clicked English row must yield its exact native ID');
    assert.ok(!(await js('document.querySelector(".steward-feedback").textContent')).includes(ids[chinese]));
    await shot('english-locator');
    const none=await send(miss);assert.equal(none.origin?.kind,'local');assert.ok(!none.suggestion&&!none.suggestions?.length);
    assert.match(none.text,/标题|索引/u);assert.match(none.text,/未|没有|无/u);assert.ok(!none.text.includes(unrelated));
    await shot('title-only-miss');
    // Keep the indexed rows on disk but remove the source grant before asking again.
    sources.shift();const disabled=await send(topic);assert.equal(disabled.origin?.kind,'local');assert.ok(!disabled.suggestion&&!disabled.suggestions?.length);
    assert.match(disabled.text,/授权|未接入|未启用|未连接|未开启/u);assert.ok(!disabled.text.includes(english)&&!disabled.text.includes(chinese));
    const old=(await state()).messages.find(m=>m.id===answer.id);assert.ok(!old?.suggestion&&!old?.suggestions?.length);
    assert.ok(!old?.text.includes(english)&&!old?.text.includes(chinese),'old answer may not reveal revoked titles');
    await until(()=>js('!Array.from(document.querySelectorAll(".steward-resume")).some(b=>b.textContent.includes('+q(english)+'))'),'old link disabled after permission loss');
    await assert.rejects(()=>js("window.allDesktop.steward({op:'continue',id:"+JSON.stringify(answer.id)+",index:1})"),/会话|授权/u);
    assert.deepEqual(model,[]);app.quit();
  }
  void run().catch(e=>{console.error(e);app.exit(1);});
}
