import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {locateProjectReply,locateProjectTerm} from '../dist/desktop/main/steward-locate.mjs';

const term='雾灯集市',ask='替我找一下  雾灯集市的最新进度在哪个工具的哪个会话';
const ownerAsk='请问我的雾灯集市的开发最新进度是哪个在负责？',catAsk='我有一个纸工坊的项目你帮我查一下，最近的会话在哪';
const date='2026-11-25T08:00:00Z';
if(!process.versions.electron){
  const {test}=await import('node:test');
  test('latest matching project sessions are unique, permission-filtered and not misreported as progress',()=>{
    for(const q of [ask,'帮我找「雾灯集市」最近的会话','雾灯集市最近一次在哪个工具聊的','雾灯集市在哪聊的',
      '帮我找雾灯集市最新进展的会话','雾灯集市的最新进展在哪'])assert.equal(locateProjectTerm(q),term,q);
    for(const q of ['帮我写雾灯集市的下一步计划','我有哪些项目','如果雾灯集市的进度在哪个会话','哪个工具更好'])assert.equal(locateProjectTerm(q),null,q);
    const make=(provider,title,updatedAt,opts={})=>({provider,title,updatedAt,nativeId:randomUUID(),profile:'t',...opts});
    const older=make('grokbot','雾灯集市设定',date), newer=make('codex','雾灯集市版本修复','2026-11-27T02:00:00Z');
    const unrelated=make('claude','其他项目','2026-11-28T02:00:00Z');
    const archived=make('claude','雾灯集市旧档','2026-11-30T02:00:00Z',{archived:true}), stale=make('dsh','雾灯集市失效','2026-11-30T02:00:00Z',{stale:true});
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
  test('Electron: model plans project lookups; only local evidence creates facts and exact reopen targets; durable send across restart', {skip:process.platform!=='win32'},()=>{
    const basedir=process.env.O_SYNTH_QA_ROOT || fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(basedir,{recursive:true});
    const root=mkdtempSync(join(basedir,'send-locate-')),home=join(root,'home'),roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
    for(const d of [roaming,local])mkdirSync(d,{recursive:true});
    for(const phase of ['run','reopen']){
      const {status,error,stdout,stderr}=spawnSync(fileURLToPath(new URL('../node_modules/electron/dist/electron.exe',import.meta.url)),[fileURLToPath(import.meta.url)],{
        encoding:'utf8',windowsHide:true,timeout:40000,env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
          HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:root,TEMP:root,ALL_SEND_QA:root,ALL_SEND_PHASE:phase}});
      assert.equal(status,0,[phase,error?.message,stdout,stderr].filter(Boolean).join('\n'));
    }
    for(const name of ['owner-unconfirmed','latest-chat','owner-confirmed']){
      assert.equal(readFileSync(join(root,name+'.png')).readUInt32BE(0),0x89504e47);
    }
    console.log('O native steward fixture screenshots:',root);
  });
}else{
  const {app}=await import('electron');
  async function probe(){
    const base=process.env.ALL_SEND_QA,phase=process.env.ALL_SEND_PHASE;
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    configureDesktop(join(base,'workspace'));
    const agy=join(base,'agy'),claude=join(base,'claude'),cid=randomUUID(),catId=randomUUID(),townAgyId=randomUUID();
    if(phase==='run'){
      for(const d of [agy,claude])mkdirSync(d,{recursive:true});
      const d=new DatabaseSync(join(agy,'conversation_summaries.db'));
      d.exec('CREATE TABLE conversation_summaries(conversation_id,title,last_modified_time,nesting_depth,killed)');
      const add=d.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?)');
      add.run(townAgyId,'雾灯集市构建讨论',date,0,0);
      add.run(randomUUID(),'纸工坊原型草稿',date,0,0);add.run(randomUUID(),'Paper Atelier · Garden',date,0,0);d.close();
      writeFileSync(join(claude,'conversations.json'),JSON.stringify([
        {uuid:cid,name:'雾灯集市测试交接',updated_at:'2026-11-26T12:00:00Z',chat_messages:[]},
        {uuid:catId,name:'纸工坊地图迭代',updated_at:'2026-11-29T09:00:00Z',chat_messages:[]},
      ]));
    }
    const sources=[{provider:'antigravity',root:agy,profile:'a'},{provider:'claude',root:claude,profile:'c'}];
    const port={register:()=>false,unregister(){}}, calls=[],lookups=[],urls=[],gate=[];let pausePlanning=null;
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
    const {win,db,openSteward,stewardWindow}=await startDesktop({sources,show:false,shortcutPort:port,stewardShortcutPort:port,
      launchPorts:{openClaudeWeb:async u=>{urls.push(u);}},stewardModels:{options:[],defaultModel:null,catalogNote:'QA only'},
      stewardEngine:brief=>{
        if(brief.lookup){
          lookups.push(brief);assert.deepEqual(brief.recent,[]);assert.deepEqual(brief.projects,[]);
          assert.equal(brief.lookup.candidates,undefined,'local context sharing defaults to off');
          if(pausePlanning)return new Promise(resolve=>{pausePlanning.resolve=resolve;});
          if(brief.question.includes('模型离线演练'))return Promise.reject(new Error('synthetic transport error, must remain private'));
          return Promise.resolve({reply:'检索词：'+(brief.question.includes('纸工坊')?'纸工坊':brief.question.includes('纸艺屋')?'纸艺屋；备选名：Paper Atelier':'雾灯集市'),sessionKey:'invented'});
        }
        calls.push(brief);return new Promise((resolve,reject)=>gate.push({resolve,reject}));}});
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
    const sendLookup=async msg=>{
      const prior=(await p.state()).messages.at(-1)?.id??0,previous=lookups.length;
      await send(p,msg);
      await until(async()=>{
        const tail=(await p.state()).messages.slice(-2);return tail[0]?.id>prior&&tail[0]?.text===msg&&tail[1]?.role==='assistant';},'grounded reply: '+msg);
      assert.equal(lookups.length,previous+1);assert.equal(lookups.at(-1).question,msg);
      const answer=(await p.state()).messages.at(-1);assert.equal(answer.origin.kind,'codex');
      await until(()=>p.js(`(()=>{const a=[...document.querySelectorAll('.steward-message')].at(-1);return a?.classList.contains('assistant')&&a.previousElementSibling?.querySelector('p')?.textContent===${JSON.stringify(msg)}&&a.querySelector('.steward-message-source')?.textContent.includes('Codex');})()`),'visible model receipt for this exact request');
      return answer;
    };
    const shot=async name=>{
      // Only the isolated test renderer, never the desktop or other apps.
      const r=await p.js(`(async()=>{const rows=[...document.querySelectorAll('.steward-message')],q=rows.at(-2),a=rows.at(-1),frame=document.querySelector('.steward-conversation');
        q.scrollIntoView({block:'start',behavior:'instant'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const view=frame.getBoundingClientRect(),qb=q.getBoundingClientRect(),ab=a.getBoundingClientRect(),l=Math.ceil(view.left+4),t=Math.ceil(Math.max(view.top,qb.top-10)),r=Math.floor(view.right-6),b=Math.floor(Math.min(view.bottom,ab.bottom+10));
        if(qb.top<view.top-2||ab.bottom>view.bottom+3)throw Error('screenshot would clip a question or reply: '+[qb.top,view.top,ab.bottom,view.bottom].join('/'));
        return {x:l,y:t,width:r-l,height:b-t};})()`);
      let img,png;
      // executeJavaScript observes layout before the compositor necessarily has
      // a frame. Wait for actual non-blank rendered evidence, not just the DOM.
      for(let n=0;n<16;n++){
        img=await win.webContents.capturePage(r);png=img.toPNG();
        if(!img.isEmpty()&&png.length>8500)break;
        await new Promise(resolve=>setTimeout(resolve,90));
      }
      assert.ok(!img.isEmpty()&&png.length>8500,name+' capture not ready: '+JSON.stringify(r)+' '+png.length+' bytes');writeFileSync(join(base,name+'.png'),png);
    };
    await until(()=>p.js("Boolean(document.querySelector('.steward-model-trigger:not([disabled])'))"),'initial renderer state');
    if(phase==='reopen'){
      assert.equal((await p.state()).messages.find(m=>m.text===bad).delivery,'failed');
      assert.equal((await p.state()).messages.at(-1).delivery,'interrupted');
      assert.equal(calls.length,0,'must not auto-resend interrupted conversation');
    }else{
      win.setContentSize(1170,1000);win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setSkipTaskbar(true);win.showInactive();
      if(await p.js("!!document.querySelector('[aria-label=\"收起工作区，专注总管\"]')"))await p.click('[aria-label="收起工作区，专注总管"]');
      await until(async()=>(await p.js("window.allDesktop.getWorkspaceStatus()")).sessions===5,'five fixture sessions in two authorized sources');
      await send(p,ask);
      await until(async()=>(await p.state()).messages.at(-1)?.suggestions?.length===2,'multiple exact session locators after model planning');
      assert.equal(lookups.length,1);assert.equal(lookups[0].question,ask);
      assert.match((await p.state()).messages.at(-1).text,/Claude 桌面版.*雾灯集市测试交接/);
      await p.click('.steward-message.assistant:last-child .steward-resume');
      await until(()=>urls[0]==='https://claude.ai/chat/'+cid,'exact Claude target');
      const noOwner=await sendLookup(ownerAsk);
      assert.match(noOwner.text,/雾灯集市/);
      assert.match(noOwner.text,/(?:未|没有|不能|无法|尚无|无)[^。\n]{0,28}(?:接手|负责)|(?:接手|负责)[^。\n]{0,20}(?:未|没有|未知|无法|不明|不能)/u);
      assert.match(noOwner.text,/雾灯集市测试交接/);assert.match(noOwner.text,/Claude 桌面版/);
      assert.doesNotMatch(noOwner.text,/「请问|由 Claude 桌面版负责/);
      await shot('owner-unconfirmed');
      const cat=await sendLookup(catAsk);
      assert.match(cat.text,/纸工坊/);assert.doesNotMatch(cat.text,/纸工坊的项目你帮我查一下|「我有一个|雾灯集市/);
      assert.equal(cat.suggestion.title,'纸工坊地图迭代');assert.equal(cat.suggestion.provider,'claude');
      await shot('latest-chat');
      await p.click('.steward-message.assistant:last-child .steward-resume');
      await until(()=>urls[1]==='https://claude.ai/chat/'+catId,'latest from a different app is not a lookalike ID');
      const aliasAsk='我有一个纸艺屋的项目，最新的会话在哪';
      const tentative=await sendLookup(aliasAsk);
      assert.match(tentative.text,/模型提出的名称线索，未确认是同一项目/);
      assert.equal(tentative.suggestion.title,'Paper Atelier · Garden');
      // Revoke the source while the provider is still building its plan. No
      // pre-wait title/ref can be disclosed from the now-invalid snapshot.
      pausePlanning={};await send(p,aliasAsk);await until(()=>!!pausePlanning.resolve,'waiting planner');
      const temporarilyRemoved=sources.shift();
      pausePlanning.resolve({reply:'检索词：纸艺屋；备选名：Paper Atelier',sessionKey:null});
      await until(async()=>((await p.state()).messages.at(-1)?.role==='assistant'),'revoked lookup finished');
      const revoked=(await p.state()).messages.at(-1);
      assert.equal(revoked.suggestion,undefined);assert.doesNotMatch(revoked.text,/Paper Atelier/i);
      sources.unshift(temporarilyRemoved);pausePlanning=null;
      const networkFailure='模型离线演练：「纸工坊」最新会话在哪？';
      await send(p,networkFailure);
      await until(async()=>{const rows=(await p.state()).messages;return rows.at(-2)?.text===networkFailure&&rows.at(-1)?.role==='assistant';},'fallback with local evidence');
      const fallback=(await p.state()).messages.at(-1);
      assert.deepEqual(fallback.origin,{kind:'local',modelPlanningFailed:true});
      assert.equal(fallback.suggestion.title,'纸工坊地图迭代');
      assert.match(fallback.text,/模型规划未完成/);assert.doesNotMatch(fallback.text,/synthetic transport/);
      pausePlanning={};await send(p,aliasAsk);await until(()=>!!pausePlanning.resolve,'lookup to cancel');
      await p.js("window.allDesktop.steward({op:'stop'})");pausePlanning.resolve({reply:'检索词：纸艺屋；备选名：Paper Atelier',sessionKey:null});
      await until(async()=>(await p.state()).messages.at(-1)?.delivery==='interrupted','explicit stop never produces local fallback');
      pausePlanning=null;
      // A real takeover is distinct from the newest related chat. Supply it
      // via the same workspace item store used by the product; no real data.
      const {ItemStore}=await import('../dist/desktop/main/items/store.mjs'),items=new ItemStore(db);
      const item=items.execute({op:'create',fields:{name:term,tracks:['software'],intent:'验收用合成项目',progress:'关卡编辑器原型已核验'}})[0];
      const ref=db.prepare('SELECT origin AS provider,profile,native_id AS nativeId FROM session_directory WHERE origin=? AND native_id=?').get('antigravity',townAgyId);
      assert.ok(ref);items.execute({op:'bind',id:item.id,session:ref});items.execute({op:'takeover',id:item.id,session:ref});
      const known=await sendLookup(ownerAsk);
      assert.match(known.text,/雾灯集市构建讨论/);assert.match(known.text,/关卡编辑器原型已核验/);
      assert.match(known.text,/雾灯集市构建讨论[^\n]*已绑定项目/u);
      assert.match(known.text,/雾灯集市测试交接[^\n]*名称线索关联/u,'auto-matched title is not an explicit binding');
      assert.equal(known.suggestion.provider,'antigravity','older explicit handoff, not latest tool');
      assert.equal(known.suggestion.title,'雾灯集市构建讨论');
      await shot('owner-confirmed');assert.equal(calls.length,0);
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
      await until(async()=>p.js("[...document.querySelectorAll('.steward-delivery')].at(-1)?.textContent.includes('没收到回复')"),'failed status');
      await p.js("[...document.querySelectorAll('.steward-delivery button')].at(-1).click()");assert.equal(await p.value(),bad);
      const turn3='写一句将在重启时中断的问候'; await send(p,turn3);
      await until(async()=>(await p.state()).messages.at(-1)?.delivery==='waiting'&&(await p.texts()).at(-1)===turn3,'durable pending on shutdown');
    }
    app.quit();
  }
  void probe().catch(e=>{console.error(e);app.exit(1);});
}
