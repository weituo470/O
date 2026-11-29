import assert from 'node:assert/strict';
import {appendFileSync,mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const file=fileURLToPath(import.meta.url),nativeId='dsh-test-1';
if(!process.versions.electron){
  const {test}=await import('node:test');
  test('hidden Electron, actual worker refresh → passive rendered badge → acknowledge → new process no repeat',{skip:process.platform!=='win32'},async()=>{
    const {default:electron}=await import('electron'),qa=fileURLToPath(new URL('../.local/qa/',import.meta.url));
    mkdirSync(qa,{recursive:true});const root=mkdtempSync(join(qa,'handoff-badge-')),home=join(root,'home'),
      logs=join(root,'dsh','sessions','project','session-'+nativeId);
    for(const d of [logs,join(home,'Roaming'),join(home,'Local')])mkdirSync(d,{recursive:true});
    writeFileSync(join(logs,'session.v4.jsonl'),JSON.stringify({type:'session',version:4,id:'session-'+nativeId,
      cwd:'C:/demonstration',createdAt:Date.parse('2024-01-01T00:00:00Z')})+'\n');
    for(const phase of ['first','reopen']){
      const res=spawnSync(electron,[file],{encoding:'utf8',timeout:30000,windowsHide:true,
        env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
          HOME:home,USERPROFILE:home,APPDATA:join(home,'Roaming'),LOCALAPPDATA:join(home,'Local'),TMP:root,TEMP:root,
          O_BADGE_QA:root,O_BADGE_PHASE:phase}});
      assert.equal(res.status,0,[res.error,res.stdout,res.stderr].filter(Boolean).join('\n'));
    }
  });
}else{
  const {app}=await import('electron');
  async function run(){
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    const root=process.env.O_BADGE_QA,data=join(root,'workspace'),dsh=join(root,'dsh');
    configureDesktop(data);app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
    const port={register:()=>false,unregister(){}},sources=[{provider:'dsh',profile:'test',root:dsh}];
    const {win}=await startDesktop({show:false,sources,shortcutPort:port,stewardShortcutPort:port,
      stewardModels:{options:[],defaultModel:null,catalogNote:'offline fixture'}});
    const js=s=>win.webContents.executeJavaScript(s);
    const call=(m,v)=>js('window.allDesktop.'+m+'('+(v===undefined?'':JSON.stringify(v))+')');
    const wait=async(f,why)=>{for(let i=0;i<150;i++){if(await f())return;await new Promise(r=>setTimeout(r,40));}throw Error(why);};
    await call('refreshDirectory');await wait(()=>js("!!document.querySelector('.steward-options')"),'steward mounted');
    const badge=()=>js("!!document.querySelector('.steward-update-label')");
    const state=()=>call('steward',{op:'state'}),brief=()=>call('steward',{op:'local-report',report:'handoff'});
    assert.equal((await state()).handoffUpdated,false);
    if(process.env.O_BADGE_PHASE==='first'){
      const [item]=await call('workItems',{op:'create',fields:{name:'接续测试',intent:'',progress:'',tracks:['software']}});
      const ref={provider:'dsh',profile:'test',nativeId};
      await call('workItems',{op:'bind',id:item.id,session:ref});
      await call('workItems',{op:'takeover',id:item.id,session:ref});
      const r=await brief();assert.match(r.messages.at(-1).text,/指定的 DSH/);assert.equal(await badge(),false);
      const before=r.messages.length;
      appendFileSync(join(dsh,'sessions','project','session-'+nativeId,'session.v4.jsonl'),JSON.stringify({
        type:'session/title',seq:1,time:Date.parse('2024-01-02T00:00:00Z'),data:{title:'隔离新活动'}})+'\n');
      await call('refreshDirectory');
      await wait(badge,'index worker commit did not notify rendered steward');
      assert.equal((await state()).messages.length,before,'silent notification must not send a chat');
      assert.equal((await state()).handoffUpdated,true);
      await brief();await wait(async()=>!await badge(),'acknowledged badge still present');
    }else{assert.equal(await badge(),false);assert.ok((await state()).messages.at(-1).text.includes('指定的 DSH'));}
    app.quit();
  }
  void run().catch(e=>{console.error(e);app.exit(1);});
}
