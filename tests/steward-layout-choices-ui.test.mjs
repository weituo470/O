// Real Electron main + floating renderers, real IPC and disk-backed SQLite;
// both ELECTRON profiles and all source folders below are disposable QA fixtures.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const self=fileURLToPath(import.meta.url);
const sel={card:'.steward-portrait-inquiry',choice:'.steward-portrait-choice[data-answer]',other:'.steward-portrait-other',
  pause:'.steward-portrait-pause',input:'.steward-footer textarea',submit:'.steward-footer form:has(textarea) button[type=submit]',
  focus:'.workspace-focus-toggle',split:'.workspace-divider[role="separator"]',workspace:'.workspace-pane',dock:'.steward-dock'};
const project='沿岸资料册',manual='我平时负责整理社区口述史和访谈录音。',draft='这是没发出去的普通聊天草稿。';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,why,ms=7500){
  const end=Date.now()+ms;do{const v=await fn();if(v)return v;await sleep(45);}while(Date.now()<end);
  throw Error('Timed out: '+why);
}
const q=s=>'document.querySelector('+JSON.stringify(s)+')';
function page(w){
  const js=script=>w.webContents.executeJavaScript(script);
  return {
    js,cmd:c=>js('window.allDesktop.steward('+JSON.stringify(c)+')'),
    click:s=>js(q(s)+'.click()'),text:s=>js(q(s)+'?.textContent??""'),value:s=>js(q(s)+'?.value??null'),
    set:v=>js(`(()=>{const el=${q(sel.input)};Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,${JSON.stringify(v)});el.dispatchEvent(new Event("input",{bubbles:true}));})()`),
    choices:()=>js(`Array.from(document.querySelectorAll(${JSON.stringify(sel.choice)}),b=>({label:b.textContent.trim(),answer:b.dataset.answer}))`),
    has:s=>js('Boolean('+q(s)+'?.getClientRects().length)'),
    box:s=>js(q(s)+'?.getBoundingClientRect().toJSON()'),
    key:(s,key)=>js(q(s)+'.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,key:'+JSON.stringify(key)+'}))'),
    state:()=>js('window.allDesktop.steward({op:"state"})'),
    facts:async()=>(await js('window.allDesktop.steward({op:"memories",group:"confirmed",page:0})')).memoryPage.rows,
  };
}
async function question(p,n){
  await until(async()=>new RegExp('第\\s*'+n+'\\s*问').test(await p.text(sel.card))&&(await p.choices()).length>=2,'visible choices for question '+n);
  const s=await p.state(), choices=await p.choices();
  assert.equal(s.portraitTask.answered,n-1);
  assert.ok(choices.length<=4);
  assert.equal(new Set(choices.map(c=>c.answer)).size,choices.length);
  for(const c of choices){assert.ok(c.label&&c.answer);assert.doesNotMatch(c.label,/稍后|其他|其它|手动/);}
  // What gets persisted must be the disclosed answer, never a machine key/index.
  assert.deepEqual(choices.map(c=>c.answer),s.inquiry.choices.map(c=>c.answer));
  return choices;
}
async function probe(){
  const {app}=await import('electron');
  try{
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    const {ALL_LAYOUT_QA_DATA:data,ALL_LAYOUT_QA_PHASE:phase}=process.env;
    configureDesktop(data);
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
    const calls=[],port={register:()=>false,unregister:()=>{}};
    const {win,openSteward,stewardWindow}=await startDesktop({show:false,sources:[],shortcutPort:port,stewardShortcutPort:port,
      stewardModels:{options:[],defaultModel:null,catalogNote:'Isolated QA'},stewardEngine:async b=>{calls.push(b);return {reply:'unexpected model call',sessionKey:null};}});
    win.setContentSize(1450,860);
    const p=page(win),receipt=join(data,'layout-qa.json');
    const waitFocused=()=>until(async()=>await p.has(sel.focus)&&!(await p.has(sel.workspace))&&(await p.box(sel.dock)).width>(await p.js('innerWidth'))*.88,'workspace folded with real room gained');
    const waitSplit=()=>until(async()=>await p.has(sel.workspace)&&await p.has(sel.split),'both panes and separator visible');
    const share=()=>p.js('Number('+q(sel.split)+'?.getAttribute("aria-valuenow"))');
    await until(()=>p.has(sel.input),'rendered steward');
    if(phase==='reopen'){
      const saved=JSON.parse(readFileSync(receipt,'utf8'));
      await waitFocused();await p.click(sel.focus);await waitSplit();
      assert.equal(await share(),saved.share,'chosen split width survives process restart and focus/restore');
      const facts=await p.facts();
      assert.equal(facts.filter(r=>r.kind==='person'&&r.text===saved.selected).length,1);
      assert.equal(facts.filter(r=>r.kind==='person'&&r.text===manual).length,1);
      assert.equal((await p.state()).portraitTask.active,false);
    }else if(phase==='pause'){
      await question(p,2);
      const before=await p.facts();await p.click(sel.pause);
      await until(async()=>!(await p.state()).portraitTask.active,'snoozed explicitly');
      assert.deepEqual((await p.facts()).map(f=>f.id),before.map(f=>f.id),'pause must not save any suggestion');
      assert.notEqual((await p.cmd({op:'next-inquiry'})).inquiry?.mode,'portrait');
    }else if(phase==='use'){
      await waitSplit();const options=await question(p,2);
      assert.equal((await p.state()).inquiry.facet,'goal');
      const chosen=options.find(o=>(o.answer+o.label).includes(project));
      assert.ok(chosen,'a confirmed relevant project appears alongside general suggestions');
      await openSteward();const f=page(stewardWindow());assert.deepEqual(await question(f,2),options);
      assert.equal(await f.has(sel.split),false,'floating chat has no phantom workspace splitter');
      const initial=(await p.facts()).length;
      assert.equal((await p.facts()).some(m=>options.some(c=>c.answer===m.text)),false);
      assert.equal(await p.value(sel.input),'');
      const normalWidth=(await p.box(sel.dock)).width;
      assert.ok(normalWidth>(await p.js('innerWidth'))*.32,'default chat has meaningful reading width');
      await p.set(draft);await p.click(sel.focus);await waitFocused();
      assert.equal(await p.value(sel.input),draft);
      await p.click(sel.focus);await waitSplit();assert.equal(await p.value(sel.input),draft);
      assert.ok(Math.abs((await p.box(sel.dock)).width-normalWidth)<3);
      const oldShare=await share();await p.key(sel.split,'ArrowLeft');
      await until(async()=>(await share())>oldShare&&(await p.box(sel.dock)).width>normalWidth+5,'keyboard resizes the actual dock');
      // Exercise a real Electron pointer sequence as well (no OS input/focus stolen).
      const b=await p.box(sel.split),x=Math.round(b.x+b.width/2),y=Math.round(b.y+b.height/2),beforeDrag=await share();
      const mouse=(type,xx,props={})=>win.webContents.sendInputEvent({type,x:xx,y,...props});
      mouse('mouseMove',x);mouse('mouseDown',x,{button:'left',clickCount:1});
      mouse('mouseMove',x-70,{modifiers:['leftButtonDown']});mouse('mouseUp',x-70,{button:'left',clickCount:1});
      await until(async()=>(await share())>beforeDrag,'drag moves splitter');
      const chosenShare=await share();
      // capturePage() can return a stale startup compositor frame while a
      // synthetic BrowserWindow is hidden. Confirm the visible hit target
      // and force two fresh compositor frames for the screenshot.
      const snap=async name=>{
        const choiceBox=await p.box(sel.choice);
        assert.ok(choiceBox.width>0&&choiceBox.height>0);
        await p.js(q(sel.card)+'.scrollIntoView({block:"nearest"})');
        assert.ok(await p.js(`(()=>{const r=${q(sel.choice)}.getBoundingClientRect();
          return r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight&&${q(sel.choice)}.contains(
            document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()`),'the option is hit-testable in the actual viewport');
        // This is our isolated, click-through synthetic window. Temporarily
        // make its compositor live without showing anything on the desktop,
        // changing foreground focus or allowing it to intercept user input.
        win.setSkipTaskbar(true);win.setIgnoreMouseEvents(true);win.setOpacity(0);win.showInactive();
        try{
          win.webContents.invalidate();
          await p.js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
          await sleep(100);
          const shot=await win.webContents.capturePage();
          assert.ok(!shot.isEmpty());writeFileSync(join(data,name+'.png'),shot.toPNG());
        }finally{win.hide();win.setIgnoreMouseEvents(false);win.setOpacity(1);}
      };
      await snap('wide-q2');
      win.setContentSize(460,640);
      await until(async()=>Math.abs((await p.js('innerWidth'))-460)<=2&&!await p.has(sel.split),'narrow stacked layout, desktop splitter removed');
      assert.ok((await p.box(sel.dock)).bottom<=(await p.box(sel.workspace)).top+2);
      assert.ok(await p.js('document.documentElement.scrollWidth<=innerWidth+1'));
      await p.click(sel.focus);await waitFocused();assert.equal(await p.value(sel.input),draft);await snap('narrow-focus');
      await p.click(sel.focus);await until(()=>p.has(sel.workspace),'restore stacked workspace');
      win.setContentSize(1450,860);await waitSplit();assert.equal(await share(),chosenShare);
      assert.equal((await p.facts()).length,initial,'opening windows and resizing submit nothing');
      // Answer in the floating window; a fast double click must not double count
      // or act as a click on Q3. Its input is empty; the main chat still has a draft.
      assert.equal(await f.value(sel.input),'');
      await f.js(`(()=>{const b=Array.from(document.querySelectorAll(${JSON.stringify(sel.choice)})).find(b=>b.dataset.answer===${JSON.stringify(chosen.answer)});b.click();b.click()})()`);
      const backgroundChoices=await question(p,3);await question(f,3);
      assert.equal((await p.state()).inquiry.facet,'background');
      const selected=chosen.answer, next=await p.facts();
      assert.equal(next.length,initial+1);assert.equal(next.filter(m=>m.kind==='person'&&m.facet==='goal'&&m.text===selected).length,1);
      assert.equal(await p.value(sel.input),draft,'the other window never hijacks the regular draft');
      await p.click(sel.other);
      assert.equal(await p.value(sel.input),'','manual input starts empty rather than pre-filling an option');
      assert.equal(await p.js(q(sel.submit)+'.disabled'),true,'blank manual answer cannot be saved');
      await p.set(manual);await until(()=>p.js('!'+q(sel.submit)+'.disabled'),'manual submit enabled');
      assert.equal((await p.facts()).length,next.length,'typing alone does not save anything');
      await p.click(sel.submit);await until(async()=>!(await p.state()).portraitTask.active,'manual answer finishes exactly third question');
      const last=await p.facts();assert.equal(last.length,initial+2);
      assert.equal(last.filter(m=>m.kind==='person'&&m.facet==='background'&&m.text===manual).length,1);
      assert.ok(!last.some(m=>backgroundChoices.some(c=>c.answer===m.text)||m.text===draft));
      await until(async()=>!await f.has(sel.card),'both renderers drop the resolved question');
      assert.equal(await p.value(sel.input),draft);
      await p.click(sel.focus);await waitFocused();
      writeFileSync(receipt,JSON.stringify({share:chosenShare,selected}));
    }else throw Error('Unexpected phase '+phase);
    assert.deepEqual(calls,[],'answering or navigating must not route to a model');
    app.quit();
  }catch(err){console.error(err);app.exit(1);}
}
if(process.versions.electron)void probe();else{
  const {test}=await import('node:test');
  const {default:electron}=await import('electron');
  const {StewardStore}=await import('../dist/desktop/main/steward.mjs'),{StewardMemory}=await import('../dist/desktop/main/steward-memory.mjs'),
        {StewardInquiry}=await import('../dist/desktop/main/steward-inquiry.mjs');
  function seed(data){
    const st=new StewardStore(join(data,'steward.sqlite')),m=new StewardMemory(st.db),i=new StewardInquiry(st.db);
    try{
      st.db.prepare("INSERT OR REPLACE INTO steward_settings VALUES('learning-v1',1)").run();
      st.db.prepare("INSERT OR REPLACE INTO steward_settings VALUES('ask-enabled',1)").run();
      const map={projects:[],totalSessions:0,unassignedSessions:0};
      m.remember({kind:'project',project,facet:'shortGoal',value:'先做出可以公开试用的原型。',evidence:'只用于测试的项目说明'});
      m.add({kind:'person',project:'',facet:'preference',value:'我希望先看一份小样再决定。',evidence:'只用于测试的协作偏好'},'QA');
      const first=i.startPortrait(map);assert.equal(first?.facet,'verify:preference');i.respond(first.id,'answer','是的',map);
      assert.equal(i.startPortrait(map)?.facet,'goal');assert.equal(i.portraitState().answered,1);
    }finally{st.db.close();}
  }
  test('resizable and collapsible persistent split; portrait Q2 click, Q3 manual, sync and snooze across real windows',()=>{
    const base=join(fileURLToPath(new URL('../',import.meta.url)),'.local','qa');mkdirSync(base,{recursive:true});
    const dir=mkdtempSync(join(realpathSync(base),'layout-choices-')),home=join(dir,'home'),roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
    for(const x of [home,roaming,local])mkdirSync(x,{recursive:true});
    for(const phase of ['use','reopen','pause']){
      const data=join(dir,phase==='pause'?'pause':'main');mkdirSync(data,{recursive:true});if(phase!=='reopen')seed(data);
      const run=spawnSync(electron,[self],{windowsHide:true,encoding:'utf8',timeout:45000,env:{
        SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
        HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:dir,TEMP:dir,ALL_LAYOUT_QA_DATA:data,ALL_LAYOUT_QA_PHASE:phase}});
      assert.equal(run.status,0,[phase,run.error?.message,run.stdout,run.stderr].filter(Boolean).join('\n'));
    }
    console.log('Synthetic layout screenshots: '+join(dir,'main'));
  });
}
