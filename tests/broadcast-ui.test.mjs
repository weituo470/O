import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const self=fileURLToPath(import.meta.url),receiptDir=fileURLToPath(new URL('../.local/qa/broadcast/',import.meta.url));
const body='纸桥工坊的每个版本先列验收条件，再提交测试证据。',command='全体都有！'+body;
const quoted='如果我在总管里说「全体都有！准备素材」，会发生什么？',draft='要保留的普通草稿。';
const cliReply='已收到。下次提交纸桥工坊的更改前，我会列出验收条件并附上测试证据。';
const relayBody='合成演练：交付时附一条可复现的检查。',relayReply='收到，将在交付时附上可复现的检查。',phases=['send','reopen','relay','relay-reopen','contact','contact-reopen'];
const contactBodies=['合成联络：请核对纸桥草稿。','合成联络：请核对纸桥排版。','合成联络：请核对纸桥成品。'];
const fixtureThread='cccccccc-1111-4111-8111-000000000001';
const oldestReceipt='dddddddd-0000-4000-8000-000000000001';
const desktopGoal='帮我在 Grok Bot 里建一个叫 META 的 Bot，不要动我的鼠标。';
const naturalBroadcast='替我通知所有 Agent：'+body;
if(!process.versions.electron){
  const {test}=await import('node:test');
  test('steward broadcast preview, explicit confirmation, split receipts and relaunch (isolated Electron fixtures)',{skip:process.platform!=='win32'},async()=>{
    const {default:electron}=await import('electron');
    const root=mkdtempSync(join(tmpdir(),'o-broadcast-qa-')),home=join(root,'home'),roaming=join(home,'Roaming'),local=join(home,'Local');
    for(const d of [roaming,local,join(home,'Desktop'),join(home,'Documents'),receiptDir])mkdirSync(d,{recursive:true});
    for(const phase of phases){
      const run=spawnSync(electron,[self],{encoding:'utf8',windowsHide:true,timeout:65000,env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
        USERPROFILE:home,HOME:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:root,TEMP:root,O_BC_UI_ROOT:root,O_BC_UI_PHASE:phase}});
      assert.equal(run.status,0,[phase,run.error,run.stdout,run.stderr].filter(Boolean).join('\n'));
    }
    for(const file of ['preview.png','receipt.png','relay.png','contact-fixture.png','meta-selector.png','natural-computer.png','natural-computer-done.png']){
      const png=readFileSync(join(receiptDir,file));assert.equal(png.readUInt32BE(0),0x89504e47);assert.ok(png.length>13000);
    }
    console.log('Synthetic receipt screenshot: '+join(receiptDir,'receipt.png'));
  });
}else{
  const {app}=await import('electron');
  async function run(){
    const root=process.env.O_BC_UI_ROOT,phase=process.env.O_BC_UI_PHASE;assert.ok(root&&phases.includes(phase));
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');configureDesktop(join(root,'profile'));
    app.setPath('desktop',join(root,'home','Desktop'));app.setPath('documents',join(root,'home','Documents'));
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.setFocusable(false);w.setOpacity(0);w.setSkipTaskbar(true);w.setIgnoreMouseEvents(true);w.webContents.setBackgroundThrottling(false);});
    const effects=[],fixture={rules:()=>[
      {id:'codex',name:'Codex CLI · 合成验证',status:'available',revision:'synthetic:1',path:'示例目录 / AGENTS.md',note:'可合并全局规则。'},
      {id:'claudeDesktop',name:'Claude 桌面聊天 · 合成验证',status:'manual',revision:null,path:null,note:'需要在工具内手动配置。'}],
      chat:async id=>id==='codex'?{state:'ready',note:'专用广播会话',stamp:'isolated-qa-stamp'}:{state:'manual',note:'没有可核验的会话投递通道。'},
      confirm:async(text,selected)=>{assert.equal(text,body);assert.equal(selected.length,2);effects.push('confirmed');return true;},
      write:(id,key,text)=>{assert.equal(id,'codex');assert.equal(text,body);assert.ok(key);effects.push('written');return{status:'written',note:'已回读核对本次原文。',path:'示例目录 / AGENTS.md'};},
      verify:()=>false,
      deliver:async({target,text})=>{assert.equal(target,'codex');assert.equal(text,body);effects.push('dispatched');await new Promise(r=>setTimeout(r,160));return{state:'replied',detail:'收到本轮工具回复。',sessionId:'fixture-broadcast-01',reply:cliReply};}};
    const relayPrompt='仅合成测试核对码：EXAMPLE。'+relayBody;
    let invalidateProof=false,readBacks=0;
    if(phase==='contact-reopen'){
      // Seed historical receipts in the throwaway profile only. No model or rule
      // action creates these rows; tied timestamps exercise cursor determinism.
      const {DatabaseSync}=await import('node:sqlite');
      const historyDb=new DatabaseSync(join(root,'profile','all.sqlite'));
      try{
        const insert=historyDb.prepare('INSERT INTO o_broadcast(id,created_at,payload) VALUES(?,?,?)');
        for(let n=1;n<=61;n++){
          const id='dddddddd-0000-4000-8000-'+String(n).padStart(12,'0'),body='历史合成广播 '+n,createdAt=1000000;
          const turnId='archived-turn-'+n,reply='历史合成原回复 '+n;
          insert.run(id,createdAt,JSON.stringify({id,body,createdAt,contactOnly:n!==2,phase:'done',targets:[{id:'codex',name:'Codex',selected:true,
            rule:{state:'unavailable',note:'未修改规则。'},chat:n===2?{state:'unknown',note:'等待回执。'}:{state:'replied',sessionId:fixtureThread,turnId,reply,note:'已回复。'}}]}));
          if(n<=2)writeFileSync(join(root,'proof-'+id+'.json'),JSON.stringify({broadcastId:id,body,sessionId:fixtureThread,turnId,itemId:'archive-item-'+n,reply,source:'codex-native'}));
        }
      }finally{historyDb.close();}
    }
    if(phase.startsWith('contact')){
      fixture.rules=()=>{throw Error('a contact-only preview must not inspect global rule files');};
      fixture.write=()=>{throw Error('a contact-only preview must not write global rule files');};
      fixture.confirm=async(text,selected)=>{assert.ok(contactBodies.includes(text));assert.equal(selected.length,1);assert.equal(selected[0].id,'codex');effects.push('confirmed');return true;};
      fixture.deliver=async({target,text,broadcastId})=>{
        const n=contactBodies.indexOf(text)+1;assert.ok(n>0&&target==='codex');
        const p={broadcastId,body:text,sessionId:fixtureThread,turnId:'synthetic-turn-'+n,itemId:'synthetic-item-'+n,reply:'已核对：合成回执 '+n,source:'codex-native'};
        writeFileSync(join(root,'proof-'+broadcastId+'.json'),JSON.stringify(p));effects.push('sent-'+n);
        if(n===2)return{state:'uncertain',sessionId:p.sessionId,detail:'原回复稍后核对；未自动重发。'};
        return{state:'replied',sessionId:p.sessionId,turnId:p.turnId,reply:p.reply,detail:'已收到合成验证回复。'};
      };
      fixture.proof=async id=>{const p=JSON.parse(readFileSync(join(root,'proof-'+id+'.json'),'utf8'));return invalidateProof?{...p,turnId:'wrong-turn'}:p;};
      fixture.recoveryThread=id=>{try{return JSON.parse(readFileSync(join(root,'proof-'+id+'.json'),'utf8')).sessionId;}catch{return null;}};
      fixture.recover=async id=>{const p=await fixture.proof(id);readBacks++;await new Promise(r=>setTimeout(r,80));
        if(p.body===contactBodies[1]&&readBacks===1)return {...p,body:'另一条广播'};return p;};
      fixture.openContact=async id=>{assert.equal(id,fixtureThread);effects.push('opened-thread');};
    }
    if(phase.startsWith('relay')){
      fixture.rules=()=>[{id:'grokbot',name:'Grok Bot · 合成转达验证',status:'manual',revision:null,path:null,note:'不改写普通聊天的规则。'}];
      fixture.confirm=async(text,selected)=>{assert.equal(text,relayBody);assert.equal(selected.length,1);effects.push('confirmed');return true;};
      fixture.relays={grokbot:{choices:()=>[{token:'fixture-token',label:'合成测试 Bot'}],
        consent:async label=>{assert.equal(label,'合成测试 Bot');effects.push('consented');return true;},
        prepare:async({token,body})=>{assert.equal(token,'fixture-token');assert.equal(body,relayBody);effects.push('prepared');return{prompt:relayPrompt,
          check:()=>{effects.push('checked');return phase==='relay'?{state:'waiting',note:'未匹配到对应回复。'}:{state:'matched',note:'选定的合成会话已核对。',sessionId:'bot-fixture-01',reply:relayReply};}};}}};
    }
    const shortcut={register:()=>false,unregister(){}};
    const sources=[];
    if(phase==='contact'){
      const {grokCacheFileName}=await import('../dist/desktop/main/sources/grokbot.mjs'),src=join(root,'grok-fixture'),dir=join(src,'sand-client-persistence');
      mkdirSync(dir,{recursive:true});const put=(key,version,value)=>writeFileSync(join(dir,grokCacheFileName('sand.client.slice.'+key)),JSON.stringify({schemaVersion:version,value}));
      put('client-meta.account-slot',1,'qa');put('account.qa.roster.last-roster',4,{rows:[]});sources.push({provider:'grokbot',profile:'fixture',root:src});
    }
    const taskSteps=[],execute=(await import('./fixtures/steward-ui-desktop.mjs')).makeStewardDesktopFixture();
    const {openSteward,stewardWindow}=await startDesktop({show:false,sources,shortcutPort:shortcut,stewardShortcutPort:shortcut,broadcastFixture:fixture,
      desktopTaskFixture:(owner,cmd)=>{taskSteps.push(cmd.op);return execute(owner,cmd);},
      io:{writeClipboard(text){assert.equal(text,relayPrompt);effects.push('copied');}},
      stewardModels:{options:[],defaultModel:null,catalogNote:'QA only'},stewardEngine:async()=>({reply:'这是一段测试对话。',sessionKey:null})});
    await openSteward();const win=stewardWindow();win.setAlwaysOnTop(false);win.setContentSize(780,930);win.showInactive();
    const js=s=>win.webContents.executeJavaScript(s),q=JSON.stringify,sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const wait=async(fn,why)=>{for(let i=0;i<100;i++){if(await fn())return;await sleep(65);}throw Error(why+' :: '+await js('document.body.innerText.slice(-1400)'));};
    const sel=s=>'document.querySelector('+q(s)+')',click=s=>js(sel(s)+'.click()'),text=s=>js(sel(s)+'?.textContent??""'),has=s=>js('!!'+sel(s));
    const clickBtn=label=>js('Array.from(document.querySelectorAll(".bc-pane button")).find(b=>b.textContent==='+q(label)+').click()');
    const input='.steward-footer textarea',submit='.steward-footer form:has(textarea) button[type="submit"]',entry='[data-bc-entry]';
    const type=v=>js('(()=>{const el='+sel(input)+';Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,'+q(v)+');el.dispatchEvent(new Event("input",{bubbles:true}));})()');
    const latest=()=>js('window.allDesktop.broadcast({op:"latest"})'),val=()=>js(sel(input)+'.value');
    const toolsMenu='.steward-more-tools',showTools=async()=>{if(!await js(sel(toolsMenu)+'.open'))await click(toolsMenu+' summary');};
    await wait(async()=>await has(entry)&&await js('!'+sel(entry)+'.disabled'),'ready steward');
    if(phase==='send'){
      assert.equal(await js(sel(toolsMenu)+'.open'),false);
      assert.equal(await js(sel(entry)+'.getBoundingClientRect().height'),0,'broadcast mode is not a mandatory toolbar control');
      await type(desktopGoal);await click(submit);
      await wait(()=>has('[data-desktop-confirm]'),'natural input yields inline confirmation');
      assert.deepEqual(taskSteps,['start']);assert.equal(await val(),'');assert.ok(await has(input));assert.ok(!await has('section[aria-label="本机后台操作"]'));
      assert.match(await text('[data-desktop-task]'),/尚未创建/);
      await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await sleep(300);
      writeFileSync(join(receiptDir,'natural-computer.png'),(await win.webContents.capturePage()).toPNG());
      await type('确认创建');await js(sel(submit)+'.click();'+sel(submit)+'.click()');
      await wait(()=>has('[data-desktop-task][data-state="done"]'),'verified inline receipt');
      assert.deepEqual(taskSteps,['start','confirm']);assert.equal(await has('[data-desktop-confirm]'),false);
      assert.match(await text('[data-desktop-task]'),/本机名册核实/);
      await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await sleep(350);
      writeFileSync(join(receiptDir,'natural-computer-done.png'),(await win.webContents.capturePage()).toPNG());
      await type(quoted);assert.equal(await text(submit),'发送');await click(submit);
      await wait(async()=>await js('Array.from(document.querySelectorAll(".steward-message.user")).some(e=>e.textContent.includes('+q(quoted)+'))'),'hypothetical question is normal conversation');
      await wait(async()=>await js('!'+sel(entry)+'.disabled'),'ordinary reply');
      assert.equal(await latest(),null);assert.deepEqual(effects,[]);
      await type(naturalBroadcast);await click(submit);
      await wait(()=>has('[data-bc-confirm]'),'shown preview');assert.equal(await text('.bc-original blockquote'),body);assert.deepEqual(effects,[]);
      await clickBtn('取消广播');await wait(()=>has(input),'cancel returns to chat');assert.equal(await val(),naturalBroadcast);assert.deepEqual(effects,[]);
      await type(command);await wait(async()=>(await text(submit))==='预览广播','explicit prefix chooses preview');
      await click(submit);await wait(()=>has('[data-bc-confirm]'),'preview again');
      const manual='[data-bc-target="claudeDesktop"] input';assert.equal(await js(sel(manual)+'.checked'),false);
      await clickBtn('选择全部');await clickBtn('清除选择');assert.equal(await js(sel('[data-bc-confirm]')+'.disabled'),true);
      await clickBtn('选择全部');assert.deepEqual(effects,[]);writeFileSync(join(receiptDir,'preview.png'),(await win.webContents.capturePage()).toPNG());
      await js(sel('[data-bc-confirm]')+'.click();'+sel('[data-bc-confirm]')+'.click()');
      await wait(async()=>(await text('.bc-response blockquote'))===cliReply,'receipt after polling');
      assert.match(await text('.bc-summary'),/1\/2 已写入规则 · 1\/2 已回复/);
      assert.equal(await has('[data-bc-target="claudeDesktop"] .bc-response'),false);
      assert.deepEqual(effects,['confirmed','written','dispatched']);
      await clickBtn('回到对话');await wait(()=>has(input),'back from receipt');assert.equal(await val(),'');
    }else if(phase==='reopen'){
      await type(draft);await showTools();await click(entry);await wait(async()=>(await text('.bc-response blockquote'))===cliReply,'receipts persist after restart');
      assert.deepEqual(effects,[]);assert.match(await text('[data-bc-target="claudeDesktop"]'),/需手动操作/);
      assert.equal(await has('[data-bc-proof-toggle]'),false,'legacy receipt without turn ID cannot open per-turn evidence');
      const png=(await win.webContents.capturePage()).toPNG();writeFileSync(join(receiptDir,'receipt.png'),png);
      await clickBtn('返回对话');await wait(()=>has(input),'right focus restored');assert.equal(await val(),draft);
    }else if(phase.startsWith('contact')){
      const toggle='[data-bc-proof-toggle]',proof='[data-bc-proof]';
      async function sendContact(n){
        const picker='[data-bc-contact-route] select';
        if(n===1){
          await showTools();await click('[data-bc-contact-compose]');
          assert.deepEqual(await js('Array.from('+sel(picker)+'.options,x=>x.value)'),['codex','grokbot','dsh']);
          await js(sel(picker)+'.value="grokbot";'+sel(picker)+'.dispatchEvent(new Event("change",{bubbles:true}))');
          await wait(async()=>/手动转达/.test(await text('[data-bc-contact-route]')),'manual Grok route');
          await js('Array.from(document.querySelectorAll("[data-bc-contact-route] button")).find(b=>b.textContent==="检查或建立 META").click()');
          await wait(async()=>/请 Grok 主 Bot 建立 META/.test(await text('[data-bc-contact-route]')),'real setup action in isolated empty roster');
          await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await new Promise(r=>setTimeout(r,350));
          writeFileSync(join(receiptDir,'meta-selector.png'),(await win.webContents.capturePage()).toPNG());
          await js(sel(picker)+'.value="codex";'+sel(picker)+'.dispatchEvent(new Event("change",{bubbles:true}))');
        }
        await type((n===1?'':'帮我问 Codex：')+contactBodies[n-1]);assert.equal(await text(submit),n===1?'预览联络消息':'发送');
        await click(submit);await wait(()=>has('[data-bc-confirm]'),'contact preview');
        assert.match(await text('.bc-intro'),/不修改全局规则/);assert.equal(await js('document.querySelectorAll("[data-bc-target]").length'),1);
        await click('[data-bc-confirm]');
        if(n===2){
          const recover='[data-bc-contact-recover]';await wait(()=>has(recover),'read-only recovery CTA');assert.equal(await has(toggle),false);
          await js(sel(recover)+'.click();'+sel(recover)+'.click()');await wait(()=>has('.bc-footer [role=alert]'),'mismatched recovery rejected');
          assert.equal(await has(toggle),false);assert.equal(readBacks,1,'double-click must only trigger one lookup');
          await click(recover);await wait(()=>has(toggle),'verified delayed turn');assert.equal(readBacks,2);assert.equal(await has(recover),false);
        }else await wait(()=>has(toggle),'contact receipt');
        assert.match(await text('.bc-summary'),/未修改全局规则/);assert.equal(await has(proof),false);
      }
      async function checkProof(n){
        await click(toggle);await wait(()=>has(proof),'contact evidence');
        assert.equal(await text('[data-bc-proof-body]'),contactBodies[n-1]);assert.equal(await text('[data-bc-proof-reply]'),'已核对：合成回执 '+n);
        assert.equal(await text('[data-bc-proof-thread]'),fixtureThread);assert.equal(await text('[data-bc-proof-turn]'),'synthetic-turn-'+n);
        assert.equal(await text('[data-bc-proof-item]'),'synthetic-item-'+n);
      }
      if(phase==='contact'){
        for(const n of [1,2]){await sendContact(n);await checkProof(n);await clickBtn('回到对话');await wait(()=>has('[data-bc-contact-compose]'),'contact composer reset');assert.equal(await val(),'');}
        assert.deepEqual(effects,['confirmed','sent-1','confirmed','sent-2']);
      }else{
        await sendContact(3);await checkProof(3);await click('[data-bc-contact-open]');await wait(()=>has('.bc-proof-notice'),'truthful desktop navigation status');
        assert.match(await text('.bc-proof-notice'),/不保证滚动/);
        const v=await latest();
        for(const n of [1,2]){
          const id=v.history.find(x=>x.title===contactBodies[n-1]).id;
          await js('(()=>{const e=document.querySelector(".bc-history select");e.value='+q(id)+';e.dispatchEvent(new Event("change",{bubbles:true}));})()');
          await wait(async()=>(await text('.bc-original blockquote'))===contactBodies[n-1],'select historical contact');
          assert.equal(await has(proof),false,'must not leave previous turn visible');await checkProof(n);
          assert.equal(await js(sel(proof)+'.dataset.broadcastId'),id);
        }
        writeFileSync(join(receiptDir,'contact-fixture.png'),(await win.webContents.capturePage()).toPNG());
        invalidateProof=true;await click('[data-bc-contact-open]');await wait(()=>has('.bc-footer [role=alert]'),'source changed');
        assert.equal(await has(proof),false,'verification failure clears prior evidence');
        invalidateProof=false;
        const more='[data-bc-history-more]',count=()=>js('document.querySelector(".bc-history select").options.length');
        assert.equal(await count(),30);await click(more);await wait(async()=>(await count())===60,'older first page');
        await click(more);await wait(async()=>!await has(more)&&(await count())===66,'older final page');
        await js('(()=>{const e=document.querySelector(".bc-history select");e.value='+q(oldestReceipt)+';e.dispatchEvent(new Event("change",{bubbles:true}));})()');
        await wait(async()=>(await text('.bc-original blockquote'))==='历史合成广播 1','open oldest selected receipt');
        assert.equal(await count(),66,'preserve loaded pages while switching');
        await click(toggle);await wait(()=>has(proof),'open original on oldest page');
        assert.equal(await text('[data-bc-proof-turn]'),'archived-turn-1');assert.equal(await text('[data-bc-proof-reply]'),'历史合成原回复 1');
        await js('(()=>{const e=document.querySelector(".bc-history select");e.value='+q(oldestReceipt.slice(0,-1)+'2')+';e.dispatchEvent(new Event("change",{bubbles:true}));})()');
        await wait(()=>has('[data-bc-contact-recover]'),'regular global broadcast with delayed original reply');
        await click('[data-bc-contact-recover]');await wait(()=>has(toggle),'global broadcast recovered read-only');await click(toggle);
        await wait(async()=>(await text('[data-bc-proof-reply]'))==='历史合成原回复 2','global broadcast turn evidence');assert.equal(readBacks,1);
        assert.deepEqual(effects,['confirmed','sent-3','opened-thread'],'reading history must not resend messages; invalid turn cannot launch');
      }
    }else{
      const choose=(s,v)=>js('(()=>{const e='+sel(s)+';e.value='+q(v)+';e.dispatchEvent(new Event("change",{bubbles:true}));})()');
      if(phase==='relay'){
        await type('全员广播：'+relayBody);await click(submit);await wait(()=>has('[data-bc-confirm]'),'relay draft');
        await clickBtn('选择全部');await click('[data-bc-confirm]');
      }else {await showTools();await click(entry);}
      await wait(()=>has('.bc-relay>button'),'manual relay button');
      assert.equal(await has('.bc-relay-copy'),false,'restart cannot restore previous read permission');
      assert.equal(await js(sel('.bc-history select')+'.options.length'),2);
      await clickBtn('在原会话转达并核对');await wait(()=>has('.bc-relay-select select'),'session choices');
      await choose('.bc-relay-select select','fixture-token');await clickBtn('确认核对范围');
      await wait(()=>has('.bc-relay-copy pre'),'explicit separate read permission');assert.equal(await text('.bc-relay-copy pre'),relayPrompt);
      if(phase==='relay'){
        await clickBtn('复制转达文本');await wait(async()=>effects.includes('copied')&&(await text('.bc-relay-copy')).includes('已复制转达文本')&&await js('!'+sel('.bc-relay-copy button')+'.disabled'),'copy only, ready; no real clipboard');assert.ok(!effects.includes('checked'));
        await clickBtn('核对工具回复');await wait(async()=>(await text('.bc-relay p')).includes('未匹配'),'waiting is not a reply');
        assert.equal(await has('.bc-response'),false);assert.deepEqual(effects,['confirmed','consented','prepared','copied','checked']);
      }else{
        await clickBtn('核对工具回复');await wait(async()=>(await text('.bc-response blockquote'))===relayReply,'verified manual receipt');
        writeFileSync(join(receiptDir,'relay.png'),(await win.webContents.capturePage()).toPNG());
        const records=await latest(),prior=records.history.find(x=>x.title===body);
        await choose('.bc-history select',prior.id);await wait(async()=>(await text('.bc-response blockquote'))===cliReply,'historical receipt selected');
        await choose('.bc-history select',records.id);await wait(async()=>(await text('.bc-response blockquote'))===relayReply,'each receipt remains associated with its broadcast');
        assert.deepEqual(effects,['consented','prepared','checked'],'no side effects when changing history');
      }
    }
    if(phase==='send'||phase==='reopen')assert.deepEqual(effects,phase==='send'?['confirmed','written','dispatched']:[]);
  }
  run().then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
}
