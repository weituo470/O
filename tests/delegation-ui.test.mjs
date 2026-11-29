import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const here=fileURLToPath(import.meta.url);
const thread='b2809461-ec3c-427f-a8e2-df5afb949416';
const text='检查示例项目的 README，给出清单';
if(!process.versions.electron){
 const {test}=await import('node:test'),{default:bin}=await import('electron');
 test('Electron steward dispatch: typed draft, cancellation, explicit new session, receipt, manual handoff', {skip:process.platform!=='win32',timeout:45000},()=>{
   const parent=fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(parent,{recursive:true});
   const base=mkdtempSync(join(parent,'dispatch-')),home=join(base,'home'),local=join(home,'Local'),roaming=join(home,'Roaming');for(const p of [local,roaming])mkdirSync(p,{recursive:true});
   const result=spawnSync(bin,[here],{timeout:40000,windowsHide:true,encoding:'utf8',env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
      HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TEMP:base,TMP:base,ALL_DISPATCH_QA:base}});
   assert.ifError(result.error);assert.equal(result.status,0,[result.stdout,result.stderr].join('\n'));
   assert.equal(readFileSync(join(base,'dispatch.png')).readUInt32BE(0),0x89504e47);console.log('Dispatch screenshot:',join(base,'dispatch.png'));
 });
}else{
 const {app}=await import('electron');
 async function run(){
   const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
   const base=process.env.ALL_DISPATCH_QA,sessionRoot=join(base,'project');mkdirSync(sessionRoot);
   configureDesktop(join(base,'data'));
   let accept=false,modelCalls=0,picks=0,confirmed=0;const runs=[],clipboard=[];
   const {win}=await startDesktop({show:false,sources:[],policyHome:process.env.USERPROFILE,shortcutPort:{register:()=>false,unregister(){}},
    io:{writeClipboard:s=>clipboard.push(s)},stewardEngine:async()=>{modelCalls++;throw Error('Unexpected steward model call');},
    dispatchFixture:{pick:async()=>{picks++;return sessionRoot;},confirm:async(dir,prompt)=>{
     confirmed++;assert.equal(dir,sessionRoot);assert.equal(prompt,text);return accept;
    },async run(dir,prompt,cb){runs.push([dir,prompt]);cb(thread);}}});
   win.webContents.setBackgroundThrottling(false);win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setSkipTaskbar(true);win.showInactive();
   const js=(f,...a)=>win.webContents.executeJavaScript('('+f+')(...'+JSON.stringify(a)+')');
   const poll=async(f,name)=>{for(let i=0;i<200;i++){if(await f())return;await new Promise(r=>setTimeout(r,40));}throw Error('Timed out: '+name);};
   const byText=(x,s)=>js((x,s)=>{const b=[...document.querySelectorAll(s)].find(e=>!e.disabled&&e.textContent.trim()===x);if(!b)return false;b.click();return true;},x,s);
   const set=(s,v)=>js((s,v)=>{const x=document.querySelector(s);if(!x)return false;
     Object.getOwnPropertyDescriptor(Object.getPrototypeOf(x),'value').set.call(x,v);x.dispatchEvent(new Event(x.localName==='select'?'change':'input',{bubbles:true}));return true;},s,v);
   const body=needle=>js(needle=>document.querySelector('.dispatch-panel')?.innerText.includes(needle),needle);
   await poll(()=>js(()=>!!document.querySelector('.steward-footer textarea')),'global steward composer');
   await set('.steward-footer textarea','给 Codex 开个新会话：'+text);
   await poll(()=>byText('发送','.steward-footer button'),'send draft shortcut');
   await poll(()=>js(text=>document.querySelector('.dispatch-panel textarea')?.value===text,text),'editable draft');
   assert.equal(picks,0);assert.equal(runs.length,0);assert.equal(modelCalls,0);
   await poll(()=>byText('选择项目目录','.dispatch-panel button'),'folder picker');
   await poll(()=>byText('确认派给 Codex','.dispatch-panel button'),'confirm cancellation');
   await poll(()=>body('已取消，没有发送任务'),'cancel result');
   assert.equal(runs.length,0);
   accept=true;
   await poll(()=>byText('确认派给 Codex','.dispatch-panel button'),'confirm actual dispatch');
   await poll(()=>body('本轮已完成'),'completion receipt');
   assert.equal(confirmed,2);assert.deepEqual(runs,[[sessionRoot,text]]);
   await poll(()=>byText('复制会话 ID','.dispatch-panel button'),'copy native id');
   await poll(()=>clipboard[0]===thread,'copy receipt');
   await poll(()=>body('已复制原会话 ID'),'receipt notice');
   const image=await win.webContents.capturePage();assert.ok(!image.isEmpty());writeFileSync(join(base,'dispatch.png'),image.toPNG());
   await set('.dispatch-panel select','dsh');await set('.dispatch-panel textarea','仅手工转交');
   await poll(()=>byText('复制任务','.dispatch-panel button'),'manual-only route');
   await poll(()=>body('还没有发送'),'manual receipt');
   assert.deepEqual(clipboard,[thread,'仅手工转交']);assert.equal(runs.length,1);assert.equal(modelCalls,0);
 }
 run().then(()=>app.quit(),e=>{console.error(e?.stack??e);app.exit(1);});
}
