// Real, isolated Electron renderer, SQLite, native-shaped logs, scanner and Markdown mirror.
// Only the external application launch is replaced; this does not open any actual conversation.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const file=fileURLToPath(import.meta.url),repo=dirname(dirname(file));
const cTitle='周末工作坊 · 报名表导出',dTitle='街区地图 · 移动端布局';
const sleep=t=>new Promise(r=>setTimeout(r,t));
const put=(p,rows)=>{mkdirSync(dirname(p),{recursive:true});writeFileSync(p,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');};
async function run(){
  const {app}=await import('electron'),{configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
  const base=process.env.O_LOOP_UI_QA,desk=join(base,'Desktop'),cx=join(base,'codex'),ds=join(base,'dsh'),cl=join(base,'claude');
  const c=randomUUID(),d=randomUUID(),time='2026-11-30T06:15:00.000Z',ms=Date.parse(time);
  const req='帮我修复报名表的导出按钮。',reply='已修复导出按钮。请在桌面验证结果。';
  configureDesktop(join(base,'workspace'));mkdirSync(join(desk,'未完成'),{recursive:true});
  put(join(cx,'sessions','2026','11','30','rollout-2026-11-30T06-15-00-'+c+'.jsonl'),[
    {type:'session_meta',payload:{id:c,source:'vscode',thread_source:'user',timestamp:time}},
    {type:'event_msg',timestamp:time,payload:{type:'user_message',message:req}},
    {type:'event_msg',timestamp:time,payload:{type:'task_complete',turn_id:'demo-c',last_agent_message:reply}}]);
  put(join(cx,'session_index.jsonl'),[{id:c,thread_name:cTitle,updated_at:time}]);
  const sub=randomUUID();put(join(cx,'sessions','2026','11','30','rollout-2026-11-30T07-15-00-'+sub+'.jsonl'),[
    {type:'session_meta',payload:{id:sub,source:'vscode',thread_source:'subagent',timestamp:time}},
    {type:'event_msg',timestamp:time,payload:{type:'user_message',message:req}},
    {type:'event_msg',timestamp:time,payload:{type:'task_complete',turn_id:'child',last_agent_message:reply}}]);
  const opaque={type:'user/message',time:ms-10,data:{role:'user',source:{kind:'user'},content:[{type:'image'}]}};
  const end=turn=>({type:'turn/end',time:ms+2,data:{turn,reason:{kind:'completed'}}});
  const gap=randomUUID();put(join(ds,'sessions','demo','session-'+gap,'session.v4.jsonl'),[
    {type:'session',version:4,id:'session-'+gap,createdAt:time},opaque,end(1)]);
  put(join(ds,'sessions','demo','session-'+d,'session.v4.jsonl'),[
    {type:'session',version:4,id:'session-'+d,createdAt:time},
    {type:'session/title',data:{title:dTitle},time:ms},opaque,end(1),
    {type:'user/message',time:ms,data:{turn:2,role:'user',source:{kind:'user'},content:[{type:'text',text:'帮我修复街区地图的页面布局。'}]}},
    {type:'assistant/message',time:ms+1,data:{turn:2,message:{role:'assistant',source:{kind:'model'},
      content:[{type:'text',text:'已完成页面布局，但还没完成无障碍适配。'}]}}},
    end(2)]);
  mkdirSync(cl,{recursive:true});writeFileSync(join(cl,'conversations.json'),'[]');
  const source=(provider,root)=>({provider,root,profile:'qa'}),port={register:()=>false,unregister(){}};
  const visited=[];let modelCalls=0;app.on('browser-window-created',(_,w)=>{w.setOpacity(0);w.setSkipTaskbar(true);
    w.setIgnoreMouseEvents(true);w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
  const {win}=await startDesktop({show:false,sources:[source('codex',cx),source('dsh',ds),source('claude',cl)],
    openLoopDesktop:desk,shortcutPort:port,stewardShortcutPort:port,launchPorts:{dsh:async(_s,target,action)=>{
      visited.push([target.nativeId,action]);return {outcome:'requested',reason:'dsh_requested'};}},
    stewardEngine:async()=>{modelCalls++;throw Error('unexpected model');},
    stewardApiFetch:async()=>{modelCalls++;throw Error('unexpected network');}});
  win.setContentSize(1030,930);win.showInactive();
  const js=s=>win.webContents.executeJavaScript(s);
  const state=()=>js("window.allDesktop.openLoops({op:'status'})");
  const wait=async(f,why)=>{for(let i=0;i<100;i++){if(await f())return;await sleep(65);}
    throw Error(why+' :: '+JSON.stringify(await state())+' :: '+await js("document.body.innerText.slice(-850)"));};
  const click=selector=>js('document.querySelector('+JSON.stringify(selector)+').click()');
  const shoot=async name=>{await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const image=await win.webContents.capturePage();assert.ok(!image.isEmpty());const png=image.toPNG();assert.ok(png.length>15000);writeFileSync(join(base,name+'.png'),png);};
  const input=text=>js(`(()=>{const t=document.querySelector('.steward-footer textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(text)});t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await wait(()=>js("window.allDesktop.getWorkspaceStatus().then(r=>r.sessions===4&&!r.refreshing)"),'four indexed session entries, of which two have viable evidence');
  await wait(()=>js("document.querySelector('.steward-loops-trigger')?.disabled===false"),'always-visible header entry');
  await click('.workspace-focus-toggle');await input('保留这段未发送草稿');await click('.steward-loops-trigger');
  await wait(()=>js("!!document.querySelector('.ol-primary')"),'consent screen without trigger-side effects');
  assert.equal((await state()).enabled,false);await click('.ol-nav button');
  assert.equal(await js("document.querySelector('.steward-footer textarea').value"),'保留这段未发送草稿');
  await input('我还有哪些未完成事项？');await click('.steward-footer button[type=submit]');
  await wait(()=>js("!!document.querySelector('.ol-primary')"),'plain-language local navigation opens same panel');
  await click('.ol-primary');
  await wait(()=>js("document.querySelectorAll('.ol-entry').length===2"),'real Codex and DSH candidates');
  const rows=(await state()).rows,verify=rows.find(x=>x.kind==='verify'),stalled=rows.find(x=>x.kind==='stalled');
  assert.equal(verify.title,cTitle);assert.equal(stalled.title,dTitle);
  await click('.ol-nav button');await wait(()=>js("document.querySelector('.steward-loops-trigger .ol-badge')?.textContent==='2'"),'badge visible while chatting');
  assert.equal(await js('window.allDesktop.openLoopCount()'),2);await click('.steward-loops-trigger');
  await wait(()=>js("document.querySelectorAll('.ol-entry').length===2"),'same queue when reopened');
  const find=(id,act)=>'.ol-entry[data-loop-id="'+id+'"] [data-loop-action="'+act+'"]';
  await shoot('O-未完成-总管面板');
  await click('.ol-coverage summary');assert.match(await js("document.querySelector('.ol-coverage').innerText"),/Claude 桌面版[\s\S]*不支持正文核对/);
  const coverage=await js("Array.from(document.querySelectorAll('.ol-coverage li')).map(e=>e.innerText.replace(/\\s+/g,' '))");
  assert.match(coverage.find(x=>x.startsWith('Codex')),/完整核对 1 · 主动排除 1/u);
  assert.match(coverage.find(x=>x.startsWith('DSH')),/完整核对 0 · 仅核对末段 1 · 证据不足 1/u);
  assert.equal(await js("document.querySelectorAll('.ol-entry .ol-tail').length"),1);assert.equal(stalled.extent,'tail');
  const index=join(desk,'未完成','O-未闭环索引.md');assert.ok(readFileSync(index,'utf8').includes(cTitle));
  assert.ok(readFileSync(index,'utf8').includes('仅核对可信末段'));
  await shoot('O-未完成-监测范围');
  await click(find(stalled.id,'locate'));
  await wait(()=>js("document.querySelector('.ol-receipt').innerText.includes('请求打开')"),'launch receipt');
  assert.deepEqual(visited,[[d,'open']]);assert.equal((await state()).total,2);
  await click(find(verify.id,'done'));await wait(()=>js("document.querySelectorAll('.ol-entry').length===1"),'manual verify');
  assert.ok(!readFileSync(index,'utf8').includes(cTitle));await click(find(stalled.id,'dismiss'));
  await wait(()=>js("document.querySelectorAll('.ol-entry').length===0"),'ignore exact candidate');
  assert.ok(!readFileSync(index,'utf8').includes(dTitle));await click('.ol-monitor button:first-of-type');
  await wait(()=>js("document.querySelector('.ol-monitor button:first-of-type')?.disabled===false"),'refresh finished');
  assert.equal((await state()).total,0);await click('.ol-monitor button:last-child');
  assert.equal((await state()).enabled,true);await click('.ol-opt-in button:first-of-type');
  await wait(()=>js("!!document.querySelector('.ol-primary')"),'pause requires explicit confirmation');
  assert.equal((await state()).enabled,false);assert.equal(await js('window.allDesktop.openLoopCount()'),0);
  assert.equal(await js("!!document.querySelector('.steward-loops-trigger .ol-badge')"),false);
  assert.equal(modelCalls,0);app.quit();
}
if(process.versions.electron){const {app}=await import('electron');void run().catch(e=>{console.error(e);app.exit(1);});}
else {const {test}=await import('node:test');
  test('O desktop: open loops by button or natural language, preserve draft, review real local candidates and mirror decisions',
    {skip:process.platform!=='win32'},()=>{
    const qa=join(repo,'.local','qa');mkdirSync(qa,{recursive:true});const base=mkdtempSync(join(qa,'open-loop-ui-'));
    const home=join(base,'home'),local=join(home,'AppData','Local'),roaming=join(home,'AppData','Roaming');
    for(const p of [local,roaming])mkdirSync(p,{recursive:true});
    const r=spawnSync(join(repo,'node_modules','electron','dist','electron.exe'),[file],{cwd:repo,windowsHide:true,encoding:'utf8',timeout:50000,
      env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,HOME:home,USERPROFILE:home,
        TMP:base,TEMP:base,APPDATA:roaming,LOCALAPPDATA:local,O_LOOP_UI_QA:base}});
    assert.ifError(r.error);assert.equal(r.status,0,r.stderr||r.stdout);
    for(const name of ['O-未完成-总管面板','O-未完成-监测范围']){const img=join(base,name+'.png');assert.equal(readFileSync(img).readUInt32BE(0),0x89504e47);console.log(img);}
  });
}
