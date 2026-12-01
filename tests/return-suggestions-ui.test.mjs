import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync } from 'node:fs';
import { dirname,join,win32 } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';

const here=fileURLToPath(import.meta.url),root=dirname(dirname(here));
const section='[data-testid="return-suggestions"]',card=section+' [data-return-card]',limit=section+' [data-testid="return-limit"]';
const providers=['codex','antigravity','dsh','grokbot','claude'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function child(){
  const {app}=await import('electron');
  const base=realpathSync(process.env.ALL_RETURN_FIXTURE),home=join(base,'home'),again=process.env.ALL_RETURN_PHASE==='reopen';
  assert.equal(home,process.env.USERPROFILE);assert.equal(home,process.env.HOME);
  const {configureDesktop,startDesktop}=await import(pathToFileURL(join(base,'preview','dist','desktop','main','desktop.mjs')).href);
  configureDesktop(join(base,'work'));
  const fixtures=providers.map(provider=>({provider,profile:'synthetic',root:join(base,'source-'+provider)}));
  for(const x of fixtures)mkdirSync(x.root,{recursive:true});
  const configs=again?[...fixtures]:[],calls=[],roots={programFiles:'C:\\SyntheticProgramFiles',windows:'C:\\SyntheticWindows'};
  const {win,db}=await startDesktop({show:false,sources:configs,policyHome:home,shortcutPort:{register:()=>true,unregister:()=>{}},
    stewardModels:{options:[],defaultModel:null},stewardEngine:async()=>{throw Error('suggestions must not call a model');},
    launchPorts:{roots,desktopHome:fixtures[0].root,directoryExists:()=>true,
      discover:async()=>({codex:win32.join(roots.programFiles,'WindowsApps','OpenAI.Codex_1.2.3.4_x64__2p2nqsd0c76g0','app','resources','codex.exe'),
        terminal:win32.join(roots.programFiles,'WindowsApps','Microsoft.WindowsTerminal_1.2.3.4_x64__8wekyb3d8bbwe','wt.exe'),
        powershell:win32.join(roots.windows,'System32','WindowsPowerShell','v1.0','powershell.exe')}),
      openDesktop:async id=>{calls.push(id);return true;},openTerminal:async()=>{throw Error('unexpected terminal');}}});
  win.webContents.setBackgroundThrottling(false);win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setSkipTaskbar(true);win.showInactive();
  const errors=[];win.webContents.on('render-process-gone',(_e,info)=>errors.push(info.reason));
  const js=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')');
  const poll=async(fn,label)=>{let last;for(let i=0;i<115;i++){try{last=await fn();if(last)return last;}catch(e){last=String(e);}await wait(55);}
    throw Error(label+' timed out ('+String(last)+') '+await js(()=>document.body.innerText.slice(0,1600)));};
  const visible=s=>js(s=>!!document.querySelector(s)?.getClientRects().length,s);
  const count=()=>js(s=>document.querySelectorAll(s).length,card);
  const value=()=>js(s=>document.querySelector(s)?.value,limit);
  const reload=()=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('load took too long')),8500);
    win.webContents.once('did-finish-load',()=>{clearTimeout(timer);resolve();});win.webContents.reload();});
  const choose=async n=>{await js((s,n)=>{const el=document.querySelector(s);el.value=String(n);el.dispatchEvent(new Event('change',{bubbles:true}));},limit,n);
    await poll(async()=>Number(await value())===n&&!(await js(s=>document.querySelector(s)?.disabled,limit)),'saved limit '+n);};
  const click=s=>js(s=>{const el=document.querySelector(s);if(!el||el.disabled)throw Error('missing/disabled '+s);el.click();},s);
  const size=async(w,h)=>{win.setContentSize(w,h);await poll(()=>js(w=>Math.abs(innerWidth-w)<=1,w),'viewport '+w);};
  const shot=async(name,rect)=>{await wait(140);const img=await win.webContents.capturePage(rect);assert.ok(!img.isEmpty());
    const b=img.toPNG();assert.ok(b.length>8500);writeFileSync(join(base,name+'.png'),b);};

  await poll(()=>visible(limit),'recommendations on default home');
  if(again){
    await poll(async()=>await value()==='5','a fresh Electron process restored the saved preference');
    console.log('Restored configured limit after full application restart.');assert.deepEqual(calls,[]);app.quit();return;
  }
  await poll(async()=>await value()==='3'&&await visible('[data-testid="return-empty"]'),'no fake suggestions on first launch');
  assert.equal(await count(),0);
  const now=Date.now(),fresh=new Date(now).toISOString();
  for(const c of fixtures){configs.push(c);db.prepare('INSERT INTO index_source VALUES (?,?,?,?,?,?,?,?,1)').run(
    c.provider,'synthetic','synthetic','ready','local-log-files',90,'{}','[]');}
  db.prepare('INSERT OR REPLACE INTO index_scan VALUES(1,?,0,0)').run(now);
  const insert=db.prepare('INSERT INTO session_directory(origin,profile,native_id,configured_profile,title,cwd,updated_at,visibility,resume_kind,last_seen) VALUES (?,?,?,?,?,?,?,?,?,90)');
  const add=(provider,project,title,ago)=>{const id=randomUUID();insert.run(provider,'synthetic',id,'synthetic',title,join(base,'projects',project),
    ago?new Date(now-ago*60_000).toISOString():fresh,'local-log',provider==='codex'?'codex-thread':'reference-only');return id;};
  const first=add('codex','潮汐工坊','潮汐工坊 · 完成潮位曲线组件',8);
  await reload();await poll(async()=>await count()===1&&await value()==='3','one eligible session is not padded to three');
  const firstCard=card+'[data-return-card="'+first+'"]';
  assert.ok(await visible(firstCard));assert.ok((await js(s=>document.querySelector(s+' .return-reason')?.textContent.trim(),firstCard))?.length>1);
  await click(firstCard+' [data-testid="return-continue"]');await poll(()=>calls.length===1,'one click forwarded to native launcher');
  assert.deepEqual(calls,[first]);
  add('antigravity','山径地图','山径地图 · 调整海拔标注',42); add('dsh','岸边书店','岸边书店 · 调试预订页面',65);
  add('grokbot','展览手册','展览手册 · 确认开放日程',94);add('claude','色彩实验','色彩实验 · 自我反思记录',167);
  await size(1390,855);await reload();await poll(async()=>await count()===3&&await value()==='3','three default suggestions');
  assert.ok(await visible('#steward-dock'));assert.ok(await visible('[data-forest-stage]'));
  assert.match(await js(s=>document.querySelector(s+' .return-reason')?.textContent??'',firstCard),/最近.*(?:继续|回到|打开)/u,
    'actual request, not merely viewing the home, influences the return reason');
  assert.ok(await js(s=>!!(document.querySelector(s).compareDocumentPosition(document.querySelector('[data-forest-stage]'))&Node.DOCUMENT_POSITION_FOLLOWING),section));
  assert.ok(await js(s=>[...document.querySelectorAll(s)].every(e=>e.querySelector('.return-reason')?.textContent.trim()),card));
  await shot('suggestions-with-steward');await click('[aria-label="收起总管"]');await poll(async()=>!await visible('#steward-dock'),'collapsed steward');
  await shot('suggestions-wide');
  const crop=await js(s=>{const r=document.querySelector(s).getBoundingClientRect(),x=Math.max(0,Math.floor(r.left)-3),y=Math.max(0,Math.floor(r.top)-3);
    return{x,y,width:Math.min(innerWidth,Math.ceil(r.right)+3)-x,height:Math.min(innerHeight,Math.ceil(r.bottom)+3)-y};},section);
  assert.ok(crop.width>225&&crop.height>55,'suggestions on screen without scrolling');await shot('suggestions-region',crop);
  await choose(1);await poll(async()=>await count()===1,'limit one reduces the count');
  await choose(10);await poll(async()=>await count()===5,'maximum never fills with fake rows');
  await choose(5);await poll(async()=>await count()===5,'limit five');await reload();
  await poll(async()=>await count()===5&&await value()==='5','saved after reload');
  await click('[data-testid="flow-view-list"]');await poll(async()=>await visible(section)&&await count()===5,'recommendations remain in list view');
  await click('[data-testid="flow-view-river"]');await size(400,790);
  await poll(async()=>await visible(limit)&&await count()===5,'narrow recommendations');
  const fit=()=>js(s=>{const e=document.querySelector(s),box=e.getBoundingClientRect();return {w:innerWidth,doc:document.documentElement.scrollWidth,
    sectionWidth:Math.round(box.width),inner:e.clientWidth,scroll:e.scrollWidth};},section);
  let bounds=await fit();assert.ok(bounds.doc<=bounds.w+1&&bounds.sectionWidth>200&&bounds.scroll<=bounds.inner+1,JSON.stringify(bounds));await shot('suggestions-narrow');
  await click('.steward-entry');await poll(()=>visible('#steward-dock'),'narrow steward opens');
  bounds=await fit();assert.ok(bounds.doc<=bounds.w+1&&bounds.sectionWidth>200,JSON.stringify(bounds));
  await click('[aria-label="收起总管"]');
  // Revoke underneath an already rendered card. An old UI click cannot use the launcher.
  const before=calls.length;db.prepare("UPDATE index_source SET enabled=0 WHERE provider='codex'").run();
  await click(firstCard+' [data-testid="return-continue"]');await wait(200);assert.equal(calls.length,before,'revoked native ID never launched');
  await reload();await poll(async()=>await value()==='5'&&await count()===4&&!await visible(firstCard),'revoked title removed');
  assert.deepEqual(errors,[]);console.log('Default 3; persisted 1/5/10 selections; 0/1/5 real entries; exact Codex ID; expired access denied. Narrow layout:',bounds);
  app.quit();
}

