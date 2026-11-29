// Starts the actual candidate executable with Electron's bundled Node engine.
// No AI client, quota, keyboard, private profiles, logs or networking are used.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const self=fileURLToPath(import.meta.url),repo=fileURLToPath(new URL('../',import.meta.url));
const settlement=(key,rev=0)=>['【ALL 任务结算卡 v1 · '+key+'】','1. 时间：开工未回报；首交未回报；耗时未回报',
  '2. 自评分：87/100｜已验证模拟交付，不代表用户验收','3. 消耗 token：未回报','4. 结果与证据：仅测试代理的合成验收卡',
  '5. 人类评分：待你评分','6. 状态与返工：已交付待验收｜'+rev].join('\n');
const rpc=(id,method,params)=>({jsonrpc:'2.0',...(id===undefined?{}:{id}),method,...(params?{params}:{})});
const addr=p=>pathToFileURL(p).href;

async function childMain(){
  const [, , , mode,app,fake]=process.argv;
  const main=path.join(app,'dist','desktop','main');
  const {openWorkspace}=await import(addr(path.join(main,'db','workspace.mjs')));
  const {SettlementService}=await import(addr(path.join(main,'settlement-service.mjs')));
  const work=openWorkspace(path.join(fake,'all.sqlite'));
  let copied;
  const service=new SettlementService(work,path.join(fake,'settlement.sqlite'),()=>[],fake,true,x=>{copied=x;});
  let result;
  try{
    if(mode==='enroll'){
      await service.execute({op:'inbox',provider:'claude',enabled:true});
      await service.execute({op:'inbox',provider:'grokbot',enabled:true});
      const after=await service.execute({op:'claude-connector',enabled:true});assert.equal(after.claudeConnector.state,'installed');
      await service.execute({op:'copy-inbox',provider:'grokbot',format:'rule'});
      // Use the actual generated instructions/config, not a hand-built bridge command.
      const cmd=copied.split('\n').filter(l=>l.startsWith('{')).map(l=>{try{return JSON.parse(l);}catch{return null;}})
        .find(v=>v&&v.command&&v.args?.includes('--submit'));
      assert.ok(cmd,'Grok rule includes actual one-shot command');
      result={grok:cmd,paths:after.inboxes.filter(x=>['grokbot','claude'].includes(x.provider)).map(x=>x.path),total:after.total};
    }else if(mode==='background'){
      service.background();
      let state;
      const deadline=Date.now()+5000;
      do{
        state=await service.execute({op:'status'});
        if(state.total===2)break;
        await new Promise(r=>setTimeout(r,50));
      }while(Date.now()<deadline);
      assert.equal(state.total,2,'background must drain even with zero transcript collectors enabled');
      assert.equal(service.pendingRatings(),0);assert.equal(state.scoring.defaultedCount,2);assert.equal(state.scoring.humanCount,0);
      const c=state.cards.find(x=>x.provider==='claude');
      assert.ok(c);assert.equal(c.humanScore,null);assert.equal(c.profile,'agent-inbox:v1');assert.equal(c.selfScore,87);
      assert.equal(c.effectiveScore,87);assert.equal(c.scoreSource,'self-default');
      const s=await service.execute({op:'rate',id:c.id,score:91,status:'accepted',revision:c.revision});
      result={cards:s.cards,pending:service.pendingRatings(),connections:s.inboxes.filter(x=>x.enabled)};
    }else if(mode==='replay'){
      const s=await service.execute({op:'refresh'});result={cards:s.cards,pending:service.pendingRatings(),connections:s.inboxes.filter(x=>x.enabled)};
    }else if(mode==='revoke'){
      const s=await service.execute({op:'inbox',provider:'grokbot',enabled:false});result={cards:s.cards,enabled:s.inboxes.find(x=>x.provider==='grokbot').enabled};
    }else throw Error('Unknown synthetic fixture phase');
    process.stdout.write(JSON.stringify(result));
  }finally{service.close();work.close();}
}
if(process.argv[2]==='--settlement-e2e-child'){
  await childMain();
}else{
  test('packaged O.exe: Claude Desktop MCP + Grok local command queue offline, auto-collect after restart, preserve human score on retry, revoke without cloud', {timeout:60000}, t=>{
    const release=JSON.parse(fs.readFileSync(path.join(repo,'release','LATEST.json'),'utf8'));
    const exe=release.exe,app=path.join(path.dirname(exe),'resources','app');
    const bridge=path.join(app,'integrations','settlement-bridge','server.cjs');
    assert.ok(fs.statSync(bridge).isFile(),'latest release must include its actual bridge');
    const root=fs.realpathSync(os.tmpdir()),fake=fs.mkdtempSync(path.join(root,'all-e2e-settle-'));
    t.after(()=>{const rel=path.relative(root,fake);assert.match(rel,/^all-e2e-settle-[a-zA-Z0-9]+$/u);fs.rmSync(fake,{force:true,recursive:true,maxRetries:5});});
    const roaming=path.join(fake,'AppData','Roaming'),local=path.join(fake,'AppData','Local'),claude=path.join(roaming,'Claude');
    fs.mkdirSync(claude,{recursive:true});fs.mkdirSync(local,{recursive:true});
    const config=path.join(claude,'claude_desktop_config.json'),sentinel=path.join(claude,'untouched.txt');
    fs.writeFileSync(config,'{"existing":9007199254740993123,"mcpServers":{"leave-me":{"command":"nonexistent-fixture"}}}');
    fs.writeFileSync(sentinel,'isolated');
    const env={...process.env,ELECTRON_RUN_AS_NODE:'1',APPDATA:roaming,LOCALAPPDATA:local,USERPROFILE:fake,HOME:fake,ALL_DATA_DIR:fake};
    function run(program,args,input,overrides={}){
      assert.equal(path.resolve(program).toLowerCase(),path.resolve(exe).toLowerCase());
      const r=spawnSync(program,args,{cwd:fake,windowsHide:true,encoding:'utf8',env:{...env,...overrides},input,timeout:12000});
      assert.ifError(r.error);return r;
    }
    function phase(mode){
      const r=run(exe,[self,'--settlement-e2e-child',mode,app,fake],'');
      assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
    }
    const registration=phase('enroll');assert.equal(registration.total,0);
    const configText=fs.readFileSync(config,'utf8');assert.ok(configText.includes('9007199254740993123'));
    const cfg=JSON.parse(configText).mcpServers;assert.equal(cfg['leave-me'].command,'nonexistent-fixture');
    const cc=cfg['all-task-settlement'],gc=registration.grok;
    for(const c of [cc,gc]){
      assert.equal(c.args[0],bridge);assert.equal(c.args[1],'--inbox');
      assert.ok(registration.paths.includes(c.args[2]));assert.ok(path.relative(fake,c.args[2]).split(path.sep).every(x=>x!=='..'));
      assert.equal(c.env.ELECTRON_RUN_AS_NODE,'1');
    }
    assert.notEqual(cc.args[2],gc.args[2]);assert.deepEqual(gc.args.slice(3),['--submit']);
    function fromClaude(){
      const r=run(cc.command,cc.args,[
        rpc(1,'initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'claude-desktop-fixture',version:'1'},capabilities:{}}),
        rpc(undefined,'notifications/initialized'),rpc(2,'tools/list'),
        rpc(3,'tools/call',{name:'submit_task_card',arguments:{session_id:'chat-shared',card:settlement('same-task')}})
      ].map(v=>JSON.stringify(v)).join('\n')+'\n',cc.env);
      assert.equal(r.status,0,r.stderr);const out=r.stdout.trim().split('\n').map(l=>JSON.parse(l));
      assert.equal(out[0].result.protocolVersion,'2025-11-25');assert.deepEqual(out[1].result.tools.map(x=>x.name),['submit_task_card']);
      assert.equal(out[2].result.isError,false);return JSON.parse(out[2].result.content[0].text);
    }
    function fromGrok(rev=0){
      return run(gc.command,gc.args,JSON.stringify({session_id:'chat-shared',card:settlement('same-task',rev)}),gc.env);
    }
    // App is shut down: both filings must survive on disk, not claim to be accepted.
    assert.equal(fromClaude().status,'queued');const g=fromGrok();assert.equal(g.status,0,g.stderr);assert.equal(JSON.parse(g.stdout).status,'queued');
    let s=phase('background');
    assert.deepEqual(s.cards.map(c=>c.provider).sort(),['claude','grokbot']);assert.equal(s.pending,0);
    assert.ok(s.cards.every(c=>c.nativeId==='chat-shared'&&c.taskKey==='same-task'));assert.ok(s.connections.every(x=>x.received===1));
    const cid=s.cards.find(c=>c.provider==='claude').id;
    // Send exact retries while ALL is closed; new event ids must NOT create
    // tickets/versions or overwrite real human feedback.
    assert.equal(fromClaude().status,'queued');assert.equal(fromGrok().status,0);
    s=phase('replay');assert.equal(s.cards.length,2);assert.equal(s.cards.find(c=>c.id===cid).humanScore,91);
    assert.equal(s.cards.find(c=>c.id===cid).status,'accepted');assert.ok(s.connections.every(x=>x.received===1));
    assert.equal(s.pending,0);assert.equal(s.cards.find(c=>c.id===cid).scoreSource,'human');assert.equal(s.cards.find(c=>c.id===cid).effectiveScore,91);
    const rework=fromGrok(1);assert.equal(rework.status,0,rework.stderr);
    s=phase('replay');assert.equal(s.cards.length,2);assert.equal(s.cards.find(c=>c.provider==='grokbot').reworks,1);
    const off=phase('revoke');assert.equal(off.enabled,false);assert.equal(off.cards.length,2);
    assert.notEqual(fromGrok(2).status,0,'old CLI should not recreate revoked destination');
    assert.equal(fs.readFileSync(config,'utf8'),configText);assert.equal(fs.readFileSync(sentinel,'utf8'),'isolated');
  });
}
