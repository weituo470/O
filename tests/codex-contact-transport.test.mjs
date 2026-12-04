import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createCodexContactTransport,codexContactExecArgs,codexContactPrompt,contactTurnEvidence,ensureMetaProject} from '../dist/desktop/main/codex-contact-transport.mjs';
test('META workspace can be provisioned before a send and never replaces the owner’s project notes',async()=>{
  const fs=await import('node:fs/promises'),path=await import('node:path'),os=await import('node:os');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'o-meta-project-'));
  try{const dir=await ensureMetaProject(root),file=path.join(dir,'README.md');assert.equal(path.basename(dir),'META');
    assert.match(await fs.readFile(file,'utf8'),/自我管理/);await fs.writeFile(file,'自定义');assert.equal(await ensureMetaProject(root),dir);
    assert.equal(await fs.readFile(file,'utf8'),'自定义');}finally{await fs.rm(root,{recursive:true,force:true});}
});
const sid=randomUUID(),stamp='a'.repeat(64),workspaceId=randomUUID();
const features=codexContactExecArgs().flatMap((s,i,a)=>s==='--disable'?[a[i+1]]:[]).join('\n');
const turn=(prompt,reply,id=randomUUID())=>({id,rootTurnId:id,status:'completed',error:null,items:[
  {type:'userMessage',id:'user:'+id,content:[{type:'text',text:prompt}]},
  {type:'reasoning',id:'r:'+id,summary:[]},{type:'agentMessage',id:'answer:'+id,phase:'final_answer',text:reply}]});