if(process.versions.electron){
  child().catch(async e=>{console.error(e?.stack??String(e));const {app}=await import('electron');app.exit(1);});
}else{
  const {test}=await import('node:test'),{default:bin}=await import('electron');
  test('Electron home: explainable return suggestions, exact resume, local count across restart, revocation, narrow and steward layouts',
    {skip:process.platform!=='win32',timeout:95000},()=>{
    const parent=join(root,'.local','qa');mkdirSync(parent,{recursive:true});
    const base=mkdtempSync(join(realpathSync(parent),'return-')),home=join(base,'home'),preview=join(base,'preview');
    const roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local'),temp=join(base,'tmp');
    for(const d of [roaming,local,temp])mkdirSync(d,{recursive:true});
    cpSync(join(root,'dist'),join(preview,'dist'),{recursive:true});
    const originals=join(parent,'provider-mark-preview','renderer','provider-marks'),out=join(preview,'dist','renderer','provider-marks');
    for(const p of providers){const f=join(originals,p+'.png');if(existsSync(f)){mkdirSync(out,{recursive:true});cpSync(f,join(out,p+'.png'));}}
    writeFileSync(join(preview,'package.json'),JSON.stringify({type:'module'}));
    for(const phase of ['first','reopen']){
      const run=spawnSync(bin,[here],{cwd:root,encoding:'utf8',windowsHide:true,timeout:42000,
        env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
          HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:temp,TEMP:temp,ALL_RETURN_FIXTURE:base,ALL_RETURN_PHASE:phase}});
      assert.ifError(run.error);assert.equal(run.status,0,[run.stdout,run.stderr].join('\n'));console.log(run.stdout.trim());
    }
    for(const s of ['suggestions-with-steward','suggestions-wide','suggestions-narrow','suggestions-region'])assert.equal(readFileSync(join(base,s+'.png')).readUInt32BE(0),0x89504e47);
    console.log('Return suggestion screenshots:',base);
  });
}
