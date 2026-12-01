import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
const question='上次反重力会话里有关于orion 12倍订阅权益的，麻烦你查找相关文档';
const name='Orion-12倍订阅权益速查.md',contents='PRIVATE_FILE_CONTENT_SHOULD_NEVER_APPEAR';
if(!process.versions.electron){
  test('Electron • configured HTTP API plans, locally approved files are found, revealed and never included in model history',{skip:process.platform!=='win32',timeout:65000},()=>{
    const qa=process.env.O_SYNTH_QA_ROOT || fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(qa,{recursive:true});
    const dir=mkdtempSync(join(qa,'grounded-')),home=join(dir,'home');
    for(const p of [home,join(home,'roam'),join(home,'local')])mkdirSync(p,{recursive:true});
    const {status,stdout,stderr,error}=spawnSync(fileURLToPath(new URL('../node_modules/electron/dist/electron.exe',import.meta.url)),[fileURLToPath(import.meta.url)],{
      encoding:'utf8',windowsHide:true,timeout:57000,env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,HOME:home,
        USERPROFILE:home,APPDATA:join(home,'roam'),LOCALAPPDATA:join(home,'local'),TEMP:dir,TMP:dir,O_ARTIFACT_QA:dir}});
    assert.equal(status,0,[error?.message,stdout,stderr].filter(Boolean).join('\n'));
    console.log('Isolated O renderer screenshot:',join(dir,'steward-output.png'));
  });
}else{
  const {app}=await import('electron');
  const {createServer}=await import('node:http'),{once}=await import('node:events');
  async function run(){
    const dir=process.env.O_ARTIFACT_QA,id=randomUUID(),root=join(dir,'Antigravity');
    const folder=join(root,'brain',id);mkdirSync(folder,{recursive:true});writeFileSync(join(folder,name),contents);
    const idx=new DatabaseSync(join(root,'conversation_summaries.db'));
    idx.exec('CREATE TABLE conversation_summaries(conversation_id,title,last_modified_time,nesting_depth,killed)');
    idx.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?)').run(id,'Orion 12倍订阅权益研究','2026-11-30T07:51:00Z',0,0);idx.close();
    const calls=[],http=createServer(async(req,res)=>{
      const buf=[];for await(const x of req)buf.push(x);calls.push({path:req.url,body:JSON.parse(Buffer.concat(buf).toString())});
      res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({model:'qa-planner',choices:[{message:{content:JSON.stringify({
        reply:'检索词：orion｜12倍｜订阅权益',sessionKey:null})},finish_reason:'stop'}]}));
    });
    http.listen(0,'127.0.0.1');await once(http,'listening');
    try{
      const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
      configureDesktop(join(dir,'O'));
      app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
      const port={register:()=>false,unregister(){}},shown=[];let approved=false,asked=0;
      const {win}=await startDesktop({show:false,sources:[{provider:'antigravity',root,profile:'qa'}],shortcutPort:port,stewardShortcutPort:port,
        artifactFixture:{confirm:async()=>{asked++;return approved;},reveal:p=>shown.push(p)}});
      const ev=v=>win.webContents.executeJavaScript(v),op=v=>ev('window.allDesktop.steward('+JSON.stringify(v)+')');
      const poll=async(f)=>{for(let i=0;i<120;i++){if(await f())return;await new Promise(r=>setTimeout(r,60));}assert.fail('UI did not reach expected state');};
      await poll(()=>ev("!!window.allDesktop && window.allDesktop.getWorkspaceStatus().then(s=>s.sessions===1)"));
      const configured=await op({op:'api-save',makeDefault:true,draft:{label:'验收模型（本机模拟）',provider:'openai-compatible',
        baseUrl:'http://127.0.0.1:'+http.address().port+'/v1',key:'only-a-synthetic-key',model:'qa-planner',shareContext:true,vision:false,effort:null}});
      const api=configured.api.connections[0];assert.ok(api);
      const send=(text)=>op({op:'send',text,sendToken:randomUUID(),destination:{route:api.id,revision:api.revision}});
      const first=await send(question);assert.equal(calls.length,1);assert.equal(first.messages.at(-1).origin.kind,'api');
      assert.equal(first.artifactAccess.prompt,true);assert.equal(first.artifactAccess.enabled,false);assert.equal(first.artifactAccess.files.length,0);
      assert.doesNotMatch(first.messages.at(-1).text,/速查\.md/);
      assert.equal((await op({op:'artifact-access',enabled:true})).artifactAccess.enabled,false);
      approved=true;const yes=await op({op:'artifact-access',enabled:true});
      assert.equal(calls.length,1,'local consent and recheck must not make another paid call');assert.equal(asked,2);
      assert.equal(yes.artifactAccess.files[0].name,name);assert.ok(yes.artifactAccess.detail.includes(join(folder,name)));
      const second=await send(question),answer=second.messages.at(-1);
      assert.equal(answer.origin.kind,'api');assert.equal(answer.origin.reported,'qa-planner');assert.ok(answer.text.includes(join(folder,name)));
      assert.equal(calls.length,2);const token=second.artifactAccess.files[0].id;
      assert.deepEqual(shown,[]);await op({op:'artifact-reveal',id:token});assert.deepEqual(shown,[join(folder,name)]);
      win.setContentSize(1190,860);win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setSkipTaskbar(true);win.showInactive();
      await ev('document.querySelector(\'[aria-label="收起工作区，专注总管"]\')?.click()');
      await poll(()=>ev('!!document.querySelector(".steward-artifact-actions button")'));
      const area=await ev(`(async()=>{const box=document.querySelector('.steward-conversation'),cards=box.querySelectorAll('.steward-message'),q=cards[cards.length-2],actions=box.querySelector('.steward-artifact-actions');
        q.scrollIntoView({block:'start'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const b=box.getBoundingClientRect(),r=q.getBoundingClientRect(),s=actions.getBoundingClientRect();
        const x=Math.ceil(b.left+3),y=Math.ceil(Math.max(b.top,r.top)-0),right=Math.floor(b.right-6),bottom=Math.floor(Math.min(b.bottom,s.bottom+4));
        if(!actions.innerText.includes('在文件夹中显示')||!cards[cards.length-1].innerText.includes('qa-planner')||bottom-y<120)throw Error('missing visible evidence');
        return {x,y,width:right-x,height:bottom-y};})()`);
      const img=await win.webContents.capturePage(area);assert.ok(!img.isEmpty());writeFileSync(join(dir,'steward-output.png'),img.toPNG());
      const off=await op({op:'artifact-access',enabled:false});assert.equal(off.artifactAccess.enabled,false);assert.deepEqual(off.artifactAccess.files,[]);
      await assert.rejects(()=>op({op:'artifact-reveal',id:token}));assert.equal(shown.length,1);
      await send('说一句早安');assert.equal(calls.length,3);
      for(const c of calls){assert.equal(c.path,'/v1/chat/completions');const data=JSON.stringify(c.body);
        for(const v of [name,contents,id,'Antigravity\\\\brain','速查.md'])assert.ok(!data.includes(v),'local-only data must never appear on wire');}
      assert.ok(JSON.stringify(calls[0].body).includes('检索规划'));
    }finally{http.close();}
  }
  void run().then(()=>app.quit(),e=>{console.error(e);app.exit(1);});
}