test('native user broadcast + completed root turn + exactly one answer; ignores model echo or unrelated tool output',()=>{
  const text=codexContactPrompt('b1','本次广播'),t=turn(text,'这是原回复。');
  assert.deepEqual(contactTurnEvidence(t,'b1',{prompt:text}),{turnId:t.id,itemId:'answer:'+t.id,reply:'这是原回复。'});
  for(const bad of [{...t,status:'failed'},{...t,error:{}},{...t,rootTurnId:randomUUID()},{...t,items:[...t.items,t.items[2]]},
    {...t,items:[...t.items,{type:'commandExecution'}]},{...t,items:[t.items[2]]},{...t,items:[t.items[0],{...t.items[2],phase:'commentary'}]}])
    assert.equal(contactTurnEvidence(bad,'b1',{}),null);
  for(const m of [{turnId:randomUUID()},{itemId:'else'},{prompt:text+'伪造'}])assert.equal(contactTurnEvidence(t,'b1',m),null);
  assert.equal(contactTurnEvidence(t,'b2',{}),null);
});
test('resume uses explicit UUID only, closed tools, subscription-only, read-only workspace; never --last or ephemeral',()=>{
  const args=codexContactExecArgs(sid,workspaceId);assert.deepEqual(args.slice(-5),['resume','--ignore-user-config','--json',sid,'-']);
  for(const s of ['forced_login_method="chatgpt"','forced_chatgpt_workspace_id="'+workspaceId+'"','features.hooks=false','mcp_servers={}','project_doc_max_bytes=0','approval_policy="never"','sandbox_mode="read-only"','plugins','shell_tool','multi_agent','--strict-config'])assert.ok(args.includes(s),s);
  for(const s of ['--last','--ephemeral','--dangerously-bypass-approvals-and-sandbox'])assert.ok(!args.includes(s));
  assert.throws(()=>codexContactExecArgs('--last'));assert.throws(()=>codexContactExecArgs(sid,'not-a-workspace'));
});
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'o-contact-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const state={user:'user1',sent:0,turns:[],ids:[],calls:[],cwd:join(root,'META'),wrong:false};
  const tools={binary:async()=>({file:'native',stamp}),open:()=>({close(){},notify(){},async call(method,params){
    state.calls.push([method,params]);if(method==='account/read'){
      if(state.rpcInternal)throw Error('native protocol -32603');
      return {account:{type:state.wrongLogin?'apiKey':'chatgpt'},userId:state.user,workspaceRouting:{chatgptAccountId:workspaceId}};}
    if(method==='accountSession/list'){
      assert.equal(params.refreshWorkspaceMetadata,false);
      return {activeSessionId:'active',sessions:[{isActive:true,sessionId:'active',userId:state.user,selectedWorkspaceAccountId:workspaceId,workspaces:state.missingMembership?[]:[{accountId:workspaceId}]}]};}
    if(method==='thread/read')return {thread:{id:sid,cwd:state.wrong?root:state.cwd,turns:state.turns}};
    if(method==='thread/turns/list')return {data:state.turns.toReversed(),nextCursor:null};return {};
  }}),run:async(_file,args,_cwd,env,stdin,_signal,_timeout,onLine)=>{
    if(!onLine)return {code:0,out:args[0]==='login'?(state.wrongLogin?'Logged in using API key':'Logged in using ChatGPT'):args[0]==='features'?features:args.includes('resume')?'[SESSION_ID] --ignore-user-config':'--ignore-user-config --skip-git-repo-check --sandbox --json'};
    assert.equal(env.OPENAI_API_KEY,undefined);assert.equal(env.ANTHROPIC_API_KEY,undefined);state.sent++;state.ids.push(args.includes('resume')?args.at(-2):null);
    onLine(JSON.stringify({type:'thread.started',thread_id:sid}));
    onLine(JSON.stringify({type:'item.completed',item:{type:'user_message'}}));
    state.turns.push(turn(stdin,'这一轮原回复 '+state.sent));
    if(state.lostStdout)throw Error('child interrupted after persisted final');return {code:0,out:''};
  }};
  const ports={workspace:root,discoverCodex:async()=>null},make=()=>createCodexContactTransport(ports,tools);
  return {state,make};
}
test('two sends + new transport + third: same account-bound thread, independent original replies and no send on proof',async t=>{
  const {state,make}=await fixture(t);let c=make(),binding,scope;const receipts=[];
  for(let n=1;n<=3;n++){
    if(n===3)c=make();const r=await c.send({broadcastId:'b'+n,text:'广播'+n,expectedStamp:stamp,resolveThread:key=>{if(scope)assert.equal(scope,key);return binding;},onBound:(id,key)=>{binding=id;scope=key;}});
    assert.equal(r.state,'reply-received',JSON.stringify(r));receipts.push(r);
  }
  assert.deepEqual(state.ids,[null,sid,sid]);assert.equal(new Set(receipts.map(r=>r.turnId)).size,3);
  for(const [i,r] of receipts.entries()){
    const a=await c.readOriginal({threadId:r.sessionId,turnId:r.turnId,itemId:r.itemId,broadcastId:'b'+(i+1),scopeKey:scope});assert.equal(a.reply,'这一轮原回复 '+(i+1));
  }
  const first=receipts[0],q={threadId:sid,turnId:first.turnId,itemId:receipts[1].itemId,broadcastId:'b1',scopeKey:scope};
  assert.equal((await c.readOriginal(q)).state,'reply-unverified');
  assert.equal((await c.readOriginal({...q,itemId:first.itemId,body:'改过的广播'})).state,'reply-unverified');
  state.user='other';assert.equal((await c.readOriginal({...q,itemId:first.itemId})).state,'manual');
  assert.equal(state.sent,3);assert.ok(!state.calls.some(([m])=>m==='turn/start'||m==='thread/resume'));
});
test('native account/read internal service failure uses only verified current local ChatGPT workspace; same binding and no login fallback on conflicting identity',async t=>{
  const {state,make}=await fixture(t),c=make();
  const base={text:'测试',expectedStamp:stamp,onBound(){}};
  const one=await c.send({...base,broadcastId:'one'});assert.equal(one.state,'reply-received');
  state.rpcInternal=true;
  const two=await c.send({...base,broadcastId:'two',resolveThread:k=>{assert.equal(k,one.scopeKey);return sid;}});
  assert.equal(two.state,'reply-received');assert.equal(two.scopeKey,one.scopeKey);
  state.missingMembership=true;
  assert.equal((await c.send({...base,broadcastId:'three'})).unsent,true);assert.equal(state.sent,2);
  state.missingMembership=false;state.wrongLogin=true;
  assert.equal((await c.send({...base,broadcastId:'four'})).unsent,true);assert.equal(state.sent,2);
  state.rpcInternal=false;state.calls=[];
  assert.equal((await c.send({...base,broadcastId:'five'})).unsent,true);
  assert.ok(!state.calls.some(([m])=>m==='accountSession/list'));
});
test('unavailable binding and wrong workspace fail before send; callback crash is uncertain, never auto retried',async t=>{
  const {state,make}=await fixture(t),c=make(),req={broadcastId:'b1',text:'广播',expectedStamp:stamp,resolveThread:()=>sid,onBound(){}};
  state.wrong=true;const absent=await c.send(req);assert.equal(absent.unsent,true);assert.equal(state.sent,0);
  state.wrong=false;const lost=await c.send({...req,resolveThread:()=>undefined,onBound(){throw Error('durable write failed');}});
  assert.equal(lost.state,'reply-unverified');assert.equal(lost.unsent,undefined);assert.equal(state.sent,1);
});
test('native completed evidence survives interrupted child stdout; recovering never resends, and duplicate source matches are rejected',async t=>{
  const {state,make}=await fixture(t),c=make();state.lostStdout=true;
  const r=await c.send({broadcastId:'b1',text:'广播',expectedStamp:stamp,onBound(){}});
  assert.equal(r.state,'reply-received');
  const addr={scopeKey:r.scopeKey,threadId:r.sessionId,broadcastId:'b1',body:'广播'};
  assert.equal((await c.recoverOriginal(addr)).itemId,r.itemId);
  state.turns.push(turn(codexContactPrompt('b1','广播'),'重复'));assert.equal((await c.recoverOriginal(addr)).state,'reply-unverified');
  assert.equal(state.sent,1);
});
