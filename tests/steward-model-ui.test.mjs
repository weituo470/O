// Real Electron, real SQLite, fixture subscription engine. Live probe is opt-in only:
// $env:ALL_STEWARD_LIVE_MODEL='<latest catalog id>'; $env:ALL_STEWARD_LIVE_EFFORT='high'; node --test --test-name-pattern='opt-in' tests/steward-model-ui.test.mjs
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
const self=fileURLToPath(import.meta.url);
const alpha='gpt-fixture-amber', beta='gpt-fixture-cobalt';
const catalog={options:[{id:alpha,label:'Amber QA',efforts:['low','medium'],defaultEffort:'medium'},
 {id:beta,label:'Cobalt QA',efforts:['low','high','ultra'],defaultEffort:'low'}],defaultModel:alpha,catalogNote:'本机隔离测试目录'};
const legacy='历史答复，来源未记录。';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(check,why,ms=8000){
  const end=Date.now()+ms;do{if(await check())return;await wait(40);}while(Date.now()<end);
  throw Error('Timed out: '+why);
}
async function drive(){
 const {app}=await import('electron');
 try{
  const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
  configureDesktop(process.env.ALL_MODEL_TEST_DATA);
  // Keep other apps usable while checking the real global panel. No mocking of IPC,
  // DOM, storage or BrowserWindow creation: suppress only OS presentation/focus.
  app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
  const phase=process.env.ALL_MODEL_TEST_PHASE,live=phase==='live',calls=[];
  const shortcut={register:()=>false,unregister:()=>{}};
  const {win,stewardWindow,openSteward}=await startDesktop({show:false,sources:[],shortcutPort:shortcut,stewardShortcutPort:shortcut,
   ...(live?{}:{stewardModels:phase==='retired'?{...catalog,options:[catalog.options[0]]}:
     phase==='narrower'?{...catalog,options:[catalog.options[0],{...catalog.options[1],efforts:['low']}]}:catalog,stewardEngine:async brief=>{
     calls.push(brief);
     if(brief.question==='触发隔离测试失败')throw Error('模拟订阅不可用；未切换到其他模型。');
     return {reply:'fixture:'+brief.question,sessionKey:null};
   }})});
  const ev=(w,js)=>w.webContents.executeJavaScript(js);
  const state=(w=win)=>ev(w,'window.allDesktop.steward({op:"state"})');
  const button='.steward-model-trigger',sel='#steward-model-choice',eff='#steward-effort-choice',answer='.steward-message.assistant:last-child';
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const txt=(w,s)=>ev(w,q(s)+'?.textContent??""');
  const click=(w,s)=>ev(w,q(s)+'.click()');
  const input=async(w,v)=>{
   await ev(w,`(()=>{const el=${q('.steward-footer textarea')};Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(v)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  };
  const send=async(w,v)=>{
   await input(w,v);
   const b='.steward-footer form:has(textarea) button[type=submit]';
   await until(()=>ev(w,q(b)+'?.disabled===false'),'send enabled');await click(w,b);
  };
  const openPicker=async w=>{
    await click(w,button);await until(()=>ev(w,'!!'+q(sel)),'picker opens');
  };
  const values=(w,selector)=>ev(w,`[...${q(selector)}.options].map(x=>x.value)`);
  const field=(w,selector)=>ev(w,q(selector)+'.value');
  const change=async(w,selector,id)=>{
    assert.ok((await values(w,selector)).includes(id),'choice offered in '+selector+': '+id);
    await ev(w,`(()=>{const el=${q(selector)};el.value=${JSON.stringify(id)};el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  };
  const closePicker=async(w,save)=>{
    if(save)await click(w,'.steward-model-form button[type=submit]');
    else await ev(w,'[...document.querySelectorAll(".steward-model-form button")].find(b=>b.textContent.includes("取消")).click()');
    await until(()=>ev(w,'!'+q(sel)),'picker closes');
  };
  const choose=async(w,id,effort='',save=true)=>{
    await openPicker(w);await change(w,sel,id);await change(w,eff,effort);await closePicker(w,save);
  };
  await until(()=>ev(win,q(button)+'?.disabled===false'),'model picker ready');
  if(live){
    const id=process.env.ALL_STEWARD_LIVE_MODEL,effort=process.env.ALL_STEWARD_LIVE_EFFORT||'';
    const s=await state();assert.equal(s.messages.length,0);assert.equal(s.projectContext,false);
    assert.equal(s.profile.share,false);assert.equal(s.memory.share,false);
    // Do not fall back to automatic or send if the requested catalog choice is unavailable.
    await choose(win,id,effort);
    assert.equal((await state()).model.selected,id);assert.equal((await state()).model.effort,effort||null);
    await send(win,'这是隔离版测试，不含个人资料。请只回答：模型连接成功。');
    let m;await until(async()=>{
      const err=await txt(win,'.steward-feedback');if(err&&!/模型.*(?:更新|保存|切换|设置)/u.test(err))throw Error(err);
      m=(await state()).messages.filter(x=>x.role==='assistant').at(-1);return !!m;
    },'single subscription reply',80000);
    assert.equal(m.origin?.kind,'codex');assert.equal(m.origin?.requested,id);assert.equal(m.origin?.requestedEffort??null,effort||null);assert.ok(m.text.trim());
    console.log('Verified isolated subscription turn: '+JSON.stringify({requested:id,requestedEffort:effort||null,reported:m.origin.reported??null,received:true}));app.quit();return;
  }
  let s=await state();assert.equal(s.model.defaultModel,alpha);assert.equal(s.model.options.some(x=>x.id===beta),phase!=='retired');
  if(phase==='write'){
   assert.equal(s.model.selected,null);
   assert.match(await txt(win,button),/Amber|amber/u);
   const old=s.messages.find(x=>x.text===legacy);assert.ok(old&&!old.origin);
   assert.match(await txt(win,'.steward-message.assistant .steward-message-source'),/历史|未记录|未知/u);
   await input(win,'保留草稿');
   await choose(win,beta,'ultra',false);assert.equal((await state()).model.selected,null);assert.equal((await state()).model.effort,null);
   await openPicker(win);await change(win,sel,beta);
   assert.deepEqual(new Set(await values(win,eff)),new Set(['','low','high','ultra']));
   await change(win,eff,'ultra');await closePicker(win,true);assert.equal((await state()).model.selected,beta);
   assert.equal((await state()).model.effort,'ultra');
   const set=(id,v)=>ev(win,'window.allDesktop.steward('+JSON.stringify({op:'set-model',model:id,effort:v})+')');
   await assert.rejects(set('made-up-model-not-in-catalog',null));await assert.rejects(set('--other-argument',null));
   await assert.rejects(set(beta,'medium'));await assert.rejects(set(beta,'made-up'));await assert.rejects(set(null,'ultra'));
   assert.equal((await state()).model.selected,beta,'a rejected selection leaves the previous model intact');
   assert.equal((await state()).model.effort,'ultra');
   assert.equal(await ev(win,q('.steward-footer textarea')+'.value'),'保留草稿');
   await openSteward();const panel=stewardWindow();await until(async()=>/Cobalt|cobalt/u.test(await txt(panel,button)),'global window agrees');
   await send(win,'我是谁');await until(async()=>(await state()).messages.at(-1)?.origin?.kind==='local','local reply receipt');
   assert.equal(calls.length,0);assert.match(await txt(win,answer+' .steward-message-source'),/本机|本地/u);
   await send(panel,'写一句蓝色的开场白');await until(async()=>(await state()).messages.at(-1)?.text==='fixture:写一句蓝色的开场白','synced model reply');
   s=await state();assert.deepEqual(calls.map(x=>x.model),[beta]);assert.equal(calls[0].effort,'ultra');
   assert.equal(s.messages.at(-1).origin?.requestedEffort,'ultra');
   assert.equal(s.messages.at(-1).origin?.requested,beta);assert.equal(s.messages.at(-1).origin?.kind,'codex');assert.ok(!s.messages.at(-1).origin?.reported);
   await until(async()=>/Cobalt|cobalt/u.test(await txt(win,answer+' .steward-message-source')),'requested model visible without server attestation');
   await openPicker(panel);assert.equal(await field(panel,eff),'ultra');
   await change(panel,sel,''); // Unavailable level must not remain selected on the new model.
   assert.deepEqual(new Set(await values(panel,eff)),new Set(['','low','medium']));assert.equal(await field(panel,eff),'');
   assert.match(await txt(panel,'.steward-model-form'),/不支持|不再支持|不可用/u);
   assert.equal((await state()).model.effort,'ultra','incompatible draft does not modify the saved profile');
   await closePicker(panel,true);await until(async()=>/Amber|amber/u.test(await txt(win,button)),'reset from panel reflects in dock');
   await send(win,'写一句绿色的开场白');await until(async()=>(await state()).messages.at(-1)?.text==='fixture:写一句绿色的开场白','automatic request returned');
   assert.equal(calls.length,2);assert.equal(calls.at(-1).model,alpha);assert.equal((await state()).messages.at(-1)?.origin.requested,alpha);
   assert.equal(calls.at(-1).effort??null,null);assert.equal((await state()).messages.at(-1)?.origin?.requestedEffort??null,null);
   await choose(panel,beta,'high');const before=(await state()).messages.length;
   await send(win,'触发隔离测试失败');await until(async()=>/未收到可用回复.*消息已保留/u.test(await txt(win,'.steward-feedback')),'error visible');
   const failed=await state();
   assert.equal(failed.messages.length,before+1,'retain only the original user message on failure');
   assert.equal(failed.messages.at(-1).text,'触发隔离测试失败');
   assert.equal(failed.messages.at(-1).delivery,'failed');
   assert.equal(calls.length,3,'no retry with another model');assert.equal(failed.model.selected,beta);
  }else if(phase==='reopen'||phase==='narrower'){
   assert.equal(s.model.selected,beta);assert.equal(s.model.effort,'high');
   if(phase==='reopen'){
    assert.match(await txt(win,button),/高|high/iu);
    await openPicker(win);assert.equal(await field(win,sel),beta);assert.equal(await field(win,eff),'high');await closePicker(win,false);
   }else{
    await send(win,'写一句橙色的开场白');await until(async()=>/强度|档位/u.test(await txt(win,'.steward-feedback')),'removed effort blocked');
    assert.equal(calls.length,0);assert.equal((await state()).messages.length,s.messages.length);
    await choose(win,beta,'low');await send(win,'写一句粉色的开场白');await until(()=>Promise.resolve(calls.length===1),'replacement effort used');
    assert.equal(calls[0].model,beta);assert.equal(calls[0].effort,'low');
   }
  }else if(phase==='retired'){
   assert.equal(s.model.selected,beta);assert.match(await txt(win,button),/旧型号不再可选/u);
   const first=s.messages.find(m=>m.text==='fixture:写一句蓝色的开场白');assert.equal(first.origin?.requested,beta);
   assert.equal(first.origin?.requestedEffort,'ultra','true historic attribution survives retirement');
   assert.ok(!s.messages.find(m=>m.text===legacy).origin);
   await openPicker(win);assert.ok(!(await values(win,sel)).includes(beta));assert.doesNotMatch(await txt(win,sel),/cobalt/iu);await closePicker(win,false);
   await send(win,'写一句黄色的开场白');await until(async()=>/不在当前|不再|旧型号|不可选|已下架|未列出/u.test(await txt(win,'.steward-feedback')),'retired selection blocked');
   assert.equal(calls.length,0);assert.equal((await state()).messages.length,s.messages.length);
   await choose(win,'');
   assert.equal((await state()).model.selected,null);assert.equal(calls.length,0);
  }else throw Error('unknown test phase');
  console.log('Fixture accepted: '+phase);app.quit();
 }catch(e){console.error(e);app.exit(1);}
}
// Let the ESM main module finish loading; Electron does not emit ready while its
// entry point is suspended in a top-level await on app.whenReady().
if(process.versions.electron){void drive();}
else{
 const {test}=await import('node:test');
 async function run(live){
   const base=fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(base,{recursive:true});
   const dir=mkdtempSync(join(realpathSync(base),'all-steward-model-')),data=join(dir,'workspace'),home=join(dir,'home');
   const roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
   for(const p of [roaming,local,data])mkdirSync(p,{recursive:true});
   if(!live){
    const db=new DatabaseSync(join(data,'steward.sqlite'));
    db.exec("CREATE TABLE steward_message(id INTEGER PRIMARY KEY AUTOINCREMENT,role TEXT NOT NULL,text TEXT NOT NULL,target TEXT) STRICT");
    db.prepare("INSERT INTO steward_message(role,text) VALUES('assistant',?)").run(legacy);db.close();
   }
   const {default:electron}=await import('electron');
   for(const phase of (live?['live']:['write','reopen','narrower','retired'])){
     const env=live?{...process.env}:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
        HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:dir,TEMP:dir};
     delete env.ELECTRON_RUN_AS_NODE;
     const child=spawnSync(electron,[self],{windowsHide:true,encoding:'utf8',timeout:live?100000:35000,env:{...env,ALL_MODEL_TEST_DATA:data,ALL_MODEL_TEST_PHASE:phase}});
     assert.equal(child.status,0,[child.error?.message,child.stdout,child.stderr].filter(Boolean).join('\n'));
     if(live)console.log(child.stdout.trim());
   }
 }
 test('model & effort picker: dock and global save atomically, compatible choices only, real sends vs local replies, restart & removed effort/model',()=>run(false));
 test('opt-in: one explicit catalog model through the subscription in an empty ALL workspace',{skip:!process.env.ALL_STEWARD_LIVE_MODEL},()=>run(true));
}
