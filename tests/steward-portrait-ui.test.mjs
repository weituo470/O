// Real Electron, React, IPC and SQLite, but no genuine folders, tools, subscription or shortcuts.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const self=fileURLToPath(import.meta.url),query='描述一下我是谁',preference='我喜欢先做手绘草图再讨论细节',project='沿岸资料册';
const compose='.steward-footer textarea',save='.steward-footer form:has(textarea) button[type=submit]',card='.steward-portrait-inquiry';
const localInput='.steward-footer textarea[aria-label="本机补问的回答"]';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,ms=9000){const end=Date.now()+ms;do{const v=await fn();if(v)return v;await sleep(40);}while(Date.now()<end);throw Error('Timed out: '+label);}
async function probe(){
 const {app}=await import('electron');
 try{
  const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
  const data=process.env.ALL_PORTRAIT_DATA,phase=process.env.ALL_PORTRAIT_PHASE;
  configureDesktop(data);
  app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
  const calls=[],port={register:()=>false,unregister:()=>{}};
  const {win}=await startDesktop({show:false,sources:[],shortcutPort:port,stewardShortcutPort:port,stewardModels:{options:[],defaultModel:null,catalogNote:'QA'},
    stewardEngine:async b=>{calls.push(b);return {reply:'unexpected external route',sessionKey:null};}});
  const ev=js=>win.webContents.executeJavaScript(js),q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const cmd=c=>ev('window.allDesktop.steward('+JSON.stringify(c)+')'),state=()=>cmd({op:'state'});
  const exists=s=>ev('!!'+q(s)),text=s=>ev(q(s)+'?.textContent??""'), click=s=>ev(q(s)+'.click()');
  const set=async v=>ev(`(()=>{const el=${q(compose)};Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,${JSON.stringify(v)});el.dispatchEvent(new Event("input",{bubbles:true}));})()`);
  const send=async v=>{await set(v);await until(()=>ev(q(save)+'?.disabled===false'),'enabled submit');await click(save);};
  const active=async()=>{const s=await state();return s.portraitTask?.active&&s.inquiry?.mode==='portrait'&&s.inquiry.project===''?s:null;};
  const first=async()=>{const s=await until(active,'active personal question');await until(()=>exists(card),'actual in-chat task card');return s;};
  const localTurn=async(after=0)=>until(async()=>{const s=await state(),m=s.messages.at(-1);return m?.id>after&&m?.origin?.kind==='local'&&s.messages.at(-2)?.text===query?m:null;},'a local portrait reply to this user message');
  const enterAnswer=async()=>{if(!await exists(localInput)){await click('.steward-portrait-other');}
    await until(()=>exists(localInput),'answer mode on original chat composer');};
  await until(()=>ev(q(compose)+'?.getClientRects().length>0'),'main chat composer');
  if(phase==='write'){
    await until(async()=>(await state()).learning.unread>0,'genuine pending local indexing jobs');
    assert.equal((await state()).memory.pending,6);
    await send(query);
    const msg=await localTurn();assert.match(msg.text,new RegExp(preference));
    assert.match(msg.text,/6\s*条待(?:核实|核对|确认)/u,'pending evidence is not represented as known identity');
    assert.match(msg.text,new RegExp('项目[^\\n]*[\\s\\S]*?'+project+'[^\\n]*保存地方档案'),'project facts are attributed to the project, not the person');
    assert.ok(!msg.text.includes('项目候选目标 0'),'unconfirmed guesses are not recited as facts');
    const s=await first();assert.ok(s.learning.unread>0,'the personal question must not wait for all indexing to finish');
    assert.ok(s.inquiry.question.length>5);assert.ok(s.inquiry.reason.trim());assert.equal(s.inquiry.project,'');
    assert.equal((await cmd({op:'next-inquiry'})).inquiry.id,s.inquiry.id);
    await until(()=>exists(localInput),'the explicit self-portrait request leads directly to an answer composer');
    const ans=s.inquiry.facet.includes('background')?'我负责整理海湾社区的口述史资料。':'我希望先完成三份海湾访谈摘要。';
    await send(ans);
    const follow=await until(async()=>{const s2=await active();return s2&&s2.inquiry.id!==s.inquiry.id?s2:null;},'next distinct missing facet');
    const page=(await cmd({op:'memories',group:'confirmed',page:0})).memoryPage;
    assert.ok(page.rows.some(r=>r.kind==='person'&&r.project===''&&r.text.includes(ans)));
    writeFileSync(join(data,'portrait-fixture.json'),JSON.stringify({id:follow.inquiry.id,ans}));
  }else if(phase==='reopen'){
    const {id,ans}=JSON.parse(readFileSync(join(data,'portrait-fixture.json'),'utf8'));
    const s=await first();assert.equal(s.inquiry.id,id,'restart resumes one existing question');
    await click('.steward-portrait-pause');await until(async()=>!(await state()).portraitTask.active,'pause this round');
    const before=(await state()).messages.at(-1)?.id??0;await send(query);const latest=await localTurn(before);assert.ok(latest.text.includes(ans),'the next portrait knows the confirmed answer');
    assert.equal((await cmd({op:'next-inquiry'})).inquiry?.mode==='portrait',false,'same-day pause survives a new portrait request');
  }else if(phase==='old-query'||phase==='old-evidence'){
    const start=(await state()).messages.length;
    const s=await first();assert.equal(s.messages.length,start,'upgrade starts the task without forging a user message');
    if(phase==='old-evidence')assert.equal(s.inquiry.facet,'verify:preference','personal candidate takes precedence over unrelated projects');
    // Passive task must never submit an unsent casual chat as a confirmed personal fact.
    assert.equal(await exists(localInput),false);
    await set('这是尚未发送的聊天草稿');await enterAnswer();assert.equal(await ev(q(compose)+'.value'),'');
    await ev(`[...document.querySelectorAll('.steward-shell button')].find(b=>b.textContent.trim()==='普通聊天').click()`);
    assert.equal(await ev(q(compose)+'.value'),'这是尚未发送的聊天草稿');
    assert.equal((await state()).messages.length,start);
  }else if(phase==='disabled'){
    for(const off of ['ask-enabled','learning']){
      if(off==='learning'){await cmd({op:'learning',enabled:false});await cmd({op:'ask-enabled',enabled:true});}
      const before=(await state()).messages.at(-1)?.id??0;await send(query);await localTurn(before);
      const s=await cmd({op:'next-inquiry'}); assert.equal(s.inquiry?.mode==='portrait',false);assert.ok(!s.portraitTask?.active);
      assert.equal(await exists(card),false);assert.equal(await exists(localInput),false);
    }
  }else throw Error('unexpected phase');
  assert.equal(calls.length,0,'no draft, self-portrait or local gap answer was routed to a model');
  app.quit();
 }catch(e){console.error(e);app.exit(1);}
}
if(process.versions.electron)void probe();else{
 const {test}=await import('node:test');
 test('portrait gap: exact user phrase, real passive upgrade, permission gates, local replies, resumable question and persisted pause',async()=>{
  const {StewardStore}=await import('../dist/desktop/main/steward.mjs'),{StewardMemory}=await import('../dist/desktop/main/steward-memory.mjs');
  const {StewardInquiry}=await import('../dist/desktop/main/steward-inquiry.mjs');
  const {default:electron}=await import('electron');
  const bas=join(fileURLToPath(new URL('../',import.meta.url)),'.local','qa');mkdirSync(bas,{recursive:true});
  const dir=mkdtempSync(join(realpathSync(bas),'portrait-')),home=join(dir,'home'),roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
  for(const p of [home,roaming,local])mkdirSync(p,{recursive:true});
  for(const phase of ['write','reopen','old-query','old-evidence','disabled']){
    const data=join(dir,phase==='reopen'?'write':phase);mkdirSync(data,{recursive:true});
    if(phase!=='reopen'){
      const st=new StewardStore(join(data,'steward.sqlite')),mem=new StewardMemory(st.db);
      try{
        st.db.prepare("INSERT OR REPLACE INTO steward_settings VALUES('learning-v1',1)").run();
        st.db.prepare("INSERT OR REPLACE INTO steward_settings VALUES('ask-enabled',?)").run(phase==='disabled'?0:1);
        const fact=(kind,facet,value)=>({kind,facet,project:kind==='project'?project:'',value,evidence:'合成测试·'+value});
        new StewardInquiry(st.db);
        const tm=Date.now()-20000;st.db.prepare("INSERT INTO steward_inquiry(gapKey,project,facet,question,reason,askedAt,status,closedAt) VALUES(?,?,?,?,?,?,'answered',?)").run('qa-closed-project',project,'progress','fixture previous project progress question','synthetic',tm,tm+1000);
        if(phase==='write'){
          mem.remember(fact('person','preference',preference));
          mem.remember(fact('project','motivation','保存地方档案'));
          for(let i=0;i<6;i++)mem.add(fact('project','shortGoal','项目候选目标 '+i),'合成资料');
          // More than one UI turn's backlog: the production local learner really sees it.
          const put=st.db.prepare("INSERT INTO steward_message(role,text,scope) VALUES('user',?,0)");st.db.exec('BEGIN');
          for(let i=0;i<2400;i++)put.run('qa fixture note');st.db.exec('COMMIT');
        }else if(phase==='old-query'){
          st.append(query,{reply:'以前的模型不了解我。',sessionKey:null},{projects:[],recent:[],question:query});
        }else{
          mem.add(fact('person','preference',preference),'QA 待核实实例');
        }
      }finally{st.db.close();}
    }
    const proc=spawnSync(electron,[self],{windowsHide:true,encoding:'utf8',timeout:30000,env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
      HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:dir,TEMP:dir,ALL_PORTRAIT_DATA:data,ALL_PORTRAIT_PHASE:phase}});
    assert.equal(proc.status,0,[phase,proc.error?.message,proc.stdout,proc.stderr].filter(Boolean).join('\n'));
  }
 });
}
