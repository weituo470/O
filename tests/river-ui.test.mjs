import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,realpathSync } from 'node:fs';
import { join,dirname,win32 } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';

const here=fileURLToPath(import.meta.url),root=dirname(dirname(here)),day=86400000;
const title='参加线下活动，开发报名接口';
const wait=ms=>new Promise(r=>setTimeout(r,ms));

async function child(){
  const {app}=await import('electron');
  const base=process.env.ALL_RIVER_TEST,home=join(base,'home'),workspace=join(base,'workspace');
  assert.equal(home,process.env.USERPROFILE);assert.equal(home,process.env.HOME);
  const {configureDesktop,startDesktop}=await import(pathToFileURL(join(base,'preview','dist','desktop','main','desktop.mjs')).href);
  configureDesktop(workspace);
  const configs=[],calls=[],source=join(base,'synthetic-codex'),roots={programFiles:'C:\\SyntheticProgramFiles',windows:'C:\\SyntheticWindows'};
  const desktop=await startDesktop({show:false,sources:configs,policyHome:home,
    shortcutPort:{register:()=>true,unregister:()=>{}},stewardModels:{options:[],defaultModel:null},
    stewardEngine:async()=>{throw Error('unexpected model call');},
    launchPorts:{roots,desktopHome:source,directoryExists:()=>true,
      discover:async()=>({codex:win32.join(roots.programFiles,'WindowsApps','OpenAI.Codex_1.2.3.4_x64__2p2nqsd0c76g0','app','resources','codex.exe'),
        terminal:win32.join(roots.programFiles,'WindowsApps','Microsoft.WindowsTerminal_1.2.3.4_x64__8wekyb3d8bbwe','wt.exe'),
        powershell:win32.join(roots.windows,'System32','WindowsPowerShell','v1.0','powershell.exe')}),
      openDesktop:async(id)=>{calls.push(id);return true;},openTerminal:async()=>{throw Error('unexpected terminal');}}});
  const {win,db}=desktop;win.webContents.setBackgroundThrottling(false);
  // Windows can suspend the hidden Chromium compositor even with timers
  // unthrottled. Keep a transparent, click-through, inactive fixture surface.
  win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setSkipTaskbar(true);win.showInactive();
  const pageErrors=[];win.webContents.on('render-process-gone',(_event,r)=>pageErrors.push(r.reason));
  const js=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')');
  const poll=async(fn,label)=>{let latest;for(let i=0;i<140;i++){try{latest=await fn();if(latest)return latest;}catch(err){latest=String(err);}await wait(45);}
    throw Error('Timeout: '+label+' ; '+String(latest)+'\n'+await js(()=>document.body.innerText.slice(0,1600)));};
  const click=s=>js(s=>{const b=document.querySelector(s);if(!b||b.disabled)throw Error('Cannot click '+s);b.click();},s);
  win.webContents.debugger.attach('1.3');
  const is=s=>js(s=>Boolean(document.querySelector(s)),s),size=async(w,h)=>{
    win.setContentSize(w,h);
    return poll(()=>js(w=>Math.abs(innerWidth-w)<=1,w),'window width '+w);};
  const stage='[data-river-stage]',single='[data-river-node]',group='[data-river-cluster]',detail='[data-testid="flow-detail"]';
  const total=()=>js(()=>Number(document.querySelector('.river-measure b')?.textContent));
  const shot=async(name)=>{await wait(150);const img=await win.webContents.capturePage();assert.ok(!img.isEmpty());
    const b=img.toPNG();assert.ok(b.length>8500);writeFileSync(join(base,name+'.png'),b);};
  const reload=()=>new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('reload timed out')),6500);win.webContents.once('did-finish-load',()=>{clearTimeout(timeout);resolve();});win.webContents.reload();});
  await poll(()=>is(stage),'default river');
  assert.equal(await js(()=>document.querySelector('[data-testid="flow-view-river"]')?.getAttribute('aria-pressed')),'true');
  assert.equal(await total(),0);assert.equal(await is(single+','+group),false,'do not draw pretend sessions on a new workspace');

  // All five source authorizations + dated rows are synthetic. The real IPC, SQLite
  // FlowStore, layout, detail and original-session continuation stay in the loop.
  const providers=['codex','dsh','grokbot','antigravity','claude'];
  const ts=Date.now(),crossId=randomUUID(),tide='潮汐工坊',atlas='岸边节日',notes='思维手册';
  for(const provider of providers){
    const dir=join(base,'synthetic-'+provider);mkdirSync(dir,{recursive:true});
    configs.push({provider,profile:'synthetic',root:dir});
    db.prepare('INSERT INTO index_source VALUES (?,?,?,?,?,?,?,?,1)').run(provider,'synthetic','synthetic','ready','local-log-files',91,'{}','[]');
  }
  const insert=db.prepare(`INSERT INTO session_directory(origin,profile,native_id,configured_profile,title,cwd,updated_at,visibility,resume_kind,last_seen)
    VALUES (?,'synthetic',?,'synthetic',?,?,?,?,?,91)`);
  function add(p,t,pr,ago,id=randomUUID()){insert.run(p,id,t,pr?join(base,'projects',pr):null,
    ago==null?null:new Date(ts-day*ago).toISOString(),'local-log',p==='codex'?'codex-thread':'reference-only');return id;}
  add('codex',title,tide,4.55,crossId); add('grokbot','复盘决策方法',notes,3.7);add('claude','安排线下活动',atlas,2.3);
  add('dsh','开发日历组件',tide,1.45);add('antigravity','开发搜索组件',tide,.12);add('codex','自我反思',notes,.62);
  add('grokbot','线下活动签到',atlas,.1);add('dsh','等待线索',null,1.9);
  for(const d of [5.05,14.95,15.05,49.95,50.05,-1,null])add('codex','代码重构 · 时间边界 '+d,tide,d);
  db.prepare('INSERT OR REPLACE INTO index_scan VALUES(1,?,0,0)').run(ts);
  await size(1380,850);await reload();await poll(async()=>await total()===8,'8 last-five-days unique sessions');
  assert.equal(await js(()=>document.querySelector('[data-river-period="5"]').getAttribute('aria-pressed')),'true');
  await poll(()=>js(()=>!document.querySelector('#steward-dock').hidden),'default steward dock');
  await shot('river-with-steward');await click('[aria-label="收起总管"]');await poll(()=>js(()=>document.querySelector('#steward-dock').hidden),'collapse assistant');
  if(process.env.ALL_RIVER_TEST_MARKS==='1'){
    await poll(()=>js(()=>new Set([...document.querySelectorAll('[data-river-node] [data-mark="local-app"] image')].map(i=>i.closest('svg').dataset.provider)).size===5),'all five original provider marks under the local app origin');
    assert.equal(await is('[data-river-node] [data-mark="abbreviation"]'),false);
  }
  await shot('river-wide');
  for(const [period,n] of [[15,10],[50,12],[5,8]]){
    await click('[data-river-period="'+period+'"]');await poll(async()=>await total()===n,'rolling '+period+'d count '+n);
    assert.equal(await js(p=>document.querySelector('[data-river-period="'+p+'"]').getAttribute('aria-pressed'),String(period)),'true');
  }
  await js(pr=>{const s=document.querySelector('[aria-label="画布项目"]'),opt=[...s.options].find(o=>o.textContent===pr);
    if(!opt)throw Error('project not selectable');s.value=opt.value;s.dispatchEvent(new Event('change',{bubbles:true}));},tide);
  await poll(async()=>await total()===3,'filter canonical project, not entire lane');
  await js(()=>{const s=document.querySelector('[aria-label="画布项目"]');s.value='';s.dispatchEvent(new Event('change',{bubbles:true}));});
  await poll(async()=>await total()===8,'clear filter');
  const getNodes=()=>js(()=>[...document.querySelectorAll('[data-river-node]')].map(b=>b.title));
  assert.equal((await getNodes()).filter(s=>s.includes(title)).length,1,'two-track conversation is one DOM node');
  assert.ok(await is('[data-river-link="software"]'),'multi-track link visible');
  const pick=()=>js(t=>{const b=[...document.querySelectorAll('[data-river-node]')].find(b=>b.title.includes(t));if(!b)throw Error('missing '+t);b.click();},title);
  await pick();await poll(()=>is(detail),'node inspector');
  assert.ok(await js(t=>document.querySelector('.flow-detail-title')?.textContent===t,title));
  await click('[data-testid="flow-continue"]');
  await poll(()=>calls.length>0,'original Codex conversation routed through typed IPC');
  assert.deepEqual(calls,[crossId]);
  await click('[data-testid="flow-adjust"] summary');
  await click('[data-flow-membership="metacognition"]');await click('[data-testid="flow-apply"]');
  await poll(()=>js(()=>document.querySelector('#flow-inspector .flow-facts')?.textContent.includes('元认知')),'saved third membership');
  await click('.river-inspector .flow-back');await poll(async()=>!await is(detail),'close details');
  await reload();await poll(async()=>await total()===8,'restored river');await pick();await poll(()=>is(detail),'reopened node');
  await click('[data-testid="flow-adjust"] summary');
  assert.deepEqual(await js(()=>[...document.querySelectorAll('[data-flow-membership]:checked')].map(b=>b.dataset.flowMembership).sort()),['life','metacognition','software']);
  await click('.river-inspector .flow-back');
  await click('[aria-label="放大画布"]');await poll(()=>js(()=>Number(document.querySelector('[data-river-stage]').dataset.zoom)>1),'zoom');
  await js(()=>{const s=document.querySelector('[data-river-stage]');s.focus();s.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));});
  await poll(()=>js(()=>Number(document.querySelector('[data-river-stage]').dataset.panX)!==0),'keyboard pan');
  await click('[data-river-fit]');await poll(()=>js(()=>{const s=document.querySelector('[data-river-stage]');return +s.dataset.zoom===1&&+s.dataset.panX===0;}),'fit');
  // CDP touch generates real PointerEvents in Chromium independent of the
  // user's mouse (which can move during this test and cancel mouse capture).
  await js(()=>document.querySelector('[data-river-stage]').scrollIntoView({block:'center',behavior:'instant'}));
  const drag=await poll(()=>js(()=>{const el=document.querySelector('[data-river-stage]'),r=el.getBoundingClientRect();
    for(let y=Math.ceil(Math.max(90,r.top+40));y<Math.min(innerHeight-90,r.bottom-60);y+=16)
      for(let x=Math.ceil(Math.max(25,r.left+34));x<Math.min(innerWidth-120,r.right-90);x+=24)
        if([0,24,52].every(d=>{const hit=document.elementFromPoint(x+d,y);return el.contains(hit)&&!hit?.closest('button');}))return {x,y};
    return null;}),'onscreen river space for pointer input');
  {
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
    const input=(type,x=0,y=0)=>win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x,y,id:1,force:1}]});
    await input('touchStart',drag.x,drag.y);await poll(()=>is('.river-stage.is-dragging'),'pointer captured on river surface');
    await input('touchMove',drag.x+24,drag.y);await wait(55);await input('touchMove',drag.x+51,drag.y);
    await poll(()=>js(()=>Number(document.querySelector('[data-river-stage]').dataset.panX)>10),'pointer pan');
    await input('touchEnd');await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:false});
  }
  await click('[data-river-fit]');

  // More than one entry can have exactly the same timestamp. Every member must
  // remain available in the cluster picker, with a precise path back to detail.
  for(let i=0;i<19;i++)add('dsh','开发组件 · 合成密集 '+String(i).padStart(2,'0'),tide,2.7);
  await reload();await poll(async()=>await total()===27,'dense dataset');
  await poll(()=>js(()=>[...document.querySelectorAll('[data-river-cluster]')].some(e=>Number(e.dataset.riverMembers)>=19)),'cluster');
  await js(()=>[...document.querySelectorAll('[data-river-cluster]')].find(e=>Number(e.dataset.riverMembers)>=19).click());
  await poll(()=>is('.river-pop li button'),'cluster list');
  const members=new Set();
  for(let i=0;i<20;i++){
    for(const t of await js(()=>[...document.querySelectorAll('.river-pop li b')].map(b=>b.textContent)))members.add(t);
    const next=await js(()=>{const b=[...document.querySelectorAll('.river-pop-pages button')].find(x=>x.textContent==='下一页');if(!b||b.disabled)return false;b.click();return true;});
    if(!next)break;await wait(35);
  }
  assert.equal([...members].filter(t=>t.includes('合成密集')).length,19);
  await js(()=>document.querySelector('.river-pop li button').click());await poll(()=>is(detail),'cluster member detail');
  await click('.river-inspector .flow-back');await size(400,786);await wait(140);
  const bounds=()=>js(()=>({doc:document.documentElement.scrollWidth,w:innerWidth,
    stage:document.querySelector('[data-river-stage]').getBoundingClientRect().width}));
  let b=await bounds();assert.ok(b.doc<=b.w+1&&b.stage>200,JSON.stringify(b));await shot('river-narrow');
  await click('.steward-entry');await poll(()=>js(()=>!document.querySelector('#steward-dock').hidden),'narrow steward opens');
  b=await bounds();assert.ok(b.doc<=b.w+1&&b.stage>200,'narrow dock must not force page overflow');
  await shot('river-narrow-with-steward');
  assert.deepEqual(pageErrors,[]);console.log('River verification: 5/15/50d=8/10/12, 19 reachable clustered members, precise original thread, pointer/keyboard/zoom/fit, persisted three-line correction, 400px:',b);
  win.webContents.debugger.detach();app.quit();
}

