// Opt-in Windows acceptance for the real O <-> Codex contact. Not part of CI.
// Three real subscription turns. Never replay an attempt; an unknown is not a pass.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes, createHash} from 'node:crypto';
import {existsSync,mkdirSync, mkdtempSync, readFileSync, writeFileSync, statSync, realpathSync} from 'node:fs';
import {join, dirname, resolve, normalize} from 'node:path';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(import.meta.url), repo=resolve(dirname(script),'..');
const outBase=join(repo,'.local','qa','codex-contact');
const words=['青瓷','琥珀','月白'];
const deny=()=>{throw Error('Outside the Codex contact acceptance scope');};
const writeOnce=(p,value)=>writeFileSync(p,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const sleep=n=>new Promise(r=>setTimeout(r,n));
const flag='--live-three',resume='--continue-exact',replay='--reread-proofs',partial='--capture-received',pre='--preflight-unsent',failed='--capture-stopped',phases=['two','restart'];
const messages=run=>words.map((word,i)=>'O 固定联络验收 '+(i+1)+'/3：本条核对词为「'+word+'-'+run+'」。请在自己的简短回复中带上该核对词；不执行其他任务。');
const help='默认不创建会话或发送消息。仅用户明确同意真实验收后：node scripts/verify-codex-contact.mjs --live-three（两次、结束测试 O、重启测试 O 后第三次；不写规则）。';

function orchestrate(){
  if(process.argv[2]==='--report-evidence'&&process.argv.length===5){
    const out=realpathSync(process.argv[3]),proofDir=realpathSync(process.argv[4]);assert.equal(dirname(out).toLowerCase(),realpathSync(outBase).toLowerCase());
    assert.ok(proofDir===out||dirname(proofDir).toLowerCase()===out.toLowerCase());
    const proofs=[1,2,3].map(n=>{
      const r=read(join(out,'reply-'+n+'.json')),p=read(join(proofDir,'proof-'+n+'.json'));
      assert.equal(p.n,n);assert.equal(p.sessionId,r.sessionId);assert.equal(p.turnId,r.turnId);assert.equal(p.broadcastId,r.broadcastId);
      assert.ok(p.itemId);assert.equal(p.file,'round-'+n+'-original.png');const png=readFileSync(join(proofDir,p.file));
      assert.equal(png.readUInt32BE(0),0x89504e47);assert.equal(createHash('sha256').update(png).digest('hex'),p.sha256);
      return {...p,reply:r.reply,sendPid:r.pid};
    });
    assert.equal(new Set(proofs.map(x=>x.sessionId)).size,1);assert.equal(new Set(proofs.map(x=>x.broadcastId)).size,3);assert.equal(new Set(proofs.map(x=>x.turnId)).size,3);
    const quit=read(join(out,'two-exit.json')),restart=read(join(out,'restart-process.json'));
    assert.equal(quit.exitCode,0);assert.equal(quit.pid,proofs[1].sendPid);assert.equal(restart.pid,proofs[2].sendPid);assert.notEqual(quit.pid,restart.pid);
    writeOnce(join(proofDir,'verified.json'),{quit,restart,firstSendProcess:read(join(out,'two-process.json')),evidence:'Original records reopened in O; exact IDs, checksums and normal exit before third turn',proofs});
    console.log('Verified evidence manifest: '+join(proofDir,'verified.json'));return;
  }
  if(process.argv[2]==='--inspect-receipts'&&process.argv.length===4){
    return (async()=>{
      const out=realpathSync(process.argv[3]);
      assert.equal(dirname(out).toLowerCase(),realpathSync(outBase).toLowerCase());
      const {DatabaseSync}=await import('node:sqlite');
      const db=new DatabaseSync(join(process.env.APPDATA,'ALL','all.sqlite'),{readOnly:true});
      try{for(const n of [1,2,3]){
        const file=join(out,'attempt-'+n+'.json');if(!existsSync(file))continue;
        const {id}=read(file);
        const row=db.prepare('SELECT payload FROM o_broadcast WHERE id=?').get(id);
        const journal=db.prepare('SELECT thread,turn,item,reply_hash FROM o_codex_contact_turn WHERE broadcast=?').get(id);
        const v=row&&JSON.parse(row.payload),chat=v?.targets.find(t=>t.id==='codex')?.chat;
        console.log(JSON.stringify({n,id,phase:v?.phase??null,state:chat?.state??null,note:chat?.note??'',
          reserved:!!journal,thread:journal?.thread??null,turn:journal?.turn??null,item:journal?.item??null,verified:!!journal?.reply_hash}));
      }}finally{db.close();}
    })();
  }
  if([pre,replay,partial,failed].includes(process.argv[2])&&process.argv.length===4){
    return (async()=>{
      const mode=process.argv[2];
      const out=realpathSync(process.argv[3]);
      assert.equal(dirname(out).toLowerCase(),realpathSync(outBase).toLowerCase());
      if(mode===replay)for(const n of [1,2,3])assert.ok(read(join(out,'reply-'+n+'.json')).turnId);
      const {default:electron}=await import('electron');
      const child=spawnSync(electron,[script,'--phase',mode===pre?'preflight':mode===failed?'stopped':mode===partial?'partial':'proofs',out],{stdio:'inherit',windowsHide:true,
        env:{...process.env,O_CONTACT_ACCEPT:mode},timeout:mode===pre?195000:380000});
      assert.equal(child.status,0,'Read-only inspection failed; nothing was sent.');
    })();
  }
  const continuing=process.argv.length===4&&process.argv[2]===resume;
  if(!continuing&&(process.argv.length!==3||process.argv[2]!==flag)){console.log(help);return;}
  assert.equal(process.platform,'win32','Only tested on Windows');
  assert.ok(!process.env.ELECTRON_RUN_AS_NODE,'Electron must run as itself');
  mkdirSync(outBase,{recursive:true});
  const out=continuing?realpathSync(process.argv[3]):mkdtempSync(join(outBase,'run-'));
  assert.equal(dirname(out).toLowerCase(),realpathSync(outBase).toLowerCase());
  if(continuing){assert.ok(read(join(out,'attempt-1.json')).id);assert.ok(!existsSync(join(out,'two-exit.json'))&&!existsSync(join(out,'attempt-3.json')));}
  else {const key=randomBytes(4).toString('hex');writeOnce(join(out,'plan.json'),{key,messages:messages(key),created:new Date().toISOString()});}
  return (async()=>{
    const {default:electron}=await import('electron');
    console.log('Evidence directory:',out);
    for(const phase of continuing?['continue','restart']:phases){
      const stamp=phase==='continue'?mkdtempSync(join(out,'continuation-')):out;
      const child=spawnSync(electron,[script,'--phase',phase,out],{stdio:'inherit',windowsHide:true,
        env:{...process.env,O_CONTACT_ACCEPT:continuing?resume:flag,O_CONTACT_PHASE_DIR:stamp},timeout:800000});
      if(child.status!==0)throw Error('Stopped at '+phase+'; nothing will be resent. See '+out);
      const lifecycle=read(join(stamp,phase+'-will-quit.json'));
      assert.equal(lifecycle.phase,phase,'O must have followed its normal quit path');
      writeOnce(join(out,(phase==='continue'?'two':phase)+'-exit.json'),{phase,pid:lifecycle.pid,exitCode:child.status,at:new Date().toISOString()});
    }
    const rounds=[0,1,2].map((_,i)=>read(join(out,'reply-'+(i+1)+'.json')));
    assert.equal(new Set(rounds.map(r=>r.sessionId)).size,1);
    assert.equal(new Set(rounds.map(r=>r.turnId)).size,3);
    assert.equal(new Set(rounds.map(r=>r.broadcastId)).size,3);
    const proofs=rounds.map((r,i)=>read(join(out,'proof-'+(i+1)+'.json')));
    const firstAttemptProcess=read(join(out,'two-process.json')),before=read(join(out,'two-exit.json')),after=read(join(out,'restart-process.json'));
    assert.notEqual(before.pid,after.pid);
    writeOnce(join(out,'verified.json'),{firstAttemptProcess,before,after,continuedWithoutResending:continuing,rounds:proofs,conditions:'real user database; different O processes; exact original records reopened; no writes to global rules'});
    console.log('Verified one real Codex contact across two O processes. Evidence:',out);
  })();
}

async function inO(app,session){
  const args=process.argv.slice(2),[flagname,phase,raw]=args;
  assert.ok(args.length===3&&flagname==='--phase'&&
    (phases.includes(phase)&&process.env.O_CONTACT_ACCEPT===flag||phase==='proofs'&&process.env.O_CONTACT_ACCEPT===replay||
     phase==='preflight'&&process.env.O_CONTACT_ACCEPT===pre||phase==='stopped'&&process.env.O_CONTACT_ACCEPT===failed||
     ['continue','restart'].includes(phase)&&process.env.O_CONTACT_ACCEPT===resume||phase==='partial'&&process.env.O_CONTACT_ACCEPT===partial));
  const out=realpathSync(raw);
  assert.equal(dirname(out).toLowerCase(),realpathSync(outBase).toLowerCase());
  const {key,messages:bodies}=read(join(out,'plan.json'));
  assert.match(key,/^[a-f0-9]{8}$/);assert.deepEqual(bodies,messages(key));
  const slots=phase==='two'?[1,2]:phase==='continue'?(existsSync(join(out,'attempt-2.json'))?[]:[2]):phase==='restart'?[3]:[],
    aux=!phases.includes(phase)&&phase!=='continue',
    proofDir=aux?mkdtempSync(join(out,phase+'-')):phase==='continue'?realpathSync(process.env.O_CONTACT_PHASE_DIR):out;
  if(phase==='continue')assert.equal(dirname(proofDir).toLowerCase(),out.toLowerCase());
  if(phase==='restart'){
    assert.equal(read(join(out,'two-exit.json')).exitCode,0);
    assert.notEqual(read(join(out,'two-exit.json')).pid,process.pid);
    for(const n of [1,2])assert.ok(read(join(out,'reply-'+n+'.json')).turnId);
  }
  writeOnce(join(proofDir,phase+'-process.json'),{pid:process.pid,at:new Date().toISOString(),phase});
  // Only the broadcast SQL ledger and its own Codex workspace are shared with desktop O.
  // All other O data, the renderer, shortcuts, and all source integrations remain isolated.
  const userData=realpathSync(join(app.getPath('appData'),'ALL'));
  assert.equal(normalize(userData).toLowerCase(),normalize(join(process.env.APPDATA,'ALL')).toLowerCase());
  const realDb=join(userData,'all.sqlite');assert.ok(statSync(realDb).isFile());
  const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
  const {createCodexContact}=await import('../dist/desktop/main/codex-contact.mjs');
  const {BroadcastService}=await import('../dist/desktop/main/broadcast-service.mjs');
  const {broadcastChatCapability}=await import('../dist/desktop/main/broadcast-delivery.mjs');
  const {defaultLaunchPorts}=await import('../dist/desktop/main/launch/codex.mjs');
  const {DatabaseSync}=await import('node:sqlite');
  configureDesktop(join(aux?proofDir:out,'qa-profile'));await app.whenReady();
  app.on('browser-window-created',(_,w)=>{
    w.show=()=>{};w.showInactive=()=>{};w.focus=()=>{};
    w.setFocusable(false);w.setSkipTaskbar(true);w.setIgnoreMouseEvents(true);w.webContents.setBackgroundThrottling(false);
  });
  const ledger=new DatabaseSync(realDb,{readOnly:aux});ledger.exec('PRAGMA busy_timeout=5000');
  const ports={discoverCodex:async()=>(await defaultLaunchPorts().discover()).codex,workspace:join(userData,'broadcast-workspace'),
    systemRoute:()=>session.fromPartition('all-local').resolveProxy('https://chatgpt.com')};
  const shortcut={register:()=>false,unregister(){}};
  // An empty fixed sources list isolates other integrations without activating
  // the special demo UI (fixtureSources would deliberately hide all contact controls).
  const common={show:false,sources:[],shortcutPort:shortcut,stewardShortcutPort:shortcut,
    stewardModels:{options:[],defaultModel:null,catalogNote:'QA'},stewardEngine:deny};
  if(phase==='stopped'){
    const n=[3,2,1].find(x=>existsSync(join(out,'attempt-'+x+'.json')));assert.ok(n);
    const id=read(join(out,'attempt-'+n+'.json')).id;const svc=new BroadcastService(ledger,{verify:deny});
    const ro={close:()=>svc.close(),execute:(c,owner)=>{if(c?.op!=='latest'&&!(c?.op==='get'&&c.id===id))return deny();
      return svc.execute({op:'get',id},owner);}};
    const {openSteward,stewardWindow}=await startDesktop({...common,broadcastService:ro});await openSteward();
    const w=stewardWindow();w.setContentSize(900,860);assert.ok(!w.isVisible());
    const js=s=>w.webContents.executeJavaScript(s);
    await js('document.querySelector("[data-bc-entry]").click()');
    for(let i=0;i<70&&!await js('!!document.querySelector(".bc-original blockquote")');i++)await sleep(130);
    assert.equal(await js('document.querySelector(".bc-original blockquote")?.textContent'),bodies[n-1]);
    const row=JSON.parse(ledger.prepare('SELECT payload FROM o_broadcast WHERE id=?').get(id).payload);
    const chat=row.targets.find(t=>t.id==='codex')?.chat;assert.ok(['unknown','failed','unavailable'].includes(chat?.state));
    const diagnostic=await js('document.querySelector(\'[data-bc-target="codex"]\')?.innerText');
    assert.ok(diagnostic.includes(chat.note));
    const box=await js('(()=>{const a=document.querySelector(".bc-original").getBoundingClientRect(),b=document.querySelector(".bc-targets").getBoundingClientRect();if(a.top<0||b.bottom>innerHeight)throw Error("Cannot frame receipt");const x=Math.max(0,Math.floor(a.left-8)),y=Math.max(0,Math.floor(a.top-8));return {x,y,width:Math.min(innerWidth-x,Math.ceil(b.right+8)-x),height:Math.min(innerHeight-y,Math.ceil(b.bottom+8)-y)};})()');
    const png=(await w.webContents.capturePage(box,{stayHidden:true,stayAwake:true})).toPNG();
    assert.ok(png.length>7000);assert.equal(w.isVisible(),false);
    writeFileSync(join(proofDir,'unverified-o-receipt.png'),png,{flag:'wx'});
    writeOnce(join(proofDir,'observed.json'),{id,n,chatState:chat.state,note:chat.note,at:new Date().toISOString(),filename:'unverified-o-receipt.png'});
    console.log('Observed actual unfinished receipt; not a success screenshot: '+proofDir);
    app.once('will-quit',()=>ledger.close());return;
  }
  if(phase==='preflight'){
    const id=read(join(out,'attempt-1.json')).id;
    const v=JSON.parse(ledger.prepare('SELECT payload FROM o_broadcast WHERE id=?').get(id).payload);
    const row=ledger.prepare('SELECT count(*) n FROM o_codex_contact_turn WHERE broadcast=?').get(id);
    assert.equal(row.n,0,'A turn may have been attempted: no new sends are permitted');
    assert.equal(v.targets[0].chat.state,'failed');assert.match(v.targets[0].chat.note,/没有发送/);
    const {openSteward,stewardWindow}=await startDesktop({...common,broadcastService:{execute:deny,close(){}}});
    await openSteward();assert.equal(stewardWindow().isVisible(),false);
    const {createCodexContactTransport}=await import('../dist/desktop/main/codex-contact-transport.mjs');
    const {loopbackSystemProxy}=await import('../dist/desktop/main/steward.mjs');
    const route=await ports.systemRoute().catch(()=>'UNKNOWN'),proxyClass=loopbackSystemProxy(route)?'system-loopback':route==='DIRECT'?'system-direct':'other-or-unavailable';
    const started=Date.now();
    const result=await createCodexContactTransport(ports).preflight();
    const report={broadcastId:id,contactJournalRows:row.n,previouslySent:false,accountCheck:result.ok,note:result.note,
      elapsedMs:Date.now()-started,proxyClass,at:new Date().toISOString(),surface:'running O with hidden steward renderer'};
    writeOnce(join(proofDir,'account-probe.json'),report);console.log(JSON.stringify(report),proofDir);
    ledger.close();assert.equal(result.ok,true,'No verified subscription route; nothing was sent: '+String(result.note??''));
    return;
  }
  const contact=createCodexContact(ledger,ports);
  let expecting=null,permittedIds=new Set();
  const bc=new BroadcastService(ledger,{
    rules:()=>[],chat:async id=>{assert.equal(id,'codex');const c=await broadcastChatCapability(id,ports);
      return {state:c.canSend?'ready':'unavailable',note:c.detail,stamp:c.stamp};},
    confirm:async(body,targets)=>{assert.equal(body,expecting?.text);assert.deepEqual(targets.map(t=>t.id),['codex']);
      assert.ok(targets.every(t=>!['ready','pending','written'].includes(t.rule.state)));return true;},
    deliver:async(req,signal)=>{assert.equal(req.target,'codex');assert.equal(req.text,expecting?.text);assert.equal(req.broadcastId,expecting.id);
      assert.ok(!permittedIds.has(req.broadcastId));permittedIds.add(req.broadcastId);return contact.deliver(req,signal);},
    proof:contact.proof,recover:contact.recover,recoveryThread:contact.recoveryThread,write:deny,verify:deny
  });
  const {openSteward,stewardWindow}=await startDesktop({...common,broadcastService:bc});
  await openSteward();const w=stewardWindow();w.setAlwaysOnTop(false);w.setContentSize(930,920);
  assert.equal(w.isVisible(),false,'Never bring a desktop window to the foreground');
  const dom=s=>w.webContents.executeJavaScript(s),q=JSON.stringify;
  const el=s=>'document.querySelector('+q(s)+')',has=s=>dom('!!'+el(s)),text=s=>dom(el(s)+'?.textContent??""');
  const call=c=>dom('window.allDesktop.broadcast('+q(c)+')');
  const wait=async(fn,error,ms=18000)=>{const end=Date.now()+ms;while(Date.now()<end){const v=await fn();if(v)return v;await sleep(150);}throw Error(error);};
  if(phase==='continue'){
    const previous=existsSync(join(out,'attempt-2.json'))?[1,2]:[1];
    for(const n of previous){
      const attempt=read(join(out,'attempt-'+n+'.json')),v=await call({op:'get',id:attempt.id});
      assert.equal(v.body,bodies[n-1]);assert.equal(v.id,attempt.id);assert.equal(v.contactOnly,true);
      const receipt=v.targets.find(t=>t.id==='codex');assert.ok(receipt?.selected&&!['ready','pending','written'].includes(receipt.rule.state));
      const r=receipt.chat.state==='replied'?v:await call({op:'contact-recover',id:attempt.id});
      const t=r.targets.find(t=>t.id==='codex')?.chat;
      assert.equal(t?.state,'replied','Recovery did not verify; no new message sent');assert.ok(t.turnId&&t.sessionId&&t.reply);
      const fresh=await call({op:'contact-proof',id:attempt.id});
      assert.equal(fresh.proof.body,bodies[n-1]);assert.equal(fresh.proof.broadcastId,attempt.id);
      assert.equal(fresh.proof.sessionId,t.sessionId);assert.equal(fresh.proof.turnId,t.turnId);assert.equal(fresh.proof.reply,t.reply);
      if(n>1)assert.equal(t.sessionId,read(join(out,'reply-1.json')).sessionId);
      const path=join(out,'reply-'+n+'.json');
      if(!existsSync(path))writeOnce(path,{n,broadcastId:attempt.id,sessionId:t.sessionId,turnId:t.turnId,itemId:fresh.proof.itemId,
        reply:t.reply,pid:attempt.pid,recoveredPid:process.pid,at:new Date().toISOString()});
      else assert.equal(read(path).turnId,t.turnId);
      console.log('Read-only reverified original '+n+'/3, no second send.');
    }
  }
  for(const n of slots){
    const body=bodies[n-1];
    const draft=await call({op:'contact-preview',text:body});
    assert.equal(draft.body,body);assert.equal(draft.phase,'draft');assert.equal(draft.contactOnly,true);
    assert.equal(draft.targets.length,1);assert.equal(draft.targets[0].id,'codex');assert.equal(draft.targets[0].chat.state,'ready');
    assert.ok(!['ready','pending','written'].includes(draft.targets[0].rule.state));
    expecting={text:body,id:draft.id};
    writeOnce(join(out,'attempt-'+n+'.json'),{id:draft.id,n,at:new Date().toISOString(),pid:process.pid});
    // One and only one invocation. Never retry even on a timeout or partial result.
    await call({op:'confirm',id:draft.id,targets:['codex']});
    let done=await wait(async()=>{
      const r=await call({op:'get',id:draft.id});assert.equal(r.id,draft.id);return r.phase==='done'?r:null;
    },'No terminal receipt for broadcast '+n+'; will not retry',315000);
    if(done.targets.find(t=>t.id==='codex')?.chat.state==='unknown')done=await call({op:'contact-recover',id:draft.id});
    const t=done.targets.find(t=>t.id==='codex');
    if(t?.chat.state!=='replied')throw Error('No verified reply for broadcast '+n+': '+t?.chat.state+' '+(t?.chat.note??'').slice(0,300));
    assert.ok(permittedIds.has(draft.id)&&t.chat.sessionId&&t.chat.turnId&&t.chat.reply);
    if(n>1)assert.equal(read(join(out,'reply-1.json')).sessionId,t.chat.sessionId);
    assert.ok(!['ready','pending','written'].includes(t.rule.state));
    writeOnce(join(out,'reply-'+n+'.json'),{n,broadcastId:draft.id,sessionId:t.chat.sessionId,turnId:t.chat.turnId,
      ...(t.chat.itemId?{itemId:t.chat.itemId}:{}),reply:t.chat.reply,at:new Date().toISOString(),pid:process.pid});
    console.log('Verified receipt '+n+'/3.');expecting=null;
  }
  if(phase==='restart'||phase==='proofs'||phase==='partial'){
    const entry='[data-bc-entry]',history='.bc-history select',open='[data-bc-proof-toggle]';
    await wait(()=>dom('!!'+el(entry)+' && !'+el(entry)+'.disabled'),'No enabled history entry');await dom(el(entry)+'.click()');
    await wait(async()=>{if(await has(history))return true;const error=await text('.bc-footer [role=alert]');if(error)throw Error('Cannot load own receipt: '+error.slice(0,280));return false;},'No receipt selector');
    const rounds=phase==='partial'?[1,2,3].filter(i=>existsSync(join(out,'reply-'+i+'.json'))):[1,2,3];assert.ok(rounds.length);
    // Keep Chromium's frame source live without showing an OS window. Its last
    // hidden compositor surface may still contain the loading button even
    // after React has committed the authenticated proof to the DOM.
    w.webContents.beginFrameSubscription(false,()=>{});
    for(const n of rounds){
      const r=read(join(out,'reply-'+n+'.json'));
      await dom('(()=>{const e='+el(history)+'; e.value='+q(r.broadcastId)+'; if(e.value!=='+q(r.broadcastId)+')throw Error("Not selectable");e.dispatchEvent(new Event("change",{bubbles:true}));})()');
      await wait(async()=>await text('.bc-original blockquote')===bodies[n-1]&&await has(open),'Wrong history selection');
      await w.webContents.capturePage(undefined,{stayHidden:false,stayAwake:true});assert.equal(w.isVisible(),false);
      await dom(el(open)+'.click()');
      const panel='[data-bc-proof][data-broadcast-id="'+r.broadcastId+'"]';
      await wait(async()=>{if(await has(panel))return true;const alert=await text('.bc-footer [role=alert]');
        if(alert)throw Error('Cannot verify original '+n+': '+alert.slice(0,280));return false;},
        'No opened exact proof for round '+n,115000);
      assert.equal(await text('[data-bc-proof-body]'),bodies[n-1]);assert.equal(await text('[data-bc-proof-thread]'),r.sessionId);
      assert.equal(await text('[data-bc-proof-turn]'),r.turnId);
      const original=await text('[data-bc-proof-reply]'),item=await text('[data-bc-proof-item]');
      assert.ok(original.includes(r.reply),'The original must contain the receipt reply, not an invented summary');assert.ok(item.trim());
      if(r.itemId)assert.equal(item,r.itemId);
      const box=await dom('(async()=>{const p='+el(panel)+';p.scrollIntoView({block:"center",behavior:"instant"});await new Promise(r=>setTimeout(r,50));const b=p.getBoundingClientRect();const x=Math.max(0,Math.floor(b.x-6)),y=Math.max(0,Math.floor(b.y-6));if(b.top<0||b.bottom>innerHeight+1)throw Error("Proof does not fit");return {x,y,width:Math.min(innerWidth-x,Math.ceil(b.right+6)-x),height:Math.min(innerHeight-y,Math.ceil(b.bottom+6)-y)};})()');
      let png;
      for(let frame=0;frame<28;frame++){
        await sleep(250);w.webContents.invalidate();
        const shot=await w.webContents.capturePage(box,{stayHidden:false,stayAwake:true});
        const bytes=shot.toPNG();if(bytes.length<55000)continue;
        // Require the proof's green left border in the TOP and BOTTOM of
        // the card, not the identically coloured but short loading/receipt lane.
        const pix=shot.resize({width:320,height:180}).toBitmap();
        const matches=(y)=>{for(let x=1;x<9;x++){const i=(320*y+x)*4;
          if(pix[i+1]>pix[i+2]+18&&pix[i+1]>pix[i]+8&&pix[i+1]<170)return true;
        }return false;};
        if(![6,20,45,90,145,171].every(matches))continue;
        png=bytes;break;
      }
      assert.ok(png,'No composed, fully expanded proof image; refuse stale frame');
      assert.equal(png.readUInt32BE(0),0x89504e47);assert.ok(png.length>7000);assert.equal(w.isVisible(),false);
      const filename='round-'+n+'-original.png';writeFileSync(join(proofDir,filename),png,{flag:'wx'});
      writeOnce(join(proofDir,'proof-'+n+'.json'),{n,broadcastId:r.broadcastId,sessionId:r.sessionId,turnId:r.turnId,itemId:item,
        source:'O original proof opened in freshly started app; native reread',file:filename,sha256:createHash('sha256').update(png).digest('hex'),observedAt:new Date().toISOString()});
      console.log('Opened original '+n+'/3; saved screenshot '+join(proofDir,filename));
    }
    w.webContents.endFrameSubscription();
  }
  assert.equal(permittedIds.size,slots.length);
  app.once('will-quit',()=>{ledger.close();writeOnce(join(proofDir,phase+'-will-quit.json'),{phase,pid:process.pid,at:new Date().toISOString()});});
}
if(!process.versions.electron){
  await orchestrate();
}else{
  const {app,session}=await import('electron');
  inO(app,session).then(()=>app.quit(),err=>{console.error(err?.stack??String(err));app.exit(1);});
}
