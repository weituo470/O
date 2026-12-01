// Real renderer + production source scanners, entirely synthetic roots. Do not
// drive the OS keyboard, attach to an existing O, or launch any external tool.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(import.meta.url),repo=dirname(dirname(file));
const pinned='准备本周演示';
async function probe(){
  const {app}=await import('electron');
  const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
  const base=process.env.O_HAND_RECENTS_QA;
  configureDesktop(join(base,'workspace'));
  const ag=join(base,'antigravity'),cl=join(base,'claude');
  for(const d of [ag,cl])mkdirSync(d,{recursive:true});
  const themes=['手绘地图','独立书架','屋顶花园','旅行手帐','星空日历','周末工坊','展览导览','城市散步'];
  const phases=['整理访谈要点','确认本轮范围','调整导航顺序','核对现场反馈','记录试用结果','修订演示流程','更新进度清单','复盘迭代'];
  const newest=Date.UTC(2026,10,30,7,24);
  const expected=Array.from({length:57},(_,i)=>({id:randomUUID(),title:themes[i%8]+' · '+phases[Math.floor(i/8)],
    ts:new Date(newest-i*3_840_000).toISOString(),provider:i%2?'claude':'antigravity'}));
  const d=new DatabaseSync(join(ag,'conversation_summaries.db'));d.exec('CREATE TABLE conversation_summaries(conversation_id,title,last_modified_time,nesting_depth,killed)');
  const add=d.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,0,0)');
  const reverse=[...expected].reverse();
  for(const row of reverse.filter(x=>x.provider==='antigravity'))add.run(row.id,row.title,row.ts);d.close();
  writeFileSync(join(cl,'conversations.json'),JSON.stringify(reverse.filter(x=>x.provider==='claude').map(x=>({uuid:x.id,name:x.title,updated_at:x.ts,chat_messages:[]}))));
  const port={register:()=>false,unregister(){}},urls=[];
  app.on('browser-window-created',(_,w)=>{w.setOpacity(0);w.setSkipTaskbar(true);w.setIgnoreMouseEvents(true);w.focus=()=>{};w.show=()=>{};w.webContents.setBackgroundThrottling(false);});
  const {win}=await startDesktop({show:false,sources:[{provider:'antigravity',root:ag,profile:'qa'},{provider:'claude',root:cl,profile:'qa'}],
    shortcutPort:port,stewardShortcutPort:port,launchPorts:{openClaudeWeb:async u=>{urls.push(u);}}});
  win.setContentSize(1120,850);win.showInactive();
  const call=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')');
  const wait=async(fn,why)=>{for(let n=0;n<120;n++){if(await fn())return;await new Promise(r=>setTimeout(r,60));}
    throw Error(why+' :: '+await call(()=>document.querySelector('.hand-page')?.innerText.slice(0,700)??document.body.innerText.slice(0,500)));};
  await wait(()=>call(async()=>{const s=await window.allDesktop.getWorkspaceStatus();return s.sessions===57&&!s.refreshing;}),'57 indexed originals in two sources');
  await call(async name=>{const [item]=await window.allDesktop.workItems({op:'create',fields:{name,intent:'',progress:'',tracks:['software']}});
    return window.allDesktop.workItems({op:'hand',id:item.id,enabled:true});},pinned);
  await call(()=>{if(document.querySelector('.steward-entry')?.getAttribute('aria-expanded')==='true')document.querySelector('.steward-entry').click();
    [...document.querySelectorAll('.app-nav button')].find(x=>x.textContent==='手边').click();});
  const input=async text=>call(s=>{const el=document.querySelector('#hand-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,s);el.dispatchEvent(new Event('input',{bubbles:true}));},text);
  const count=()=>call(()=>document.querySelectorAll('.hand-page [id^=hand-session-]').length);
  await wait(async()=>await count()===50,'50 recent sessions independent of pin');
  const rows=await call(()=>[...document.querySelectorAll('.hand-page [id^=hand-session-]')].map(b=>({
    title:b.querySelector('strong').textContent,ts:b.querySelector('time')?.dateTime,source:b.innerText})));
  assert.deepEqual(rows.map(r=>r.title),expected.slice(0,50).map(x=>x.title));
  assert.deepEqual(rows.map(r=>Date.parse(r.ts)),expected.slice(0,50).map(x=>Date.parse(x.ts)));
  for(let i=0;i<rows.length;i++)assert.match(rows[i].source,i%2?/Claude/:/Antigravity|反重力/);
  assert.equal(await call(name=>[...document.querySelectorAll('.hand-page .item-entry')].filter(x=>x.querySelector('strong')?.textContent===name).length,pinned),1);
  const shoot=async filename=>{
    await call(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const img=await win.webContents.capturePage();assert.ok(!img.isEmpty());const buf=img.toPNG();assert.ok(buf.length>22_000);
    writeFileSync(join(base,filename),buf);
  };
  await shoot('recent-first.png');
  const ensureInScroll=()=>call(()=>{const s=document.querySelector('.hand-result-scroll'),row=document.querySelector('#hand-session-49');
    if(!s||!row)return false;const r=row.getBoundingClientRect(),v=s.getBoundingClientRect();
    return row.dataset.highlighted==='true'&&s.scrollTop>0&&r.top>=v.top-2&&r.bottom<=v.bottom+2;});
  const key=async k=>call(async key=>{const el=document.getElementById('hand-search');
    el.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key}));await new Promise(r=>requestAnimationFrame(r));},k);
  for(let i=0;i<50;i++)await key('ArrowDown');
  await wait(ensureInScroll,'keyboard highlights the 50th original and scrolls it into the viewport');
  await shoot('recent-50th.png');
  await key('Enter');
  await wait(()=>urls.length===1,'Enter opens the selected synthetic Claude ID');
  assert.equal(urls[0],'https://claude.ai/chat/'+expected[49].id);
  // Rank 57 is outside the initial 50. Searching must not filter the 50 already on screen.
  await input(expected[56].title);
  await wait(async()=>await count()===1,'global search reaches the older indexed session');
  assert.equal(await call(()=>document.querySelector('#hand-session-0 strong')?.textContent),expected[56].title);
  await input('');
  await wait(async()=>await count()===50,'clearing the query restores the default list');
  assert.equal(await call(()=>document.querySelector('#hand-session-0 strong')?.textContent),expected[0].title);
  assert.equal(await call(()=>document.querySelector('.hand-result-scroll').scrollTop),0);
  app.quit();
}
if(process.versions.electron){
  const {app}=await import('electron');void probe().catch(e=>{console.error(e);app.exit(1);});
}else{
  const {test}=await import('node:test');
  test('hand: 57 cross-tool originals -> 50 ordered rows plus pin; key scrolls to #50, opens its exact ID, and search reaches #57', {skip:process.platform!=='win32'},()=>{
    const qa=join(repo,'.local','qa');mkdirSync(qa,{recursive:true});const base=mkdtempSync(join(qa,'hand-recents-'));
    const home=join(base,'home'),roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
    for(const dir of [local,roaming])mkdirSync(dir,{recursive:true});
    const run=spawnSync(join(repo,'node_modules','electron','dist','electron.exe'),[file],{cwd:repo,windowsHide:true,encoding:'utf8',timeout:45000,
      env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,HOME:home,USERPROFILE:home,TMP:base,TEMP:base,APPDATA:roaming,LOCALAPPDATA:local,O_HAND_RECENTS_QA:base}});
    assert.ifError(run.error);assert.equal(run.status,0,run.stderr||run.stdout);
    for(const name of ['recent-first.png','recent-50th.png'])assert.equal(readFileSync(join(base,name)).readUInt32BE(0),0x89504e47);
    console.log('O hand recent session screenshots:',base);
  });
}
