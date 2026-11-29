import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const question='工作交接简报',label='溪谷隔离样例',proof='第一版只通过本地样例';
if(!process.versions.electron){
  const {test}=await import('node:test');
  test('isolated Electron: regular composer → local briefing with no API key, then reopen and close item',{skip:process.platform!=='win32'},async()=>{
    const {default:electron}=await import('electron'),qa=fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(qa,{recursive:true});
    const root=mkdtempSync(join(qa,'handoff-')),home=join(root,'home'),roaming=join(home,'Roaming'),local=join(home,'Local');
    for(const d of [roaming,local])mkdirSync(d,{recursive:true});
    for(const phase of ['first','reopen']){
      const res=spawnSync(electron,[fileURLToPath(import.meta.url)],{encoding:'utf8',timeout:30000,windowsHide:true,
        env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
          HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:root,TEMP:root,O_HANDOFF_QA:root,O_HANDOFF_PHASE:phase}});
      assert.equal(res.status,0,[res.error,res.stderr,res.stdout].filter(Boolean).join('\n'));
    }
  });
}else{
  const {app}=await import('electron');
  async function run(){
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    configureDesktop(join(process.env.O_HANDOFF_QA,'workspace'));
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
    const shortcut={register:()=>false,unregister(){}};
    let network=0,engine=0;
    const {win}=await startDesktop({show:false,sources:[],shortcutPort:shortcut,stewardShortcutPort:shortcut,
      stewardModels:{options:[],defaultModel:null,catalogNote:'offline fixture'},
      stewardApiFetch:async()=>{network++;throw Error('unexpected request');},stewardEngine:async()=>{engine++;throw Error('unexpected model');}});
    const js=s=>win.webContents.executeJavaScript(s);
    async function wait(f,why){for(let n=0;n<100;n++){if(await f())return;await new Promise(r=>setTimeout(r,40));}throw Error(why);}
    await wait(()=>js("!!document.querySelector('.steward-footer textarea')"),'composer mounted');
    const call=(m,c)=>js('window.allDesktop.'+m+'('+JSON.stringify(c)+')');
    const state=()=>call('steward',{op:'state'});
    if(process.env.O_HANDOFF_PHASE==='first'){
      await js(`(()=>{const t=document.querySelector('.steward-footer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'不要发送这段草稿');t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await wait(()=>js("!![...document.querySelectorAll('.steward-options button')].find(b=>b.textContent.includes('本机简报')&&!b.disabled)"),'local reports available');
      await js("[...document.querySelectorAll('.steward-options button')].find(b=>b.textContent.includes('本机简报')).click()");
      await js("[...document.querySelectorAll('.steward-report-choices button')].find(b=>b.textContent==='观察范围').click()");
      await wait(async()=>(await state()).messages.at(-1)?.text.includes('尚未接入会话来源'),'local coverage reply');
      assert.equal(await js("document.querySelector('.steward-footer textarea').value"),'不要发送这段草稿');
      assert.ok(!(await state()).messages.some(m=>m.text.includes('不要发送这段草稿')));
      await assert.rejects(call('steward',{op:'local-report',report:'scope',attachments:[]}));
      await assert.rejects(call('steward',{op:'local-report',report:'run-shell'}));
    }
    async function send(){
      const n=(await state()).messages.length;
      await js(`(()=>{const t=document.querySelector('.steward-footer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(question)});t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await wait(()=>js("document.querySelector('.steward-footer button[type=submit]')?.disabled===false"),'send enabled');
      await js("document.querySelector('.steward-footer button[type=submit]').click()");
      await wait(async()=>(await state()).messages.length===n+2,'local answer committed');
      const last=(await state()).messages.at(-1);assert.equal(last.origin.kind,'local');
      await wait(()=>js("document.querySelector('.steward-message.assistant:last-child p')?.textContent").then(t=>t?.includes(last.text.split('\n')[0])),'answer rendered');
      return last.text;
    }
    if(process.env.O_HANDOFF_PHASE==='first'){
      const before=(await state()).messages.length;
      await assert.rejects(call('steward',{op:'send',text:question,attachments:[{kind:'text',name:'private.txt',text:'SYNTHETIC-LOCAL-ONLY'}]}),/不发送附件/);
      assert.equal((await state()).messages.length,before);
      await call('workItems',{op:'create',fields:{name:label,intent:'验证本地交接',progress:proof,nextStep:'两位好友试用',blocker:'等待测试邀请',tracks:['software']}});
      const first=await send();for(const term of [proof,'两位好友试用','等待测试邀请'])assert.ok(first.includes(term));
    }else{
      const again=await send();for(const term of [proof,'两位好友试用','等待测试邀请'])assert.ok(again.includes(term));
      const [it]=await call('workItems',{op:'list',query:label,track:null,onlyAtHand:false});
      await call('workItems',{op:'closed',id:it.id,enabled:true});
      assert.match(await send(),/没有未关闭/);
    }
    assert.equal(network,0);assert.equal(engine,0);app.quit();
  }
  void run().catch(e=>{console.error(e);app.exit(1);});
}
