// Real Electron renderer -> preload -> desktop IPC -> topic service -> native
// Antigravity DB/artifact layout. Synthetic profile; no live account or mouse.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';

const path=fileURLToPath(import.meta.url),shots=fileURLToPath(new URL('../.local/qa/topic-metadata/',import.meta.url));
const original='查找反重力里关于名片设计的会话',privateText='NEVER_INCLUDE_SYNTHETIC_CONTENT';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
if(!process.versions.electron){
  const {test}=await import('node:test');
  test('O composer: cancel never reads extra metadata; a new one-time approval finds original by a deliverable filename and shows its exact locator',{skip:process.platform!=='win32',timeout:75000},()=>{
    const root=mkdtempSync(join(tmpdir(),'o-topic-metadata-')),home=join(root,'home');
    const roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local');
    for(const d of [roaming,local,join(home,'Desktop'),join(home,'Documents'),shots])mkdirSync(d,{recursive:true});
    const result=spawnSync(fileURLToPath(new URL('../node_modules/electron/dist/electron.exe',import.meta.url)),[path],{timeout:65000,windowsHide:true,encoding:'utf8',
      env:{SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,USERPROFILE:home,HOME:home,APPDATA:roaming,LOCALAPPDATA:local,TEMP:root,TMP:root,O_METADATA_SYNTHETIC:root}});
    assert.equal(result.status,0,[result.error?.message,result.stderr,result.stdout].filter(Boolean).join('\n'));
    const png=readFileSync(join(shots,'synthetic-result.png'));assert.equal(png.readUInt32BE(0),0x89504e47);assert.ok(png.length>8000);
    console.log('Screenshot (synthetic data, actual O renderer): '+join(shots,'synthetic-result.png'));
  });
}else{
  const {app}=await import('electron');
  async function run(){
    const base=process.env.O_METADATA_SYNTHETIC;assert.ok(base);const home=process.env.USERPROFILE;
    const root=join(base,'agy'),profile='qa-only',source={provider:'antigravity',root,profile};
    const primary={id:randomUUID(),title:'跨境印刷工艺研究'},secondary={id:randomUUID(),title:'实验记录 · 九月'},noise={id:randomUUID(),title:'工具界面小修'};
    const names=['studio_business_card_front.png','studio_business_card_back_v2.png','business_card_showcase.html'];
    const subtitle='测试-电子名片-正反合图.png';
    mkdirSync(root);const native=new DatabaseSync(join(root,'conversation_summaries.db'));
    native.exec('CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,title TEXT,preview TEXT,last_modified_time TEXT,nesting_depth INTEGER,killed INTEGER,raw_summary TEXT)');
    const put=native.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,0,0,?)');
    for(const [i,s] of [primary,secondary,noise].entries()){
      put.run(s.id,s.title,i===1?'验证名片设计流程；'+privateText:'常规记录','2026-11-0'+(1+i)+'T12:00:00Z','名片设计 '+privateText);
    }
    native.close();
    const place=(id,file)=>{const d=join(root,'brain',id);mkdirSync(d,{recursive:true});writeFileSync(join(d,file),privateText+' 名片设计');};
    for(const n of names)place(primary.id,n);
    const nested=join(root,'brain',secondary.id,'scratch','card_test');mkdirSync(nested,{recursive:true});writeFileSync(join(nested,subtitle),privateText);
    place(noise.id,'card_UI_design.md');

    // Detect accidental previews/raw fields before the one-shot grant, not just accidental UI display.
    let phase='before grant';const unexpected=[],net=[],model=[],decision=[],previewQueries=[];
    const prep=DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare=function(sql,...args){
      if(/\bselect\b/i.test(sql)&&/\bfrom\s+["'`\[]?conversation_summaries\b/i.test(sql)){
        if(/\braw_summary\b|\bselect\s+\*/i.test(sql)){unexpected.push('raw record query');throw Error('raw summary forbidden');}
        if(/\bpreview\b/i.test(sql)){previewQueries.push(phase);if(phase!=='authorized'){unexpected.push('preview before consent');throw Error('preview before consent');}}
      }
      return prep.call(this,sql,...args);
    };
    const brain=resolve(join(root,'brain')),under=p=>typeof p==='string'&&(resolve(p)===brain||resolve(p).startsWith(brain+sep));
    const listings=[];
    for(const method of ['opendirSync','readdirSync','openSync','readFileSync']){
      const fn=fs[method];
      fs[method]=function(p,...args){
        if(under(p)){
          const listing=method==='opendirSync'||method==='readdirSync';
          if(!listing||phase!=='authorized'){unexpected.push(method+' '+phase);throw Error('artifact body or unapproved traversal');}
          listings.push(phase);
        }
        return fn.call(this,p,...args);
      };
    }
    syncBuiltinESMExports();
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    configureDesktop(join(base,'profile'));app.setPath('desktop',join(home,'Desktop'));app.setPath('documents',join(home,'Documents'));
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.setFocusable(false);w.setOpacity(0);w.setSkipTaskbar(true);w.setIgnoreMouseEvents(true);w.webContents.setBackgroundThrottling(false);});
    const port={register:()=>false,unregister(){}};
    const {win,openSteward,stewardWindow}=await startDesktop({show:false,sources:[source],shortcutPort:port,stewardShortcutPort:port,
      io:{observeRequest(url){if(/^(?:https?|wss?):/i.test(url))net.push(url);}},
      topicMetadataFixture:{confirm:async()=>{const answer=decision.shift();assert.ok(answer,'不该额外询问或静默授权');phase=answer==='cancel'?'cancelled':'authorized';return answer;}},
      stewardModels:{options:[],defaultModel:null,catalogNote:'QA'},stewardEngine:async()=>{model.push('engine');throw Error('unexpected model');},
      stewardApiFetch:async()=>{model.push('fetch');throw Error('unexpected model API');},
      launchPorts:new Proxy({},{get:(_,method)=>()=>{unexpected.push('OS '+String(method));throw Error('No operating-system launch');}})});
    await openSteward();const w=stewardWindow();w.setAlwaysOnTop(false);w.setContentSize(940,910);w.showInactive();
    const js=s=>w.webContents.executeJavaScript(s),state=()=>js("window.allDesktop.steward({op:'state'})");
    const until=async(fn,label)=>{for(let i=0;i<180;i++){if(await fn())return;await pause(40);}throw Error(label+': '+await js('document.body.innerText.slice(-1400)'));};
    await until(()=>win.webContents.executeJavaScript('window.allDesktop.getWorkspaceStatus().then(s=>s.sessions===3)'),'fixture indexed');
    await until(()=>js("!!document.querySelector('.steward-footer textarea')"),'composer');
    async function send(){
      const previous=(await state()).messages.at(-1)?.id??0;
      await js("(()=>{const el=document.querySelector('.steward-footer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,"+JSON.stringify(original)+");el.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await until(()=>js("document.querySelector('.steward-footer button[type=submit]')?.disabled===false"),'ready to submit');
      await js("document.querySelector('.steward-footer button[type=submit]').click()");
      await until(async()=>{const pair=(await state()).messages.slice(-2);return pair[0]?.id>previous&&pair[0].text===original&&pair[1]?.role==='assistant';},'persisted pair');
      return (await state()).messages.at(-1);
    }
    decision.push('cancel');const cancelled=await send();assert.equal(cancelled.origin?.kind,'local');assert.equal(decision.length,0);
    assert.deepEqual(previewQueries,[]);assert.ok(!cancelled.suggestions?.length&&!cancelled.suggestion);
    assert.ok(!cancelled.text.includes(primary.title)&&!cancelled.text.includes(subtitle));
    decision.push('once');const answer=await send();assert.equal(answer.origin?.kind,'local');assert.equal(decision.length,0);
    const links=answer.suggestions??(answer.suggestion?[answer.suggestion]:[]);
    assert.deepEqual(links.map(l=>l.title),[primary.title,secondary.title]);assert.ok(links.every(l=>l.provider==='antigravity'));
    assert.ok(names.some(n=>answer.text.includes(n)));assert.ok(answer.text.includes(subtitle));
    assert.ok(answer.text.includes(primary.id)&&answer.text.includes(secondary.id));assert.ok(!answer.text.includes(noise.title)&&!answer.text.includes(privateText));
    const buttons="[...document.querySelectorAll('.steward-message.assistant')].at(-1)?.querySelectorAll('.steward-resume')";
    await until(()=>js('('+buttons+')?.length===2'),'independent session buttons');
    await js("[...document.querySelectorAll('.steward-message.assistant')].at(-1)?.scrollIntoView({block:'center'})");
    await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await pause(300);
    const png=(await w.webContents.capturePage()).toPNG();assert.ok(png.length>8000);writeFileSync(join(shots,'synthetic-result.png'),png);
    for(const s of [secondary,primary]){
      await js('Array.from('+buttons+').find(b=>b.textContent.includes('+JSON.stringify(s.title)+')).click()');
      await until(()=>js('document.querySelector(".steward-feedback")?.textContent.includes('+JSON.stringify(s.id)+')'),'original ID '+s.title);
    }
    phase='expired';decision.push('cancel');const again=await send();
    assert.equal(decision.length,0);assert.ok(!again.suggestions?.length&&!again.suggestion);
    decision.push('remember');const remembered=await send();assert.ok(remembered.text.includes(primary.id));
    assert.equal((await state()).remembersTopicMetadata,true);
    // Empty decision queue: no modal on the following request after explicit opt-in.
    assert.ok((await send()).text.includes(primary.id));
    await js("[...document.querySelectorAll('button')].find(b=>b.textContent.startsWith('本机简报')).click()");
    const off="[...document.querySelectorAll('button')].find(b=>b.textContent.includes('关闭反重力会话预览与产物名检索授权'))";
    await until(()=>js('!!('+off+')'),'specific revoke button');
    await js(off+'.click()');await until(async()=>(await state()).remembersTopicMetadata===false,'revoked');phase='revoked';
    const hidden=(await state()).messages.find(m=>m.id===remembered.id);
    assert.ok(hidden&&!hidden.suggestion&&!hidden.suggestions?.length&&!hidden.text.includes(primary.id)&&!hidden.text.includes(subtitle));
    decision.push('cancel');assert.ok(!(await send()).suggestion);assert.equal(decision.length,0);
    assert.ok(previewQueries.length&&previewQueries.every(v=>v==='authorized'));assert.ok(listings.length>0);
    assert.deepEqual(unexpected,[]);assert.deepEqual(model,[]);assert.deepEqual(net,[]);
    console.log('PASS: cancel -> scoped one-shot -> exact linked IDs -> consent expired.');app.quit();
  }
  void run().catch(e=>{console.error(e);app.exit(1);});
}
