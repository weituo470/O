import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,readdirSync,renameSync,unlinkSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const self=fileURLToPath(import.meta.url),out=process.env.O_SYNTH_QA_ROOT || fileURLToPath(new URL('../.local/qa/project-memory/',import.meta.url));
const project='雾灯集市',question='雾灯集市之前谁负责，现在谁负责，进展到哪了？',
  progress='地图漫游已跑通，存档同步待验收。',historic='雾灯集市之前由 Grok Bot 负责。',undated='雾灯集市已完成对话原型',corrected='Claude Code',
  sid='019f7a66-93b1-7132-b740-1f9fedd91d32',when='2026-10-10T08:00:00.000Z';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function put(file,rows){mkdirSync(dirname(file),{recursive:true});writeFileSync(file,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');}
function fixture(root){
  const source=join(root,'home','.codex');
  put(join(source,'session_index.jsonl'),[{id:sid,thread_name:'雾灯集市 · 地图交接',updated_at:when}]);
  put(join(source,'sessions','2026','10','10','rollout-2026-10-10T08-00-00-'+sid+'.jsonl'),[
    {type:'session_meta',timestamp:when,payload:{id:sid,source:'vscode',thread_source:'user',timestamp:when}},
    {type:'event_msg',ordinal:14,timestamp:when,payload:{type:'user_message',message:historic}},
    {type:'event_msg',ordinal:15,payload:{type:'user_message',message:undated}},
    {type:'response_item',timestamp:when,payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'雾灯集市现在由 WrongAssistant 负责。'}]}}
  ]);
}
if(!process.versions.electron){
  const {test}=await import('node:test');
  test('timeline IPC only accepts an answer id, an evidence id, and the fields of that explicit operation',async()=>{
    const {parseTimelineCommand:parse}=await import('../dist/desktop/shared/project-timeline.js');
    const locate={op:'timeline-locate',messageId:1,claimId:42};
    assert.deepEqual(parse(locate),locate);
    const exp={op:'timeline-export',messageId:7};assert.deepEqual(parse(exp),exp);
    for(const bad of [{...exp,text:'fabricated answer'},{...exp,evidence:[]},{...exp,path:'C:/arbitrary-file.png'},
      {...exp,project:'another project'},{...exp,messageId:-3},{...exp,messageId:'7'},{...exp,messageId:Infinity}])assert.equal(parse(bad),null);
    for(const bad of [null,{},[],{...locate,url:'arbitrary'},{...locate,nativeId:sid},{...locate,messageId:0},{...locate,claimId:-2},
      {...locate,claimId:2.5},{...locate,action:'correct'},{op:'timeline-edit',messageId:1,claimId:2,action:'reject',value:'extra'},
      {op:'timeline-declare',messageId:1,facet:'path',value:'x'},{op:'timeline-declare',messageId:1,facet:'owner',value:'  '},
      {op:'timeline-edit',messageId:1,claimId:2,action:'transition',value:'new',effectiveAt:Date.now()+100000}])assert.equal(parse(bad),null);
  });
  test('no external body grant is distinct from both no integrations and no project evidence',async()=>{
    const {timelineSourceScope:s}=await import('../dist/desktop/shared/project-timeline.js');
    assert.equal(s({enabled:false,permittedSources:[],availableSources:2}),null);
    assert.equal(s({enabled:true,permittedSources:[],availableSources:0}),null);
    assert.match(s({enabled:true,permittedSources:[],availableSources:2}).label,/能看到会话目录不等于能读正文/);
    assert.equal(s({enabled:true,permittedSources:['Codex'],availableSources:2}).offerSettings,true);
    assert.equal(s({enabled:true,permittedSources:['Codex'],availableSources:1}).offerSettings,false);
  });
  test('虚构项目雾灯集市：普通聊天 → 回看机制建立前的会话 → 核对依据、确认、交接与纠错 → 重启再问',{skip:process.platform!=='win32'},async()=>{
    const {default:electron}=await import('electron');mkdirSync(out,{recursive:true});
    const root=mkdtempSync(join(out,'desktop-')),home=join(root,'home');
    const roaming=join(home,'Roaming'),local=join(home,'Local');for(const d of [roaming,local,join(home,'Desktop'),join(home,'Documents')])mkdirSync(d,{recursive:true});
    fixture(root);
    for(const phase of ['first','reopen']){
      const run=spawnSync(electron,[self],{encoding:'utf8',windowsHide:true,timeout:75000,env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
        USERPROFILE:home,HOME:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:root,TEMP:root,O_SYNTH_QA_ROOT:out,O_TIMELINE_TEST_ROOT:root,O_TIMELINE_TEST_PHASE:phase}});
      assert.equal(run.status,0,[phase,run.error,run.stderr,run.stdout].filter(Boolean).join('\n'));
    }
    for(const n of ['01-history-source','02-correction','03-after-restart']){
      const bytes=readFileSync(join(root,n+'.png'));assert.equal(bytes.readUInt32BE(0),0x89504e47);assert.ok(bytes.length>13000);
    }
    console.log('Isolated Electron evidence: '+root);
  });
}else{
  const {app}=await import('electron');
  async function run(){
    const base=process.env.O_TIMELINE_TEST_ROOT,phase=process.env.O_TIMELINE_TEST_PHASE;
    assert.ok(base?.startsWith(out)&&['first','reopen'].includes(phase));
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');configureDesktop(join(base,'profile'));
    // This test never controls or photographs a user window. Its temporary BrowserWindows
    // are non-focusable, transparent, click-through, and use a dedicated profile and source.
    app.setPath('desktop',join(base,'home','Desktop'));app.setPath('documents',join(base,'home','Documents'));
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.setFocusable(false);w.setOpacity(0);
      w.setSkipTaskbar(true);w.setIgnoreMouseEvents(true);w.webContents.setBackgroundThrottling(false);});
    const exportDir=join(base,'evidence-exports');mkdirSync(exportDir,{recursive:true});
    const shortcut={register:()=>false,unregister(){}},src={provider:'codex',profile:'test-only',root:join(base,'home','.codex')};
    let network=0;const located=[];
    const {win:main,openSteward,stewardWindow}=await startDesktop({show:false,sources:[src],shortcutPort:shortcut,stewardShortcutPort:shortcut,evidenceExportDir:exportDir,
      launchPorts:{desktopHome:src.root,directoryExists:p=>p===src.root,openDesktop:async id=>{located.push(id);return true;}},
      stewardModels:{options:[],defaultModel:null,catalogNote:'isolated offline test'},stewardEngine:async()=>{throw Error('synthetic planner offline');},
      stewardApiFetch:async()=>{network++;throw Error('unexpected HTTP');}});
    await openSteward();const win=stewardWindow();win.setAlwaysOnTop(false);win.setContentSize(850,990);win.showInactive();
    const js=s=>win.webContents.executeJavaScript(s),q=JSON.stringify;
    const call=(method,arg)=>(method==='steward'?win:main).webContents.executeJavaScript('window.allDesktop.'+method+'('+q(arg)+')'),state=()=>call('steward',{op:'state'});
    const card="Array.from(document.querySelectorAll('.project-timeline')).at(-1)";
    const inCard=s=>card+'?.querySelector('+q(s)+')',click=selector=>js('('+selector+').click()');
    async function wait(fn,why){for(let i=0;i<150;i++){if(await fn())return;await sleep(70);}
      throw Error(why+' :: '+await js("document.body.innerText.slice(-1600)"));}
    const read=async()=>(await state()).messages.filter(m=>m.timeline).at(-1)?.timeline;
    async function set(sel,v){
      await js('(()=>{const el='+sel+';const type=el.tagName==="TEXTAREA"?HTMLTextAreaElement:HTMLInputElement;Object.getOwnPropertyDescriptor(type.prototype,"value").set.call(el,'+q(v)+');el.dispatchEvent(new Event("input",{bubbles:true}));})()');
    }
    const findButton=(selector,text)=>'Array.from(('+selector+').querySelectorAll("button")).find(b=>b.textContent.trim()==='+q(text)+'&&!b.disabled)';
    async function active(sel){await wait(()=>js('Boolean('+sel+'&&!('+sel+').disabled)'),sel+' enabled');return click(sel);}
    async function send(){
      const n=(await state()).messages.length;await set('document.querySelector(".steward-footer textarea")',question);
      await active('document.querySelector(".steward-footer form button[type=submit]")');
      await wait(async()=>{const s=await state();return s.messages.length===n+2&&s.messages.at(-1)?.timeline?.project===project;},'ordinary question produces a scoped card');
      const expected=(await state()).messages.filter(m=>m.timeline).length;
      await wait(()=>js('document.querySelectorAll(".project-timeline").length==='+expected),'rendered answer');
    }
    async function snap(name,target=card){
      win.webContents.setZoomFactor(.87);
      await js('('+target+').scrollIntoView({block:"start"})');await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');win.webContents.invalidate();await sleep(160);
      const png=(await win.webContents.capturePage()).toPNG();assert.ok(png.length>13000,'empty screenshot');
      writeFileSync(join(base,name+'.png'),png);
    }
    await wait(()=>js('!!document.querySelector(".steward-footer textarea")'),'chat');
    if(phase==='first'){
      await wait(()=>main.webContents.executeJavaScript('window.allDesktop.getWorkspaceStatus().then(s=>s.sessions===1&&!s.refreshing)'),'isolated source indexed');
      const [it]=await call('workItems',{op:'create',fields:{name:project,intent:'隔离验收：项目记忆与交接',progress,tracks:['software']}});
      await call('workItems',{op:'bind',id:it.id,session:{provider:src.provider,profile:src.profile,nativeId:sid}});
      await call('steward',{op:'ask-enabled',enabled:false});await call('steward',{op:'learning',enabled:true});await send();
      assert.equal((await read()).owner,null,'a recent bound tool is not implicitly assigned');
      await active(inCard('.timeline-history button'));
      await wait(async()=>(await read()).candidates.some(c=>c.value==='Grok Bot'&&c.relation==='previous'),'backfill found only a candidate');
      let v=await read();assert.equal(v.progress.value,progress);assert.ok(!JSON.stringify(v).includes('WrongAssistant'));
      assert.ok(v.reconstruction.enabled&&v.reconstruction.eligible>=1&&v.reconstruction.complete>=1,JSON.stringify(v.reconstruction));
      assert.equal(v.reconstruction.eligible,v.reconstruction.complete+v.reconstruction.partial+v.reconstruction.pending);
      const old=v.candidates.find(c=>c.value==='Grok Bot');assert.equal(old.evidence.kind,'session');assert.match(old.evidence.quote,/雾灯集市之前由 Grok Bot 负责/);
      await click(inCard('.timeline-candidates>summary'));const oldSel='[data-claim="'+old.id+'"]';
      await click(inCard(oldSel+' .timeline-evidence summary'));await wait(()=>js('('+inCard(oldSel+' blockquote')+').checkVisibility()'),'visible quote');
      assert.equal(await js('('+inCard(oldSel+' .timeline-anchor')+').open'),false);
      await active(inCard(oldSel+' .timeline-locate'));await wait(()=>located.length===1,'scoped original session opener');
      assert.deepEqual(located,[sid]);await snap('01-history-source',inCard('.timeline-candidates'));
      await active(findButton(inCard(oldSel),'确认属实'));await wait(async()=>(await read()).previousOwners.some(c=>c.value==='Grok Bot'),'previous owner confirmed');
      await active(findButton(inCard('[data-slot=owner]'),'我来补充'));const editInput=inCard('.timeline-editor .timeline-field input:not([type=date])'),save=inCard('.timeline-editor button[type=submit]');
      await set(editInput,'DSH');await active(save);await wait(async()=>(await read()).owner?.value==='DSH','declared owner');
      await active(inCard('[data-slot=owner] .timeline-correct'));
      await click('Array.from(('+inCard('.timeline-editor')+').querySelectorAll("label")).find(l=>l.textContent.includes("发生了交接")).querySelector("input")');
      await set(editInput,'Codex');await active(save);await wait(async()=>(await read()).owner?.value==='Codex','recorded real handoff');
      assert.ok((await read()).previousOwners.some(c=>c.value==='DSH'));
      await active(inCard('[data-slot=owner] .timeline-correct'));await set(editInput,corrected);await snap('02-correction');
      await active(save);await wait(async()=>(await read()).owner?.value===corrected,'corrected claim saved');
      assert.ok(!(await read()).previousOwners.some(c=>c.value==='Codex'),'wrong owner is not a handoff');
      const dated=(await read()).candidates.find(c=>c.value===undated);assert.equal(dated?.effectiveAt,null);
      await active(findButton(inCard('[data-claim="'+dated.id+'"]'),'确认属实'));
      await wait(async()=>(await read()).undated?.some(c=>c.id===dated.id),'no date: confirmed but not current');
      await assert.rejects(call('steward',{op:'timeline-edit',messageId:1,claimId:old.id,action:'reject',project:'fake'}));
    }else{
      await wait(async()=>Boolean(await read()),'restored live projection');assert.equal((await read()).owner?.value,corrected);
      await send();const v=await read();assert.equal(v.owner.value,corrected);assert.equal(v.progress.value,progress);
      assert.deepEqual(v.previousOwners.map(c=>c.value).sort(),['DSH','Grok Bot']);
      assert.ok(!v.previousOwners.some(c=>c.value==='Codex'));assert.ok(!v.candidates.some(c=>c.value==='Grok Bot'),'accepted archived claim not reoffered');
      for(const m of (await state()).messages.filter(m=>m.timeline))assert.equal(m.timeline.owner.value,corrected,'old messages also project fresh claims');
      for(const s of ['previous','owner','progress']){await click(inCard('[data-slot='+s+'] .timeline-evidence summary'));
        assert.ok(await js('('+inCard('[data-slot='+s+'] blockquote')+').textContent.trim().length>0'),'conclusion has a nonempty quote');
        await click(inCard('[data-slot='+s+'] .timeline-evidence summary'));}
      await click(inCard('[data-slot=owner] .timeline-evidence summary'));
      assert.equal(await js('Boolean('+inCard('[data-slot=owner] .timeline-locate')+')'),false,'user-authored correction has no external opener');
      const msg=(await state()).messages.at(-1);
      await assert.rejects(call('steward',{op:'timeline-locate',messageId:msg.id,claimId:v.owner.id}));assert.equal(located.length,0);
      await snap('03-after-restart');
      const u=v.undated.find(c=>c.value===undated);assert.ok(u);
      const pane='.timeline-undated [data-claim="'+u.id+'"]';await click(inCard('.timeline-undated>summary'));
      await active(inCard(pane+' .timeline-correct'));await set(inCard(pane+' input[type=date]'),'2025-10-15');
      await active(inCard(pane+' .timeline-editor button[type=submit]'));
      await wait(async()=>!(await read()).undated.some(c=>c.id===u.id),'user supplied a real date without changing claim wording');
      assert.equal((await read()).progress.value,progress,'an older confirmed milestone never displaces a newer one');
      // Drive the actual button → IPC → production PNG writer, without a dialog or real user's files.
      const button=inCard('.timeline-export'),feedback=inCard('.timeline-export-receipt');
      assert.equal(await js('('+button+').textContent.trim()'),'导出回答与依据');
      const oldName=exportDir+'-tmp';renameSync(exportDir,oldName);writeFileSync(exportDir,'regular file, cannot save inside');
      try{await active(button);await wait(()=>js('('+feedback+')?.getAttribute("role")==="alert"'),'error near the export button');}
      finally{unlinkSync(exportDir);renameSync(oldName,exportDir);}
      assert.deepEqual(readdirSync(exportDir),[],'no false success written when destination is blocked');
      const prevOpened=await js('('+card+').querySelectorAll("details[open]").length');
      await js('(()=>{const b='+button+';b.click();b.click();})()');
      await wait(()=>js('('+feedback+')?.getAttribute("role")==="status"'),'saved PNG receipt');
      const files=readdirSync(exportDir);assert.equal(files.length,1,'double-click produces exactly one export');
      assert.match(files[0],/\.png$/iu);const pngPath=join(exportDir,files[0]),png=readFileSync(pngPath);
      assert.ok(png.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&png.readUInt32BE(16)>=500&&png.readUInt32BE(20)>png.readUInt32BE(16),'actual portrait PNG');
      assert.ok((await js('('+feedback+').textContent')).includes(pngPath),'shows exact saved file');
      assert.equal(await js('('+card+').querySelectorAll("details[open]").length'),prevOpened,'saving does not unfold chats');
      const fresh=await state();assert.equal(fresh.messages.at(-1).id,msg.id,'export is not another chat message');
      await assert.rejects(call('steward',{op:'timeline-export',messageId:msg.id,path:join(base,'forged.png')}));
      const lastUser=fresh.messages.filter(m=>m.role==='user').at(-1);await assert.rejects(call('steward',{op:'timeline-export',messageId:lastUser.id}));
      assert.deepEqual(readdirSync(exportDir),files,'forged commands did not create a file');
      writeFileSync(join(base,'receipt.json'),JSON.stringify({fixture:true,question,processes:2,previous:v.previousOwners.map(c=>c.value),current:v.owner.value,
        progress:v.progress.value,confirmedHistoricQuote:v.previousOwners.find(c=>c.value==='Grok Bot').evidence.quote,remoteCalls:network,
        evidenceExport:{file:pngPath,width:png.readUInt32BE(16),height:png.readUInt32BE(20),bytes:png.length}},null,2));
    }
    assert.equal(network,0);win.hide();app.quit();
  }
  void run().catch(e=>{console.error(e);app.exit(1);});
}
