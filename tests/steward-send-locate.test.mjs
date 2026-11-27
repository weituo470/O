import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {locateProjectReply,locateProjectTerm} from '../dist/desktop/main/steward-locate.mjs';

const term='游戏小镇',ask='帮我找到  游戏小镇的最新进度在哪个工具的哪个会话';
const date='2026-11-25T08:00:00Z';
if(!process.versions.electron){
  const {test}=await import('node:test');
  test('latest matching project sessions are unique, permission-filtered and not misreported as progress',()=>{
    for(const q of [ask,'帮我找「游戏小镇」最近的会话','游戏小镇最近一次在哪个工具聊的','游戏小镇在哪聊的',
      '帮我找游戏小镇最新进展的会话','游戏小镇的最新进展在哪'])assert.equal(locateProjectTerm(q),term,q);
    for(const q of ['帮我写游戏小镇的下一步计划','我有哪些项目','如果游戏小镇的进度在哪个会话','哪个工具更好'])assert.equal(locateProjectTerm(q),null,q);
    const make=(provider,title,updatedAt,opts={})=>({provider,title,updatedAt,nativeId:randomUUID(),profile:'t',...opts});
    const older=make('grokbot','游戏小镇设定',date), newer=make('codex','游戏小镇版本修复','2026-11-27T02:00:00Z');
    const unrelated=make('claude','其他项目','2026-11-28T02:00:00Z');
    const archived=make('claude','游戏小镇旧档','2026-11-30T02:00:00Z',{archived:true}), stale=make('dsh','游戏小镇失效','2026-11-30T02:00:00Z',{stale:true});
    const snap={lanes:[{projects:[{id:'independent:one',name:term,sessions:[older,archived,stale,unrelated]},{id:'workspace:project',name:term,sessions:[newer,older]}]}]};
    // Keep the unrelated session in an independent title group; no workspace imputation.
    const first=locateProjectReply(term,snap);assert.deepEqual(first.links.map(x=>x.ref.nativeId),[newer.nativeId,older.nativeId]);
    assert.match(first.reply,/不能只凭时间判定/);assert.doesNotMatch(first.reply,/其他项目|旧档|失效/);
    const withProof=locateProjectReply(term,snap,[],[{...older,text:'已完成关卡编辑器原型'}]);
    assert.equal(withProof.links[0].ref.nativeId,older.nativeId);
    assert.match(withProof.reply,/已确认的进展：已完成关卡编辑器原型/);
    assert.match(locateProjectReply('不存在的项目',snap,[],[],['codex','claude']).reply,/已接入的 Codex、Claude 桌面版/);
  });
  test('durable user message is excluded from model history until paired with a valid reply',()=>{
    const s=new StewardStore(':memory:');
    try{
      const brief={question:'test',recent:[],projects:[]},token=randomUUID();
      const first=s.queue('test',token);
      assert.deepEqual(s.messages(),[{id:first,role:'user',text:'test',delivery:'waiting',sendToken:token}]);
      assert.deepEqual(s.messages(0),[]);
      assert.throws(()=>s.append('test',{reply:' '},brief,0,{kind:'codex'},first));s.failQueued(first);
      assert.equal(s.messages()[0].delivery,'failed');assert.deepEqual(s.messages(0),[]);
      const next=s.queue('two',randomUUID());
      s.append('two',{reply:'ok',sessionKey:null},brief,0,{kind:'codex'},next);
      assert.deepEqual(s.messages().map(m=>[m.text,m.delivery]),[['test','failed'],['two','answered'],['ok',undefined]]);
      assert.equal(s.messages(0).length,2);
      const interrupted=s.queue('three',null);s.interruptWaiting();assert.equal(s.messages().at(-1).id,interrupted);
      assert.equal(s.messages().at(-1).delivery,'interrupted');assert.equal(s.messages(0).length,2);
    }finally{s.db.close();}
  });
  test('Electron: location without model; pending bubble across windows; failure and restart preserve text', {skip:process.platform!=='win32'},()=>{
    const basedir=fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(basedir,{recursive:true});
    const root=mkdtempSync(join(basedir,'send-locate-')),home=join(root,'home'),roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
    for(const d of [roaming,local])mkdirSync(d,{recursive:true});
    for(const phase of ['run','reopen']){
      const {status,error,stdout,stderr}=spawnSync(fileURLToPath(new URL('../node_modules/electron/dist/electron.exe',import.meta.url)),[fileURLToPath(import.meta.url)],{
        encoding:'utf8',windowsHide:true,timeout:40000,env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
          HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:root,TEMP:root,ALL_SEND_QA:root,ALL_SEND_PHASE:phase}});
      assert.equal(status,0,[phase,error?.message,stdout,stderr].filter(Boolean).join('\n'));
    }
  });
}else{
  const {app}=await import('electron');
  async function probe(){
    const base=process.env.ALL_SEND_QA,phase=process.env.ALL_SEND_PHASE;
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    configureDesktop(join(base,'workspace'));
    const agy=join(base,'agy'),claude=join(base,'claude'),cid='01a291ff-55e3-765b-a603-925d8666cb53';
    if(phase==='run'){
      for(const d of [agy,claude])mkdirSync(d,{recursive:true});
      const d=new DatabaseSync(join(agy,'conversation_summaries.db'));
      d.exec('CREATE TABLE conversation_summaries(conversation_id,title,last_modified_time,nesting_depth,killed)');
      d.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?)').run(randomUUID(),'游戏小镇构建讨论',date,0,0);d.close();
      writeFileSync(join(claude,'conversations.json'),JSON.stringify([{uuid:cid,name:'游戏小镇测试交接',updated_at:'2026-11-26T12:00:00Z',chat_messages:[]}]));
    }
    const sources=[{provider:'antigravity',root:agy,profile:'a'},{provider:'claude',root:claude,profile:'c'}];
    const port={register:()=>false,unregister(){}}, calls=[],urls=[],gate=[];
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
    const {win,openSteward,stewardWindow}=await startDesktop({sources,show:false,shortcutPort:port,stewardShortcutPort:port,
      launchPorts:{openClaudeWeb:async u=>{urls.push(u);}},stewardModels:{options:[],defaultModel:null,catalogNote:'QA only'},
      stewardEngine:brief=>{calls.push(brief);return new Promise((resolve,reject)=>gate.push({resolve,reject}));}});
    const ui=w=>{
      const js=s=>w.webContents.executeJavaScript(s);
      return {js,set:text=>js(`(()=>{const e=document.querySelector('.steward-footer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`),
        value:()=>js("document.querySelector('.steward-footer textarea')?.value"),click:s=>js('document.querySelector('+JSON.stringify(s)+').click()'),
        state:()=>js("window.allDesktop.steward({op:'state'})"),texts:()=>js("[...document.querySelectorAll('.steward-message p')].map(p=>p.textContent)"),
        text:s=>js('document.querySelector('+JSON.stringify(s)+')?.textContent??""')};
    };
    const p=ui(win), first='写一句等待回显的晚安', bad='写一句连接中断的早安', next='这是下一条未发送的草稿';
    const until=async(fn,why)=>{for(let i=0;i<170;i++){if(await fn())return;await new Promise(r=>setTimeout(r,40));}throw Error(why);};
    const send=async (u,msg)=>{await u.set(msg);await until(()=>u.js("document.querySelector('.steward-footer button[type=submit]')?.disabled===false"),'send enabled');await u.click('.steward-footer button[type=submit]');};
    await until(()=>p.js("Boolean(document.querySelector('.steward-model-trigger:not([disabled])'))"),'initial renderer state');
    if(phase==='reopen'){
      assert.equal((await p.state()).messages.find(m=>m.text===bad).delivery,'failed');
      assert.equal((await p.state()).messages.at(-1).delivery,'interrupted');
      assert.equal(calls.length,0,'must not auto-resend interrupted conversation');
    }else{
      await until(async()=>(await p.js("window.allDesktop.getWorkspaceStatus()")).sessions===2,'two live sources');
      await send(p,ask);
      await until(async()=>(await p.state()).messages.at(-1)?.suggestions?.length===2,'multiple real session locators without a model');
      assert.equal(calls.length,0);
      assert.match((await p.state()).messages.at(-1).text,/Claude 桌面版.*游戏小镇测试交接/);
      await p.click('.steward-message.assistant:last-child .steward-resume');
      await until(()=>urls[0]==='https://claude.ai/chat/'+cid,'exact Claude target');
      await openSteward();const panel=ui(stewardWindow());
      await send(p,first);
      await until(async()=>(await p.text('.steward-working')).includes('正在想')&&(await p.texts()).at(-1)===first&&(await p.value())==='','sender bubble and empty composer before reply');
      await until(async()=>(await panel.texts()).at(-1)===first,'floating window gets the same pending message');
      assert.equal(calls[0].recent.length,0,'local project lookup and pending message are not fed back into the model');
      await p.set(next);gate[0].resolve({reply:'晚安回执',sessionKey:null});
      await until(async()=>(await p.texts()).at(-1)==='晚安回执','assistant reply');
      assert.equal((await p.texts()).filter(x=>x===first).length,1);assert.equal(await p.value(),next);
      await send(p,bad);
      await until(async()=>(await p.texts()).at(-1)===bad&&(await p.value())===''&&gate.length===2,'queued failure bubble');
      gate[1].reject(Error('synthetic failure not shown verbatim'));
      await until(async()=>(await p.text('.steward-delivery')).includes('没收到回复'),'failed status');
      await p.click('.steward-delivery button');assert.equal(await p.value(),bad);
      const turn3='写一句将在重启时中断的问候'; await send(p,turn3);
      await until(async()=>(await p.state()).messages.at(-1)?.delivery==='waiting'&&(await p.texts()).at(-1)===turn3,'durable pending on shutdown');
    }
    app.quit();
  }
  void probe().catch(e=>{console.error(e);app.exit(1);});
}
