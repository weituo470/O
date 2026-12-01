// Test a newly built or extracted executable without attaching to a user's app.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [exe, ...rest] = process.argv.slice(2);
if(!exe || rest.length) throw Error('Usage: node scripts/smoke-beta.mjs <packaged-executable>');
const binary = resolve(exe);
const timeout = 20000;
async function wait(get, desc, child){
  const start=Date.now();
  while(Date.now()-start<timeout){
    if(child.exitCode!==null)throw Error(`Candidate exited before ${desc} (code ${child.exitCode})`);
    const result=await get();if(result)return result;
    await delay(100);
  }
  throw Error('Timed out: '+desc);
}
async function smoke(demo){
  const folder=mkdtempSync(join(tmpdir(),'o-beta-smoke-'));
  const home=join(folder,'home'),data=join(folder,'data');
  for(const f of ['Roaming','Local','Library'])mkdirSync(join(home,f),{recursive:true});
  const child=spawn(binary,['--background','--remote-debugging-port=0',...(demo?['--demo']:[])],{
    cwd:dirname(binary),windowsHide:true,stdio:['ignore','pipe','pipe'],
    env:{PATH:process.env.PATH,windir:process.env.windir,SystemRoot:process.env.SystemRoot,COMSPEC:process.env.COMSPEC,
      HOME:home,USERPROFILE:home,APPDATA:join(home,'Roaming'),LOCALAPPDATA:join(home,'Local'),
      TMP:folder,TEMP:folder,TMPDIR:folder,ALL_DATA_DIR:data},
  });
  const exited=once(child,'exit');
  let stderr='';
  child.stderr.setEncoding('utf8').on('data',chunk=>{stderr=(stderr+chunk).slice(-2000);});
  child.stdout.resume();
  let ws;
  try{
    const target=await wait(async()=>{
      try{
        const port=readFileSync(join(data,'DevToolsActivePort'),'utf8').split(/\r?\n/)[0];
        assert.match(port,/^\d+$/);
        const pages=await fetch(`http://127.0.0.1:${port}/json/list`,{signal:AbortSignal.timeout(1500)}).then(r=>r.json());
        return pages.find(x=>x.type==='page'&&x.url.startsWith('file:'));
      }catch{return null;}
    },'isolated packaged renderer',child);
    const endpoint=new URL(target.webSocketDebuggerUrl);
    assert.equal(endpoint.hostname,'127.0.0.1');
    ws=new WebSocket(endpoint);
    await Promise.race([once(ws,'open'),once(ws,'error').then(()=>{throw Error('Could not attach to candidate');}),delay(4000).then(()=>{throw Error('Debug connection timeout');})]);
    let n=0;
    const js=expression=>new Promise((resolve,reject)=>{
      const id=++n;
      const finish=()=>{clearTimeout(timer);ws.removeEventListener('message',listener);};
      const timer=setTimeout(()=>{finish();reject(Error('Isolated renderer did not answer'));},4500);timer.unref();
      const listener=event=>{
        const r=JSON.parse(event.data);
        if(r.id!==id)return;
        finish();
        if(r.error||r.result.exceptionDetails)reject(Error(r.result?.exceptionDetails?.exception?.description??'Renderer evaluation failed'));
        else resolve(r.result.result.value);
      };
      ws.addEventListener('message',listener);
      ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
    });
    await wait(()=>js("!!document.querySelector('[data-testid=flow-page]') && !!window.allDesktop"),'workspace',child);
    if(demo)await wait(()=>js('window.allDesktop.getWorkspaceStatus().then(s=>s.fixture && s.sessions===8)'),'8 synthetic sessions',child);
    const status=await js('window.allDesktop.getWorkspaceStatus()');
    assert.equal(status.fixture,demo);
    assert.equal(status.sources,demo?3:0);
    assert.equal(status.sessions,demo?8:0);
    if(demo){
      const found=await js("window.allDesktop.searchTitles('潮汐笔记')");
      assert.match(JSON.stringify(found),/潮汐笔记/);
    }else{
      assert.equal(status.demoAvailable,true,'packaged first run offers a separate demo workspace');
      // The shipping app, with no accounts, model or sources configured: no
      // provider access or login prompt is needed to resolve either intent.
      for(const [question,term] of [
        ['我想知道我的纸桥工坊的开发最新进度是哪个在负责','纸桥工坊'],
        ['我有一个星图册的项目你帮我找找，最新的会话在哪','星图册'],
      ]){
        const receipt=await js('window.allDesktop.steward({op:"send",text:'+JSON.stringify(question)+'})');
        const answer=receipt.messages.at(-1);
        assert.equal(answer.origin?.kind,'local');assert.ok(answer.text.includes('「'+term+'」'));
        assert.equal(answer.suggestion??null,null,'no fabricated locator on first run');
      }
      await wait(()=>js("document.querySelector('.steward-model-trigger')?.disabled===false"),'API entry',child);
      await js("document.querySelector('.steward-model-trigger').click(); true");
      await wait(()=>js("!!document.querySelector('#steward-api-settings')"),'API settings',child);
      const [providerKeys,password]=await js(`(() => {
        const panel=document.querySelector('#steward-api-settings');
        [...panel.querySelectorAll('button')].find(b=>b.textContent.trim()==='添加连接')?.click();
        return new Promise(resolve=>setTimeout(()=>resolve([
          [...panel.querySelectorAll('#steward-api-provider option')].map(o=>o.value),
          panel.querySelector('#steward-api-key')?.type]),80));
      })()`);
      assert.deepEqual(new Set(providerKeys),new Set(['deepseek','openai-compatible','anthropic']));
      assert.equal(password,'password');
    }
    void js("window.allDesktop.hand({op:'quit'})").catch(()=>{});
    const code=await Promise.race([exited.then(([code])=>code),delay(5000).then(()=>null)]);
    assert.equal(code,0,'should quit normally');
    console.log(`${process.platform}: ${demo?'8 demo sessions, search':'0 sources by default, demo entry, 3 provider forms, masked input'}; clean exit`);
  }catch(error){
    throw Error(String(error)+'\n'+stderr);
  }finally{
    ws?.close();
    if(child.exitCode===null && child.signalCode===null)child.kill();
  }
}
await smoke(false);
await smoke(true);
