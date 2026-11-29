import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import electron from 'electron';
const root=fileURLToPath(new URL('../',import.meta.url));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(f,description){
  for(let i=0;i<160;i++){try{const v=await f();if(v)return v;}catch{}await sleep(55);}
  throw Error('Could not observe: '+description);
}
test('Electron standalone draft is offline, tests both modalities and disables known text-only vision', {timeout:25000},async t=>{
 const parent=join(root,'.local','qa');mkdirSync(parent,{recursive:true});
 const base=mkdtempSync(join(realpathSync(parent),'o-plan-probe-'));
 const child=spawn(electron,[join(root,'scripts','plan-probe','main.mjs'),'--fixture','--remote-debugging-port=0'],{
    env:{...process.env,O_PLAN_PROBE_QA_ROOT:base},windowsHide:true,stdio:'ignore'});
 t.after(()=>{if(child.exitCode===null)child.kill();});
 const url=await wait(async()=>{
   const port=readFileSync(join(base,'DevToolsActivePort'),'utf8').split(/\r?\n/u)[0];
   assert.match(port,/^\d{1,5}$/u);
   const targets=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(600)}).then(r=>r.json());
   return targets.find(x=>x.type==='page'&&x.url.endsWith('/plan-probe/index.html'))?.webSocketDebuggerUrl;
 },'fixture app debugger');
 assert.match(url,/^ws:\/\/127\.0\.0\.1:\d+\//u);
 const ws=new WebSocket(url);t.after(()=>ws.close());
 await new Promise((res,rej)=>{ws.addEventListener('open',res,{once:true});ws.addEventListener('error',rej,{once:true});});
 let id=0;
 const call=(method,params)=>new Promise((res,rej)=>{
   const n=++id,f=e=>{const p=JSON.parse(e.data);if(p.id!==n)return;clearTimeout(timer);ws.removeEventListener('message',f);p.error?rej(Error(p.error.message)):res(p.result);};
   const timer=setTimeout(()=>{ws.removeEventListener('message',f);rej(Error(method+' timed out'));},4000);
   ws.addEventListener('message',f);ws.send(JSON.stringify({id:n,method,params}));
 });
 const evalJS=async(expression)=>{const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error('renderer evaluation failed');return result.result.value;};
 await wait(()=>evalJS("document.querySelector('#mode')?.textContent.includes('离线示例')"),'offline label');
 assert.equal(await evalJS("typeof require === 'undefined' && typeof process === 'undefined'"),true);
 assert.equal(await evalJS("document.querySelector('#image').disabled"),true);
 await evalJS("document.querySelector('#connect').click()");
 await wait(()=>evalJS("document.querySelector('#connection').textContent.includes('示例账号')"),'fixture profile');
 assert.equal(await evalJS("document.querySelector('#models').options.length"),2);
 await evalJS("document.querySelector('#text').click()");
 await wait(()=>evalJS("document.querySelector('#reply').textContent==='O-TEST-333221'"),'text verification');
 await evalJS("document.querySelector('#image').click()");
 await wait(()=>evalJS("document.querySelector('#reply').textContent==='BLUE'"),'image verification');
 const shot=await call('Page.captureScreenshot',{format:'png',fromSurface:true});const png=Buffer.from(shot.data,'base64');
 assert.equal(png.readUInt32BE(0),0x89504e47);writeFileSync(join(base,'verified-flow.png'),png);
 await evalJS("const s=document.querySelector('#models');s.value='example-text';s.dispatchEvent(new Event('change'));");
 assert.equal(await evalJS("document.querySelector('#image').disabled && !document.querySelector('#text').disabled"),true);
 await evalJS("document.querySelector('#disconnect').click()");
 await wait(()=>evalJS("document.querySelector('#connection').textContent==='尚未连接' && document.querySelector('#text').disabled"),'disconnected');
 console.log('Offline probe screenshot:',join(base,'verified-flow.png'));
});
