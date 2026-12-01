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
  const forestShot=async(name)=>{
    await js(()=>document.querySelector('.forest').scrollIntoView({block:'center',behavior:'instant'}));await wait(180);
    const r=await js(()=>{const b=document.querySelector('.forest').getBoundingClientRect();
      const x=Math.max(0,Math.ceil(b.left)),y=Math.max(0,Math.ceil(b.top)),right=Math.min(innerWidth,Math.floor(b.right)),bottom=Math.min(innerHeight,Math.floor(b.bottom));
      return{x,y,width:right-x,height:bottom-y};});
    const img=await win.webContents.capturePage(r);assert.ok(!img.isEmpty());
    writeFileSync(join(base,name+'.png'),img.toPNG());
  };
  const reload=()=>new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('reload timed out')),6500);win.webContents.once('did-finish-load',()=>{clearTimeout(timeout);resolve();});win.webContents.reload();});
  const forest='[data-forest-stage]';
  // Measure actual focusable HTML nodes relative to the rendered stage, not the
  // layout module's world coordinates. This catches mirrored/flat composition,
  // clipped labels and CSS offsets after viewport or inspector changes.
  const triangle=()=>js(()=>{
    const stage=document.querySelector('[data-forest-stage]').getBoundingClientRect();
    const roots=Object.fromEntries([...document.querySelectorAll('[data-forest-tree]')].map(el=>{
      const b=el.getBoundingClientRect();return [el.dataset.forestTree,{
        x:(b.left+b.width/2-stage.left)/stage.width,y:(b.top+b.height/2-stage.top)/stage.height,
        inside:b.left>=stage.left-1&&b.right<=stage.right+1&&b.top>=stage.top-1&&b.bottom<=stage.bottom+1}];}));
    return roots;
  });
  const assertTriangle=async(label)=>{
    await poll(()=>js(()=>{const s=document.querySelector('[data-forest-stage]'),v=s?.querySelector('svg.forest-links')?.viewBox.baseVal;
      return v&&Math.abs(v.width-s.clientWidth)<=1&&Math.abs(v.height-s.clientHeight)<=1;}),'settled viewport '+label);
    const p=await triangle(),{life:top,software:left,metacognition:right}=p,msg=label+': '+JSON.stringify(p);
    assert.deepEqual(Object.keys(p).sort(),['life','metacognition','software']);
    assert.ok(top.inside&&left.inside&&right.inside,msg);
    assert.ok(Math.abs(top.x-.5)<.07&&left.x<top.x-.12&&right.x>top.x+.12,msg);
    assert.ok(top.y<Math.min(left.y,right.y)-.14&&Math.abs(left.y-right.y)<.05,msg);
    assert.ok(Math.abs(top.x-(left.x+right.x)/2)<.055,msg);
    return p;
  };
  const restored=async(start,label)=>{
    const end=await assertTriangle(label);
    for(const t of ['life','software','metacognition'])for(const axis of ['x','y'])
      assert.ok(Math.abs(start[t][axis]-end[t][axis])<.003,label+' / '+t+' '+axis);
  };
  // Use the canonical option value, *not* the label, to verify which node each
  // edge reaches. Two projects with the same display label need not be one ID.
  const projectId=async name=>{
    const id=await js(name=>[...document.querySelector('[aria-label="筛选拓扑项目"]').options].find(o=>o.textContent===name)?.value,name);
    assert.ok(id,'missing canonical project for '+name);return id;
  };
  const assertProject=async(name,tracks)=>{
    const id=await projectId(name);
    const shape=await js(id=>{
      const matches=[...document.querySelectorAll('button[data-topology-project]')].filter(n=>n.dataset.topologyProject===id);
      const branches=[...document.querySelectorAll('[data-topology-edge="branch"]')].filter(n=>n.dataset.topologyProject===id);
      const shown=el=>!!el&&el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden'&&Number(getComputedStyle(el).opacity)>0;
      const near=(el,p)=>{
        if(!el)return false;const r=el.getBoundingClientRect();
        return p.x>=r.left-3&&p.x<=r.right+3&&p.y>=r.top-3&&p.y<=r.bottom+3;
      };
      return {count:matches.length,tracks:matches[0]?.dataset.topologyTracks,visible:!!shown(matches[0]),edges:branches.map(path=>{
        const track=path.dataset.track,n=path.getTotalLength(),m=path.getScreenCTM();
        const pts=[path.getPointAtLength(0),path.getPointAtLength(n)].map(p=>p.matrixTransform(m)),root=document.querySelector('[data-forest-tree="'+track+'"]');
        return {track,solid:['none',''].includes(getComputedStyle(path).strokeDasharray),visible:!!shown(path)&&n>0,
          attached:(near(root,pts[0])&&near(matches[0],pts[1]))||(near(root,pts[1])&&near(matches[0],pts[0]))};
      })};
    },id);
    assert.equal(shape.count,1,name+' must appear once across roots');
    assert.equal(shape.tracks,tracks.join(' '),name+' evidence-based project membership');
    assert.ok(shape.visible);assert.ok(shape.edges.every(e=>e.solid&&e.visible&&e.attached),name+' solid edges must actually reach the corresponding root and project controls: '+JSON.stringify(shape.edges));
    assert.deepEqual(shape.edges.map(e=>e.track).sort(),[...tracks].sort(),name+' exact roots');
    return id;
  };
  const openProject=async(id)=>{
    await js(id=>[...document.querySelectorAll('button[data-topology-project]')].find(b=>b.dataset.topologyProject===id).click(),id);
    await poll(()=>is('[data-forest-session]'),'project session list for '+id);
  };
  const selectProject=async(name)=>{
    await js(n=>{const s=document.querySelector('[aria-label="筛选拓扑项目"]');
      if(n){const opt=[...s.options].find(o=>o.textContent===n);if(!opt)throw Error('no project '+n);s.value=opt.value;}else{s.value='';}
      s.dispatchEvent(new Event('change',{bubbles:true}));},name);
  };
  const displayedRows=()=>js(()=>[...document.querySelectorAll('[data-forest-session]')].map(el=>({
    title:el.querySelector('b')?.textContent, tracks:(el.closest('[data-session-tracks]')??el.querySelector('[data-session-tracks]'))?.dataset.sessionTracks
  })));
  const toRiver=async()=>{await poll(()=>is(forest),'forest on entry');await click('[data-testid="flow-view-river"]');await poll(()=>is(stage),'river fallback');};
  await poll(()=>is('[data-forest-stage]'),'default forest');
  assert.equal(await js(()=>document.querySelectorAll('[data-forest-tree]').length),3);
  await assertTriangle('empty default composition');
  assert.equal(await js(()=>[...document.querySelectorAll('[data-forest-tree]')].every(el=>el.disabled)),true,'empty roots cannot open an empty list');
  assert.equal(await is('[data-topology-edge]'),false,'empty tracks have no fictional relation to one another');
  assert.equal(await js(()=>document.querySelector('[data-testid="flow-view-forest"]').textContent.trim()),'3D 拓扑');
  await toRiver();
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
  await size(1380,850);await reload();await poll(()=>is(forest),'default 3D scene with native data');
  await poll(()=>js(()=>document.querySelectorAll('[data-forest-node]').length>2),'native project markers');
  await poll(()=>js(()=>!document.querySelector('#steward-dock').hidden),'default steward dock');
  await click('[aria-label="收起总管"]');await poll(()=>js(()=>document.querySelector('#steward-dock').hidden),'collapse assistant for forest screenshot');
  const wideTriangle=await assertTriangle('wide default');
  assert.ok(await is('[data-topology-edge="branch"]'),'project branches are present');
  assert.ok(await js(()=>[...document.querySelectorAll('[data-forest-tree]')].every(el=>/^rgb\(/.test(getComputedStyle(el).backgroundColor))),
    'all three root captions have opaque backgrounds so edges cannot obscure their text');
  assert.equal(await is('[data-topology-edge="membership"]'),false,'unselected: no speculative cross-track links');
  const twoTracks=['life','software'],threeTracks=['life','software','metacognition'];
  const initialTide=await assertProject(tide,twoTracks);
  await forestShot('topology-wide');
  await click('[data-forest-tree="software"]');await poll(()=>is('[data-forest-session]'),'root membership list');
  const softwareTitles=await js(()=>[...document.querySelectorAll('[data-forest-session] b')].map(el=>el.textContent));
  assert.ok(softwareTitles.includes(title)&&softwareTitles.includes('开发日历组件'),'software root includes its shared life conversation as well as primary software work');
  await click('.forest-sessions header button');await poll(async()=>!await is('[data-forest-session]'),'dismiss root list');
  const yaw=await js(()=>document.querySelector('[data-forest-stage]').dataset.yaw);
  {
    const xy=await js(()=>{const b=document.querySelector('[data-forest-stage]').getBoundingClientRect();return {x:b.left+35,y:b.top+35};});
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
    const event=(type,dx=0)=>win.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x:xy.x+dx,y:xy.y,id:1}]});
    await event('touchStart');await event('touchMove',38);
    await poll(()=>js(yaw=>document.querySelector('[data-forest-stage]').dataset.yaw!==yaw,yaw),'actual pointer drag rotates');
    await event('touchEnd');
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:false});
    const turn=await triangle();
    assert.ok(Math.max(...['life','software','metacognition'].map(t=>Math.abs(turn[t].x-wideTriangle[t].x)))>.01,'rotation must actually move projected labels');
    await forestShot('topology-rotated');
    await click('.forest-camera button:last-child');
    await poll(()=>js(yaw=>document.querySelector('[data-forest-stage]').dataset.yaw===yaw,yaw),'button resets orientation');
    await restored(wideTriangle,'after reset button');
  }
  await js(()=>{const el=document.querySelector('[data-forest-stage]');el.focus();el.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));});
  await poll(()=>js(yaw=>document.querySelector('[data-forest-stage]').dataset.yaw!==yaw,yaw),'keyboard rotates the forest');
  await click('[aria-label="放大拓扑"]');await poll(()=>js(()=>+document.querySelector('[data-forest-stage]').dataset.zoom>1),'forest zoom');
  await js(()=>{const el=document.querySelector('[data-forest-stage]');el.focus();el.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));});
  await poll(()=>js(yaw=>{const d=document.querySelector('[data-forest-stage]').dataset;return d.yaw===yaw&&+d.zoom===1;},yaw),'forest reset');
  await restored(wideTriangle,'after Home');
  const fCount=()=>js(()=>Number(document.querySelector('.forest-footer b')?.textContent));
  for(const [period,n] of [[5,7],[15,9],[50,11],[5,7]]){
    await js(p=>[...document.querySelectorAll('.forest-ranges button')].find(e=>e.textContent.trim()===p+' 天').click(),period);
    await poll(async()=>await fCount()===n,'forest counts assigned only for '+period+' days');
    await restored(wideTriangle,'time filter '+period);
  }
  await openProject(initialTide);
  const rows=await displayedRows();assert.equal(rows.length,3,'cross-track row not duplicated in project');
  assert.deepEqual(Object.fromEntries(rows.map(r=>[r.title,r.tracks])),{[title]:'life software','开发日历组件':'software','开发搜索组件':'software'},
    'project union is never propagated back into individual session rows');
  await click('[data-forest-session]');await poll(()=>is(detail),'forest branch uses existing inspector');
  await click('.river-inspector .flow-back');await selectProject(tide);
  await poll(async()=>await fCount()===3,'forest filters the canonical project across trees');
  await restored(wideTriangle,'project filter');
  assert.equal(await assertProject(tide,twoTracks),initialTide,'no new identity on filter');
  await openProject(initialTide);
  await js(t=>[...document.querySelectorAll('[data-forest-session]')].find(b=>b.querySelector('b')?.textContent===t).click(),title);
  await poll(()=>js(t=>document.querySelector('.flow-detail-title')?.textContent===t,title),'forest uses the exact session');
  await poll(()=>is('[data-topology-edge="membership"]'),'selected multi-track conversation shows its evidenced cross-line link');
  await forestShot('topology-cross-track');
  await click('[data-testid="flow-continue"]');await poll(()=>calls.length===1,'forest forwards to same continuation channel');
  assert.deepEqual(calls,[crossId]);calls.length=0;
  await click('.river-inspector .flow-back');
  await click('.steward-entry');await poll(()=>js(()=>!document.querySelector('#steward-dock').hidden),'restore assistant');
  await toRiver();await poll(async()=>await total()===8,'8 last-five-days unique sessions');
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
  await reload();await toRiver();await poll(async()=>await total()===8,'restored river');await pick();await poll(()=>is(detail),'reopened node');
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
  await reload();await toRiver();await poll(async()=>await total()===27,'dense dataset');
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
  await click('[data-testid="flow-view-forest"]');await poll(()=>is(forest),'narrow forest');
  assert.ok(await js(()=>document.documentElement.scrollWidth<=innerWidth+1),'forest does not widen a 400 px workspace');
  await click('[aria-label="收起总管"]');await poll(()=>js(()=>document.querySelector('#steward-dock').hidden),'collapse assistant for narrow screenshot');
  await assertTriangle('400 pixel wide window');await forestShot('topology-narrow');
  // A reproducible, fully fictional portfolio for the handoff image. Do not
  // use local chat records as visual evidence or pad a new user's workspace.
  add('grokbot','安排线下活动','山野工作坊',1.1);add('claude','会议日程','社区开放日',2.4);
  add('antigravity','开发调色组件','光谱实验',.7);add('dsh','开发地图组件','山径地图',2.6);
  add('codex','学习方法复盘','阅读笔记',1.4);add('claude','自我观察笔记','时间手帐',1.7);
  // The same project can span tracks even when NO individual session spans tracks.
  const community='社区开放日';
  add('dsh','开发签到模块',community,.4);add('grokbot','学习方法复盘',community,11);
  await size(1380,850);await reload();await poll(()=>is(forest),'new fixture opens in topology');
  await poll(()=>js(()=>document.querySelectorAll('[data-forest-node]').length>=7),'multi-project branches across the three tracks');
  assert.equal(await is('[data-topology-edge="membership"]'),false,'no selected session needed to expose project relationships');
  const secondId=await assertProject(community,twoTracks);
  assert.equal(await assertProject(tide,threeTracks),initialTide,'corrected session exposes the same project on a third root');
  assert.equal(await fCount(),33,'time-window assigned total counts each original session once');
  assert.match(await js(()=>document.querySelector('.forest-shared-total')?.textContent),/2 个跨线项目/u,'shared counter counts projects, not branches or sessions');
  await assertTriangle('portfolio');await forestShot('topology-portfolio');await forestShot('shared-projects-wide');
  await openProject(secondId);assert.deepEqual(Object.fromEntries((await displayedRows()).map(r=>[r.title,r.tracks])),
    {'开发签到模块':'software','会议日程':'life'},'separate single-track sessions jointly support cross-track project');
  await forestShot('shared-projects-evidence');
  await click('.forest-sessions header button');await poll(async()=>!await is('[data-forest-session]'),'close evidence');
  await selectProject(community);await poll(async()=>await fCount()===2,'two recent sessions');
  await js(()=>[...document.querySelectorAll('.forest-ranges button')].find(b=>b.textContent.trim()==='15 天').click());
  await selectProject(community);await poll(async()=>await fCount()===3,'older evidence visible at 15 days');
  await assertProject(community,threeTracks);
  await js(()=>[...document.querySelectorAll('.forest-ranges button')].find(b=>b.textContent.trim()==='5 天').click());
  await selectProject(null);await poll(async()=>await fCount()===33,'return to 5 days removes older evidence');
  await assertProject(community,twoTracks);
  await size(400,860);await assertTriangle('400px shared projects');
  await assertProject(tide,threeTracks);await assertProject(community,twoTracks);
  assert.ok(await js(()=>document.documentElement.scrollWidth<=innerWidth+1),'shared project labels do not widen document');
  await forestShot('shared-projects-narrow');
  await click('button[data-node-kind="overflow"]');
  const folded='[aria-label="在图中单独查看折叠的项目"]';
  await poll(()=>is(folded),'dense groups let users focus one constituent project');
  const focusedId=await js(s=>{const select=document.querySelector(s),id=select.options[1].value;select.value=id;
    select.dispatchEvent(new Event('change',{bubbles:true}));return id;},folded);
  await poll(()=>js(id=>{const nodes=document.querySelectorAll('button[data-topology-project]');return nodes.length===1&&nodes[0].dataset.topologyProject===id;},focusedId),'focus restores the exact canonical project');
  await selectProject(null);await poll(async()=>await fCount()===33,'restore portfolio after inspecting folded project');
  await size(1380,850);await assertTriangle('shared portfolio resized');
  await js(()=>{const el=document.querySelector('[data-forest-stage]');el.focus({preventScroll:true});
    for(let i=0;i<3;i++)el.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));});
  await poll(()=>js(()=>Number(document.querySelector('[data-forest-stage]').dataset.yaw)>.2),'portfolio rotated');
  await forestShot('topology-portfolio-rotated');
  assert.deepEqual(pageErrors,[]);console.log('Forest and river verification: 5/15/50d, exact continuation from both, pointer/keyboard, zoom/fit, dense sessions, persisted line corrections, 400px:',b);
  win.webContents.debugger.detach();app.quit();
}

if(process.versions.electron){
  child().catch(async err=>{console.error(err?.stack||err);const {app}=await import('electron');app.exit(1);});
}else{
  const {test}=await import('node:test'),{default:bin}=await import('electron');
  test('native topology and river: shared project identity and edges, per-session evidence, continuation, windows, narrow, camera and dense selections', {skip:process.platform!=='win32'},()=>{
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
    for(const s of ['river-with-steward','river-wide','river-narrow','river-narrow-with-steward','topology-wide','topology-rotated','topology-narrow','topology-portfolio','topology-portfolio-rotated','topology-cross-track','shared-projects-wide','shared-projects-evidence','shared-projects-narrow'])assert.equal(readFileSync(join(base,s+'.png')).readUInt32BE(0),0x89504e47);
    console.log(r.stdout.trim(),'\nRiver screenshots:',base);
  });
}
