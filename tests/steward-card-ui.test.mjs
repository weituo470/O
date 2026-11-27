// A real renderer, the actual preload + IPC and two independent Electron
// processes. All OS home directories and SQLite files are disposable fixtures.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const file=fileURLToPath(import.meta.url);
const me={address:'阿岚',about:'我是一名声音编辑，关注社区的日常记录。',share:false};
const background='曾负责社区口述史节目的编辑。',preference='先给我一份可试听的小样，再讨论修改方向。';
const goal='这个月整理三段社区访谈。',projectOnly='为河岸档案馆整理年度索引。',pending='可能擅长现场摄影。',pendingProject='隔周试用声音地图。';
const strength='擅长把多轨采访整理成一集节目。',corrected='擅长把社区访谈剪成简短、易懂的音频故事。';
const newAbout='我做声音编辑，也在记录社区的变化。',draft='我还没有发出去的聊天草稿。';
const trigger='.steward-card-trigger',card='.person-card',chat='.steward-footer textarea',strengthSection=card+' [data-facet="strength"]';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const q=s=>'document.querySelector('+JSON.stringify(s)+')';
async function until(fn,why,limit=7500){
  const end=Date.now()+limit;
  do{const v=await fn();if(v)return v;await sleep(45);}while(Date.now()<end);
  throw Error('Timed out: '+why);
}