if(process.versions.electron){
  child().catch(async err=>{console.error(err?.stack||err);const {app}=await import('electron');app.exit(1);});
}else{
  const {test}=await import('node:test'),{default:bin}=await import('electron');
  test('native Electron river: empty and populated windows, time windows, multi-track one node, continuity/correction, pan and dense selections', {skip:process.platform!=='win32'},()=>{
    const parent=join(root,'.local','qa');mkdirSync(parent,{recursive:true});
    const base=mkdtempSync(join(realpathSync(parent),'river-')),home=join(base,'home'),local=join(home,'AppData','Local'),roaming=join(home,'AppData','Roaming'),temp=join(base,'tmp');
    for(const p of [local,roaming,temp])mkdirSync(p,{recursive:true});
    // The clean build never redistributes installed provider trademarks. For a
    // local visual review, copy only the five allow-listed, already extracted
    // app icons into a throwaway renderer; no network or user conversations.
    const preview=join(base,'preview'),marks=join(parent,'provider-mark-preview','renderer','provider-marks');
    cpSync(join(root,'dist'),join(preview,'dist'),{recursive:true});
    const hasMarks=['codex','dsh','grokbot','antigravity','claude'].every(n=>existsSync(join(marks,n+'.png')));
    if(hasMarks){const target=join(preview,'dist','renderer','provider-marks');mkdirSync(target,{recursive:true});
      for(const n of ['codex','dsh','grokbot','antigravity','claude'])cpSync(join(marks,n+'.png'),join(target,n+'.png'));}
    writeFileSync(join(preview,'package.json'),'{"type":"module"}\n');
    const r=spawnSync(bin,[here],{cwd:root,windowsHide:true,timeout:70000,encoding:'utf8',
      env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,HOME:home,USERPROFILE:home,
        APPDATA:roaming,LOCALAPPDATA:local,TEMP:temp,TMP:temp,ALL_RIVER_TEST:base,ALL_RIVER_TEST_MARKS:hasMarks?'1':'0'}});
    assert.ifError(r.error);assert.equal(r.status,0,[r.stdout,r.stderr].join('\n'));
    for(const s of ['river-with-steward','river-wide','river-narrow','river-narrow-with-steward'])assert.equal(readFileSync(join(base,s+'.png')).readUInt32BE(0),0x89504e47);
    console.log(r.stdout.trim(),'\nRiver screenshots:',base);
  });
}
