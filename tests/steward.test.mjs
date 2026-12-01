import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.versions.electron) {
  async function probe(){
  const { app } = await import('electron');
  try {
    const { configureDesktop, startDesktop } = await import('../dist/desktop/main/desktop.mjs');
    configureDesktop(process.env.ALL_STEWARD_TEST);
    const live=process.env.ALL_STEWARD_QA_LIVE==='1';
    let fire;
    const calls=[];
    if(!live)app.on('browser-window-created',(_,w)=>{
      w.setSkipTaskbar(true);w.setIgnoreMouseEvents(true);w.setOpacity(0);
      w.show=()=>w.showInactive();w.focus=()=>{};
    });
    app.on('web-contents-created',(_,wc)=>wc.on('console-message',event=>{
      if(event.level==='error')console.error('renderer:',event.message);
    }));
    const {win,stewardWindow,db}=await startDesktop({
      show:false, sources:[], shortcutPort:{register:()=>false,unregister:()=>{}},
      stewardShortcutPort:{register:(key,callback)=>{assert.equal(key,'Ctrl+Alt+K');fire=callback;return true;},unregister:()=>{}},
      ...(live?{}:{stewardEngine:async (brief)=>{calls.push(brief);return {reply:'收到：'+brief.question,sessionKey:null};}}),
    });
    const until=async (fun,limit=100)=>{
      for(let n=0;n<limit;n++){if(await fun())return; await new Promise(r=>setTimeout(r,50));}
      throw new Error('UI state did not arrive');
    };
    const inspect=(view,fn)=>view.webContents.executeJavaScript('('+fn.toString()+')()');
    await until(()=>inspect(win,()=>document.querySelector('.steward-entry')?.getAttribute('aria-expanded')==='true'
      && !!document.querySelector('.flow-page')?.getClientRects().length
      && !!document.querySelector('.steward-dock textarea')?.getClientRects().length
      && document.activeElement?.tagName==='TEXTAREA' && document.querySelector('.steward-rename')?.disabled===false));
    assert.equal(stewardWindow(),undefined);
    assert.equal(calls.length,0);
    db.prepare('INSERT INTO work_item(id,name,search_name,intent,confirmed_progress,updated_at) VALUES(?,?,?,?,?,?)')
      .run('context-fixture','项目甲','项目甲','不应被默认上传','等待确认',123);
    const send=async text=>{
      await win.webContents.executeJavaScript(`
      (() => {
        const input=document.querySelector('.steward-footer textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(text)});
        input.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
      await until(()=>inspect(win,()=>document.querySelector('.steward-footer button[type=submit]')?.disabled===false));
      await inspect(win,()=>document.querySelector('.steward-footer button[type=submit]').click());
    };
    if(live){
      await send('这是不含私人资料的 ALL 版本自检。只回复：连接成功。不推荐会话。');
      await until(()=>inspect(win,()=>{
        const error=document.querySelector('.steward-feedback')?.textContent;
        if(error)throw new Error(error);
        return document.querySelector('.steward-message.user')!==null
          && !!document.querySelector('.steward-message.assistant p')?.textContent?.includes('连接成功');
      }),1350);
      console.log('Actual Codex reply received in the inline conversation.');
      app.quit();
      return;
    }
    await send('我是谁');
    await until(()=>inspect(win,()=>document.body.innerText.includes('我还不知道怎么称呼你')));
    await send('以后叫我青竹');
    await until(()=>inspect(win,()=>document.body.innerText.includes('以后我叫你青竹')));
    assert.equal(calls.length,0);
    await inspect(win,()=>document.querySelector('.steward-options .steward-card-trigger').click());
    await until(()=>inspect(win,()=>!!document.querySelector('.person-card-edit-profile')));
    await inspect(win,()=>document.querySelector('.person-card-edit-profile').click());
    await until(()=>inspect(win,()=>document.querySelector('#steward-address')?.value==='青竹'));
    assert.equal(await inspect(win,()=>document.querySelector('.steward-profile input[type=checkbox]').checked),false);
    await inspect(win,()=>{
      const f=document.querySelector('#steward-about');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(f,'偏好先验证再发布');
      f.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await inspect(win,()=>document.querySelector('.steward-profile button[type=submit]').click());
    await until(()=>inspect(win,()=>!document.querySelector('.steward-profile')));
    assert.equal(await inspect(win,()=>document.querySelector('.person-card-intro')?.textContent),'偏好先验证再发布');
    await inspect(win,()=>document.querySelector('.person-card-close').click());
    await send('你知道我是谁吗？');
    await until(()=>inspect(win,()=>document.querySelector('.steward-message.assistant:last-child')?.textContent.includes('偏好先验证再发布')));
    assert.equal(calls.length,0);
    await send('聊聊项目甲');
    await until(()=>inspect(win,()=>document.body.innerText.includes('收到：聊聊项目甲')));
    assert.equal(calls.length,1);
    assert.deepEqual(calls[0].projects,[]);
    assert.equal(calls[0].aboutUser,undefined);
    assert.deepEqual(calls[0].recent,[]);
    await inspect(win,()=>document.querySelector('.steward-rename').click());
    await until(()=>inspect(win,()=>document.activeElement?.id==='steward-nickname'));
    await inspect(win,()=>{
      const field=document.querySelector('#steward-nickname');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'小舟');
      field.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await inspect(win,()=>document.querySelector('.steward-name-edit button[type=submit]').click());
    await until(()=>inspect(win,()=>document.querySelector('.steward-identity strong')?.textContent==='小舟'
      && !document.querySelector('.steward-name-edit')));
    await inspect(win,()=>document.querySelector('.steward-meta button[aria-pressed]').click());
    await until(()=>inspect(win,()=>document.querySelector('.steward-meta button[aria-pressed]')?.getAttribute('aria-pressed')==='true'));
    await send('帮我拟一段介绍项目甲的开场白');
    await until(()=>inspect(win,()=>document.body.innerText.includes('收到：帮我拟一段介绍项目甲的开场白')));
    assert.equal(calls[1].nickname,'小舟');
    assert.equal(calls[1].projects[0].name,'项目甲');
    await send('我有哪些项目？');
    await until(()=>inspect(win,()=>document.querySelector('.steward-message.assistant:last-child')?.textContent.includes('项目甲')));
    assert.equal(calls.length,2);
    await send('我偏好先验证再发布。');
    await until(()=>inspect(win,()=>document.querySelector('.memory-entry')?.textContent.includes('1 条待确认')));
    await inspect(win,()=>document.querySelector('.memory-entry').click());
    await until(()=>inspect(win,()=>document.querySelector('.steward-notebook article details')?.textContent.includes('先验证再发布')));
    await inspect(win,()=>[...document.querySelectorAll('.steward-notebook article button')].find(b=>b.textContent==='确认记住').click());
    await until(()=>inspect(win,()=>document.querySelector('.steward-notebook nav')?.textContent.includes('已确认 · 1')));
    await inspect(win,()=>document.querySelector('.steward-notebook header button').click());
    await send('你对我有哪些了解？');
    await until(()=>inspect(win,()=>document.querySelector('.steward-message.assistant:last-child')?.textContent.includes('先验证再发布')));
    assert.equal(calls.length,2);
    await send('写一句简短的开场白');
    await until(()=>inspect(win,()=>document.body.innerText.includes('收到：写一句简短的开场白')));
    assert.equal(calls.at(-1).confirmedMemory,undefined);
    await inspect(win,()=>window.allDesktop.steward({op:'share-memory',enabled:true}));
    await send('为我写一段工作方法介绍');
    await until(()=>inspect(win,()=>document.body.innerText.includes('收到：为我写一段工作方法介绍')));
    assert.match(calls.at(-1).confirmedMemory[0].text,/先验证再发布/);
    await inspect(win,()=>window.allDesktop.steward({op:'share-memory',enabled:false}));
    await send('现在写一句问候');
    await until(()=>inspect(win,()=>document.body.innerText.includes('收到：现在写一句问候')));
    assert.equal(calls.at(-1).confirmedMemory,undefined);
    assert.ok(calls.at(-1).recent.every(m=>!m.text.includes('工作方法介绍')));
    await inspect(win,()=>{
      const field=document.querySelector('.steward-dock textarea');
      window.qaComposer=field;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'切换页面时不要丢草稿');
      field.dispatchEvent(new Event('input',{bubbles:true}));
      [...document.querySelectorAll('.app-nav button')].find(e=>e.textContent==='手边').click();
    });
    await until(()=>inspect(win,()=>!!document.querySelector('.hand-page')?.getClientRects().length
      && document.querySelector('.steward-dock textarea')===window.qaComposer
      && window.qaComposer.value==='切换页面时不要丢草稿'));
    const beforeFold=await inspect(win,()=>document.querySelector('.workspace-pane').clientWidth);
    await inspect(win,()=>document.querySelector('.steward-dock .steward-close').click());
    await until(()=>inspect(win,()=>document.querySelector('.steward-dock')?.hidden
      && document.querySelector('.steward-entry')?.getAttribute('aria-expanded')==='false'));
    assert.ok(await inspect(win,()=>document.querySelector('.workspace-pane').clientWidth)>beforeFold);
    assert.equal(await inspect(win,async()=>{return (await window.allDesktop.getWorkspaceStatus()).stewardCollapsed;}),true);
    await inspect(win,()=>document.querySelector('.steward-entry').click());
    await until(()=>inspect(win,()=>document.activeElement===window.qaComposer && window.qaComposer.value==='切换页面时不要丢草稿'));
    assert.equal(await inspect(win,()=>!!document.querySelector('.hand-page')),true);
    win.setContentSize(460,580);
    await until(()=>inspect(win,()=>{
      const dock=document.querySelector('.steward-dock').getBoundingClientRect();
      const pane=document.querySelector('.workspace-pane').getBoundingClientRect();
      const input=document.querySelector('.steward-dock textarea').getBoundingClientRect();
      return Math.abs(innerWidth-460)<=2 && dock.bottom<=pane.top+1 && pane.height>150 && input.bottom<=dock.bottom+1
        && document.documentElement.scrollWidth<=innerWidth;
    })).catch(async e=>{
      const layout=await inspect(win,()=>[innerWidth,innerHeight,document.documentElement.scrollWidth,
        ...['.steward-dock','.workspace-pane','.steward-dock textarea'].map(s=>document.querySelector(s).getBoundingClientRect().toJSON())]);
      throw new Error(e.message+' · narrow layout '+JSON.stringify(layout));
    });
    win.setContentSize(1144,760);
    await inspect(win,()=>document.querySelector('.steward-dock .steward-close').click());
    await until(()=>inspect(win,async()=>{return (await window.allDesktop.getWorkspaceStatus()).stewardCollapsed;}));
    await win.loadURL(win.webContents.getURL());
    await until(()=>inspect(win,()=>document.querySelector('.steward-entry')?.getAttribute('aria-expanded')==='false'
      && document.querySelector('.steward-dock')?.hidden));
    await inspect(win,()=>document.querySelector('.steward-entry').click());
    await until(()=>inspect(win,()=>document.querySelector('.steward-identity strong')?.textContent==='小舟'
      && document.body.innerText.includes('收到：帮我拟一段介绍项目甲的开场白')));
    fire();
    await until(()=>stewardWindow()?.isVisible());
    const panel=stewardWindow();
    assert.notEqual(panel.id,win.id);
    await until(()=>inspect(panel,()=>document.querySelector('.steward-identity strong')?.textContent==='小舟'
      && document.body.innerText.includes('收到：帮我拟一段介绍项目甲的开场白')));
    assert.equal(await inspect(panel,async()=>{try{await window.allDesktop.searchTitles('');return false;}catch{return true;}}),true);
    await inspect(panel,()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
    await until(()=>!panel.isVisible());
    fire();
    await until(()=>panel.isVisible());
    assert.equal(stewardWindow().id,panel.id);
    assert.equal(await inspect(panel,()=>document.body.innerText.includes('收到：帮我拟一段介绍项目甲的开场白')),true);
    // Enable only the synthetic stewardship DB, wait for passive appearance in the open floating conversation.
    const beforeAsk=calls.length;
    await inspect(panel,()=>window.allDesktop.steward({op:'learning',enabled:true}));
    await until(()=>inspect(panel,()=>!!document.querySelector('.steward-inquiry details')),260);
    await inspect(panel,()=>document.querySelector('.steward-inquiry div button').click());
    await until(()=>inspect(panel,()=>!!document.querySelector('.steward-inquiry textarea')));
    await inspect(panel,()=>{
      const f=document.querySelector('.steward-inquiry textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(f,'让社区活动的准备时间减少一半');
      f.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await inspect(panel,()=>document.querySelector('.steward-inquiry form button').click());
    await until(()=>inspect(panel,()=>!document.querySelector('.steward-inquiry')&&document.querySelector('.steward-feedback')?.textContent.includes('记')));
    assert.equal(calls.length,beforeAsk);
    assert.equal(await inspect(panel,async()=>{const r=await window.allDesktop.steward({op:'memories',page:0,group:'confirmed'});return r.memoryPage.rows.some(f=>f.text.includes('社区活动的准备时间'));}),true);
    const localCount=calls.length;
    for(const q of ['本机查：先验证','我在哪里提到过先验证？','我在哪个对话里讨论过先验证？','Where did I mention 先验证?']){
      await send(q);
      await until(()=>win.webContents.executeJavaScript(`([...document.querySelectorAll('.steward-message.user p')].at(-1)?.textContent===${JSON.stringify(q)} && document.querySelector('.steward-message.assistant:last-child p')?.textContent.includes('在本机已整理的本人发言里找到了'))`));
      assert.equal(calls.length,localCount,q+' must never call the model');
    }
    await inspect(panel,()=>window.allDesktop.steward({op:'learning',enabled:false}));
    await send('本机查：这段私人查词不得发给模型');
    await until(()=>inspect(win,()=>document.querySelector('.steward-message.assistant:last-child p')?.textContent.includes('已暂停')));
    assert.equal(calls.length,localCount,'paused local searches stay local too');
    if(process.env.ALL_STEWARD_QA_IMAGE){
      panel.hide();win.show();win.focus();
      writeFileSync(process.env.ALL_STEWARD_QA_IMAGE,(await win.webContents.capturePage()).toPNG());
    }
    app.quit();
  } catch(error){console.error(error);app.exit(1);}
  }
  void probe();
} else {
  const {test}=await import('node:test');
  const {StewardStore,prepareBrief,buildPrompt,codexEnvironment,loopbackSystemProxy}=await import('../dist/desktop/main/steward.mjs');
  test('brief selects a related project, keeps takeover distinct, and never exports native IDs',()=>{
    const ref={provider:'codex',profile:'QA-SECRET-PROFILE',nativeId:'QA-NATIVE-ID'};
    const session={...ref,title:'演示准备',stale:false,archived:false};
    const unrelated=Array.from({length:1000},(_,n)=>({id:'irrelevant-'+n,name:'天文观测',intent:'宇宙',progress:'',sessions:[]}));
    const project={id:'sample',name:'城市漫游',intent:'参加虹桥黑客松',progress:'演示脚本待定',takeover:ref,sessions:[session]};
    const brief=prepareBrief({lanes:[{projects:[...unrelated,project]}]},[],'准备虹桥黑客松');
    assert.equal(brief.projects.length,1);
    assert.equal(brief.projects[0].sessions[0].takeover,true);
    const prompt=buildPrompt(brief);
    assert.match(prompt,/城市漫游/);
    assert.doesNotMatch(prompt,/QA-SECRET-PROFILE|QA-NATIVE-ID|天文观测/);
    const env=codexEnvironment({OPENAI_API_KEY:'x',OPENAI_BASE_URL:'x',CODEX_HOME:'x',CODEX_API_KEY:'x',PATH:'ok'},'safe-home');
    assert.deepEqual(env,{PATH:'ok',CODEX_HOME:join('safe-home','.codex')});
    assert.equal(loopbackSystemProxy('PROXY 127.0.0.1:8080; DIRECT'),'http://127.0.0.1:8080');
    assert.equal(loopbackSystemProxy('PROXY remote.example:8080; PROXY 127.0.0.1:8080'),undefined);
    assert.equal(loopbackSystemProxy('PROXY 127.0.0.1:70000'),undefined);
  });
  test('history is local and reopened; invented session IDs never become buttons',()=>{
    const dir=mkdtempSync(join(tmpdir(),'all-steward-test-'));
    try{
      const path=join(dir,'manager.sqlite');
      const a=new StewardStore(path);
      assert.equal(a.enabled(),false);a.enable(true);
      assert.equal(a.nickname(),'O');a.rename(' 小舟 ');
      assert.throws(()=>a.rename('a\nb'));
      a.append('样本',{reply:'我在',sessionKey:'invented'},{recent:[],question:'样本',projects:[]});
      a.db.close();
      const b=new StewardStore(path);
      assert.equal(b.enabled(),true);
      assert.equal(b.nickname(),'小舟');
      assert.deepEqual(b.messages().map(m=>[m.text,m.suggestion]),[['样本',undefined],['我在',undefined]]);
      assert.equal(b.target(2),null);
      b.db.close();
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
  test('user profile persists; local and revoked profile context never leaks into later model history',()=>{
    const dir=mkdtempSync(join(tmpdir(),'all-profile-test-'));
    const path=join(dir,'steward.sqlite');
    try{
      const a=new StewardStore(path);
      a.rename('乖吉');
      assert.equal(a.answerIdentity('我是谁？'),true);
      assert.match(a.messages().at(-1).text,/还不知道/);
      assert.equal(a.answerIdentity('我叫了外卖'),false);
      assert.equal(a.answerIdentity('以后叫我青竹'),true);
      a.saveProfile({address:'青竹',about:'做本地产品',share:false});
      assert.equal(a.sharedProfile(),null);
      assert.equal(a.answerIdentity('你还记得我是谁吗'),true);
      assert.match(a.messages().at(-1).text,/青竹.*[\s\S]*做本地产品/);
      assert.deepEqual(a.messages(0),[]);
      a.saveProfile({...a.profile(),share:true});
      const initial=a.sharedProfile();
      assert.deepEqual(initial.value,{address:'青竹',about:'做本地产品'});
      a.append('你好',{reply:'你好，青竹',sessionKey:null},{question:'你好',recent:[],projects:[]},initial.scope);
      assert.equal(a.messages(initial.scope).length,2);
      a.saveProfile({...a.profile(),share:false});
      assert.deepEqual(a.messages(0),[]);
      a.saveProfile({...a.profile(),share:true});
      assert.deepEqual(a.messages(a.sharedProfile().scope),[]);
      a.db.close();
      const b=new StewardStore(path);
      assert.equal(b.nickname(),'乖吉');
      assert.deepEqual(b.profile(),{address:'青竹',about:'做本地产品',share:true});
      assert.ok(b.messages().some(m=>m.text==='你好，青竹'));
      b.db.close();
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
  test('real Electron workspace: chat visible on startup, persists across pages and collapse, same global chat',async()=>{
    const root=fileURLToPath(new URL('../.local/qa/',import.meta.url));
    mkdirSync(root,{recursive:true}); // keep synthetic diagnostics if Windows IME holds cache files
    const dir=mkdtempSync(join(root,'all-steward-ui-'));
    const home=join(dir,'home'), data=join(dir,'workspace');
    const roaming=join(home,'AppData','Roaming'), local=join(home,'AppData','Local');
    mkdirSync(roaming,{recursive:true});mkdirSync(local,{recursive:true});
    const {default:electron}=await import('electron');
    {
      const live=process.env.ALL_STEWARD_QA_LIVE==='1';
      const run=spawnSync(electron,[fileURLToPath(import.meta.url)],{encoding:'utf8',timeout:live?90000:35000,
        env:live?{...process.env,ALL_STEWARD_TEST:data}:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
          HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:dir,TEMP:dir,ALL_STEWARD_TEST:data,
          ALL_STEWARD_QA_IMAGE:process.env.ALL_STEWARD_QA_IMAGE}});
      assert.equal(run.status,0,[run.error?.message,run.stdout,run.stderr].filter(Boolean).join('\n'));
      if(live)assert.match(run.stdout,/Actual Codex reply received/);
    }
  });
}