async function probe(){
  const {app}=await import('electron');
  try{
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    const data=process.env.ALL_CARD_QA_DATA,phase=process.env.ALL_CARD_QA_PHASE;
    configureDesktop(data);
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
    const calls=[],port={register:()=>false,unregister:()=>{}};
    const {win}=await startDesktop({show:false,sources:[],shortcutPort:port,stewardShortcutPort:port,
      stewardModels:{options:[],defaultModel:null,catalogNote:'Fixture'},stewardEngine:async brief=>{
        calls.push(brief);return {reply:'UNEXPECTED MODEL CALL',sessionKey:null};
      }});
    const js=script=>win.webContents.executeJavaScript(script);
    const cmd=c=>js('window.allDesktop.steward('+JSON.stringify(c)+')');
    const has=s=>js('Boolean('+q(s)+'?.getClientRects().length)');
    const text=s=>js(q(s)+'?.innerText??""'), value=s=>js(q(s)+'?.value??null');
    const click=s=>js(`(()=>{const el=${q(s)};if(!el||!el.getClientRects().length||el.disabled)throw Error('Button not available: '+${JSON.stringify(s)});el.click();})()`);
    const set=(s,v)=>js(`(()=>{const el=${q(s)};const p=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(p,'value').set.call(el,${JSON.stringify(v)});el.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    const open=async()=>{await until(async()=>await has(trigger)&&await js('!'+q(trigger)+'.disabled'),'card entry');
      await click(trigger);await until(()=>has(card),'card shown');};
    const snap=async name=>{
      // Capture a live compositor frame without taking focus, surfacing a
      // window to the user or intercepting input on their desktop.
      win.setSkipTaskbar(true);win.setIgnoreMouseEvents(true);win.setOpacity(0);win.showInactive();
      try{
        await js(q('.person-card-scroll')+'.scrollTo(0,0)');
        await until(()=>js(q('.person-card-scroll')+'.scrollTop<=1'),'portrait at the top of the synthetic preview');
        win.webContents.invalidate();
        await js('Promise.race([new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))),new Promise(ok=>setTimeout(ok,400))])');
        await sleep(120);
        const img=await win.webContents.capturePage();assert.ok(!img.isEmpty());
        writeFileSync(join(data,name+'.png'),img.toPNG());
      }finally{win.hide();win.setIgnoreMouseEvents(false);win.setOpacity(1);}
    };
    win.setContentSize(1260,900);
    await until(()=>has(chat),'ordinary conversation');
    if(phase==='edit'){
      await set(chat,draft);
      await click('.workspace-focus-toggle');
      await open();
      const before=await text(card);
      for(const s of [me.address,me.about,background,preference,goal])assert.ok(before.includes(s),'existing user information visible: '+s);
      for(const s of [projectOnly,pending])assert.ok(!before.includes(s),'non-personal/unconfirmed data is never a personal fact');
      assert.ok(await has('.person-card-review'),'candidate review remains an explicit separate action');
      assert.ok(await has('.person-card-source'),'sourced confirmed rows');
      assert.equal(await js('document.querySelectorAll(".person-card section[data-facet]").length'),5);
      await click('.person-card-review');
      const book='.steward-notebook';
      await until(async()=>(await text(book)).includes(pending),'only on demand: inspect unconfirmed personal clue');
      assert.ok(!(await text(book)).includes(pendingProject),'personal review excludes project candidates');
      await click(book+' > header button');
      await until(()=>has(card),'return from the separate review to the card');
      assert.ok(!(await text(card)).includes(pending),'looking at a clue does not confirm it');
      await click(strengthSection+' .person-card-add');
      const input=strengthSection+' textarea';
      await until(()=>has(input),'manual supplement field');await set(input,strength);
      await click('.person-card-close');
      await until(()=>has('.person-card-confirm'),'unsaved supplement is protected');
      await click('.person-card-confirm button');
      assert.equal(await value(input),strength,'continuing an unfinished supplement retains its content');
      await click(strengthSection+' .person-card-save');
      await until(async()=>(await text(strengthSection)).includes(strength)&&!(await has(input)),'new confirmed strength');
      const id=await js(q(strengthSection+' [data-row-id]')+'.dataset.rowId');
      await click(strengthSection+' [data-row-id] .person-card-edit');
      await until(()=>has(input),'correction field');assert.equal(await value(input),strength);
      await set(input,corrected);await click(strengthSection+' .person-card-save');
      await until(async()=>(await text(strengthSection)).includes(corrected)&&!(await has(input)),'corrected strength');
      assert.equal(await js(q(strengthSection+' [data-row-id]')+'.dataset.rowId'),id,'edit in place');
      assert.ok(!(await text(card)).includes(strength));
      await click('.person-card-edit-profile');
      await until(()=>has('#steward-about'),'profile edit');assert.equal(await value('#steward-address'),me.address);
      await set('#steward-about',newAbout);await click('.steward-profile button[type=submit]');
      await until(async()=>(await text(card)).includes(newAbout)&&!(await has('#steward-about')),'saved base profile without leaving card');
      assert.equal((await cmd({op:'state'})).profile.share,false,'card use does not grant sharing');
      await snap('person-card-wide');
      win.setContentSize(460,670);
      await until(()=>js('innerWidth<=462'),'mobile size');
      assert.ok(await js(`document.documentElement.scrollWidth<=innerWidth+1&&${q(card)}.scrollWidth<=${q(card)}.clientWidth+1`),'no horizontal overflow');
      await snap('person-card-narrow');
      await click('.person-card-close');await until(()=>has(chat),'back to conversation');
      assert.equal(await value(chat),draft,'closing the card preserves the unsent chat draft');
    }else if(phase==='reopen'){
      await set(chat,'打开我的人物卡');await click('.steward-footer form button[type=submit]');
      await until(()=>has(card),'local chat command opens the persisted card');
      const read=await text(card);assert.ok(read.includes(newAbout)&&read.includes(corrected)&&read.includes(goal));
      assert.ok(!read.includes(strength)&&!read.includes(projectOnly)&&!read.includes(pending));
      await click('.person-card-close');
      await until(()=>has(chat),'back to conversation after restart');
      await set(chat,'描述一下我是谁');
      await click('.steward-footer form button[type=submit]');
      const answer=await until(async()=>{
        const s=await cmd({op:'state'}),m=s.messages.at(-1);
        return m?.role==='assistant'&&m.text.includes(corrected)&&m;
      },'local steward responds with corrected fact after restart');
      assert.equal(answer.origin?.kind,'local');assert.ok(answer.text.includes(newAbout));
      assert.ok(!answer.text.includes(pending)&&!answer.text.includes(strength));
    }else throw Error('Unknown phase');
    assert.deepEqual(calls,[],'viewing, editing and local self-portrait lookup made zero model calls');
    app.quit();
  }catch(e){console.error(e);app.exit(1);}
}
if(process.versions.electron)void probe();else{
  const {test}=await import('node:test'),{default:electron}=await import('electron');
  const {StewardStore}=await import('../dist/desktop/main/steward.mjs'),{StewardMemory}=await import('../dist/desktop/main/steward-memory.mjs');
  test('personal profile card: real Electron view, supplement, correction, narrow layout, reopen and local recall',()=>{
    const base=fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(base,{recursive:true});
    const dir=mkdtempSync(join(realpathSync(base),'person-card-')),home=join(dir,'home'),roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local'),data=join(dir,'main');
    for(const folder of [roaming,local,data])mkdirSync(folder,{recursive:true});
    const st=new StewardStore(join(data,'steward.sqlite')),m=new StewardMemory(st.db);
    try{
      st.saveProfile(me);
      for(const [facet,txt] of [['background',background],['goal',goal],['preference',preference]])
        m.remember({kind:'person',project:'',facet,value:txt,evidence:txt});
      m.remember({kind:'project',project:'河岸档案馆',facet:'goal',value:projectOnly,evidence:projectOnly});
      m.add({kind:'person',project:'',facet:'background',value:pending,evidence:pending},'合成线索');
      m.add({kind:'project',project:'河岸档案馆',facet:'goal',value:pendingProject,evidence:pendingProject},'合成项目线索');
    }finally{st.db.close();}
    for(const phase of ['edit','reopen']){
      const r=spawnSync(electron,[file],{windowsHide:true,encoding:'utf8',timeout:45000,env:{
        SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
        HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:dir,TEMP:dir,ALL_CARD_QA_DATA:data,ALL_CARD_QA_PHASE:phase}});
      assert.equal(r.status,0,[phase,r.error?.message,r.stdout,r.stderr].filter(Boolean).join('\n'));
    }
    console.log('Synthetic personal card screenshots: '+data);
  });
}
