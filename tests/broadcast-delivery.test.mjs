import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {broadcastReceipt,broadcastPrompt,broadcastCodexArgs,broadcastClaudeArgs,broadcastChatCapability,createBroadcastDelivery,broadcastUsesDefaultProfile,broadcastCliContract} from '../dist/desktop/main/broadcast-delivery.mjs';

const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',nonce='33333333-3333-4333-8333-333333333333';
const answer='O_ACK:'+nonce+'\n我会先确认可验收的标准，再安排实现。';
const codex=[{type:'thread.started',thread_id:id},{type:'turn.started'},{type:'item.completed',item:{id:'i1',type:'agent_message',text:answer}},{type:'turn.completed',usage:{}}];
const claude=[{type:'system',subtype:'init',session_id:id,tools:[],mcp_servers:[]},{type:'assistant',session_id:id,parent_tool_use_id:null,message:{role:'assistant',content:[{type:'text',text:answer}]}},{type:'result',subtype:'success',is_error:false,session_id:id,result:answer}];
function receipt(events,kind='codex',code=0,sid=id){
  const p=broadcastReceipt(kind,nonce,sid);for(const e of events)p.observe(typeof e==='string'?e:JSON.stringify(e));return p.finish(code);
}
test('Codex requires a current native thread, new turn, model text binding the private nonce and successful completion',()=>{
  assert.deepEqual(receipt(codex),{state:'replied',detail:'已核实这条新会话中针对本次讲话的原生回复；不代表全局规则已加载。',sessionId:id,reply:answer.split('\n')[1]});
  const rejects=[[],codex.slice(0,-1),[codex[0],...codex.slice(2)],[...codex.slice(0,2),{type:'turn.completed'}],
    [codex[1],codex[0],...codex.slice(2)],[codex[0],codex[1],{...codex[2],item:{...codex[2].item,text:'O_ACK:old\n好'}},codex[3]],
    [...codex,{type:'turn.started'}],[...codex,{type:'thread.started',thread_id:other}],[...codex,{type:'turn.failed'}],
    [codex[0],codex[1],{...codex[2],thread_id:other},codex[3]],[''] ,['not a receipt'],[answer],
    [codex[0],codex[1],{type:'item.completed',item:{type:'command_execution',output:answer}},codex[3]]];
  for(const events of rejects)assert.equal(receipt(events).state,'uncertain',JSON.stringify(events));
  assert.equal(receipt(codex,'codex',1).state,'uncertain');
});
test('Claude Code requires native assistant AND terminal result in the generated session, with tool-free init, exact text and nonce',()=>{
  assert.equal(receipt(claude,'claude-code').state,'replied');
  for(const events of [
    [claude[0],claude[2]],
    [claude[0],{...claude[1],session_id:other},claude[2]],
    [claude[0],{...claude[1],parent_tool_use_id:'spoof'},claude[2]],
    [claude[0],{...claude[1],message:{role:'user',content:[{type:'text',text:answer}]}},claude[2]],
    [claude[0],{...claude[1],message:{role:'assistant',content:[{type:'tool_use',message:answer}]}},claude[2]],
    [claude[0],claude[1],{...claude[2],is_error:true}],
    [claude[0],claude[1],{...claude[2],result:'copied answer'}],
    [{...claude[0],tools:['Bash']},...claude.slice(1)],
    [{...claude[0],mcp_servers:[{name:'custom'}]},...claude.slice(1)]
  ])assert.equal(receipt(events,'claude-code').state,'uncertain');
  assert.equal(receipt(claude,'claude-code',0,other).state,'uncertain');
});
test('prompt is stdin data; native commands do not resume existing chats or enable external tools',()=>{
  const text='示例标准\n--resume --dangerously-bypass-approvals-and-sandbox';const p=broadcastPrompt(text,nonce);
  assert.equal(JSON.parse(p.slice(p.indexOf('\n')+1)).讲话,text);
  assert.ok(!broadcastCodexArgs.includes('resume'));assert.ok(!broadcastCodexArgs.includes('--ephemeral'));assert.equal(broadcastCodexArgs.at(-1),'-');
  for(const flag of ['shell_tool','computer_use','unified_exec','code_mode_host','browser_use_external'])assert.ok(broadcastCodexArgs.includes(flag));
  const c=broadcastClaudeArgs(id);assert.equal(c[c.indexOf('--tools')+1],'');assert.equal(c[c.indexOf('--session-id')+1],id);assert.ok(c.includes('--safe-mode'));
  assert.ok(!c.includes('--resume')&&!c.includes('--dangerously-skip-permissions'));
});
test('custom profiles fail closed before discovery; omitted isolation/auth flags never downgrade to a looser CLI',async()=>{
  const home=join(tmpdir(),'fictional-home');
  for(const [target,key,dir] of [['codex','CODEX_HOME','.codex'],['claude-code','CLAUDE_CONFIG_DIR','.claude']]){
    assert.equal(broadcastUsesDefaultProfile(target,{},home),true);
    assert.equal(broadcastUsesDefaultProfile(target,{[key]:join(home,dir)},home),true);
    assert.equal(broadcastUsesDefaultProfile(target,{[key]:'relative'},home),false);
    assert.equal(broadcastUsesDefaultProfile(target,{[key]:join(home,'elsewhere')},home),false);
    const original=process.env[key];try{
      process.env[key]=join(home,'synthetic-other');
      const cap=await broadcastChatCapability(target,{workspace:home,discoverCodex(){throw Error('should not look at any user install');}});
      assert.equal(cap.canSend,false);assert.match(cap.detail,/自定义配置/);
    }finally{if(original===undefined)delete process.env[key];else process.env[key]=original;}
  }
  const help='--ignore-user-config --skip-git-repo-check --sandbox --json';
  const names=broadcastCodexArgs.flatMap((v,i,a)=>v==='--disable'?[a[i+1]]:[]);
  assert.equal(broadcastCliContract('codex',help,names.join('\n')),true);
  assert.equal(broadcastCliContract('codex',help,names.filter(n=>n!=='shell_tool').join('\n')),false);
  assert.equal(broadcastCliContract('codex','--json',names.join('\n')),false);
  assert.equal(broadcastCliContract('claude-code','--print --tools'),false);
});
test('manual providers cannot start a child; preview pins local executable, changed or missing targets do not send, no duplicate re-dispatch',async t=>{
  const home=await mkdtemp(join(tmpdir(),'o-broadcast-cap-'));t.after(()=>rm(home,{recursive:true,force:true}));
  const fake=join(home,'synthetic-discovery');await writeFile(fake,'fixture only, not executable');
  let found=fake,count=0;const ports={workspace:join(home,'safe'),discoverCodex:async()=>{count++;return found;}};
  for(const k of ['dsh','claude','antigravity','grokbot','opencode','__proto__']){
    const r=await broadcastChatCapability(k,ports);assert.equal(r.canSend,false);assert.equal(r.stamp,null);
  }
  assert.equal(count,0);const cap=await broadcastChatCapability('codex',ports);assert.equal(cap.canSend,true);assert.match(cap.stamp,/^[a-f0-9]{64}$/);
  const send=createBroadcastDelivery(ports),request={target:'codex',broadcastId:id,text:'合成',expectedStamp:cap.stamp};
  await writeFile(fake,'changed executable identity');assert.notEqual((await broadcastChatCapability('codex',ports)).stamp,cap.stamp);
  assert.equal((await send(request)).state,'unavailable');assert.equal((await send(request)).state,'uncertain');
  found=null;assert.equal((await broadcastChatCapability('codex',ports)).canSend,false);
  assert.equal((await send({...request,target:'grokbot'})).state,'unavailable');
});
test('full synthetic Codex handoff checks capability, refuses API login, sends reviewed stdin once and does not retry on uncertainty',async t=>{
  const base=await mkdtemp(join(tmpdir(),'o-codex-bc-fixture-'));t.after(()=>rm(base,{recursive:true,force:true}));
  const file=join(base,'official-discovery.fixture');await writeFile(file,'dummy');
  const ports={discoverCodex:async()=>file,workspace:join(base,'workspace')},cap=await broadcastChatCapability('codex',ports);
  const text='本次合成验收只要求确认颜色对比度。';let sends=0,kind='paid';
  const executor=async(exe,args,cwd,env,input,_signal,_ms,observe)=>{
    assert.equal(exe,file);assert.ok(cwd.startsWith(ports.workspace));assert.equal(env.OPENAI_API_KEY,undefined);
    if(args.includes('--help')){assert.equal(input,'');assert.equal(cwd,env.CODEX_HOME);return {code:0,out:'--ignore-user-config --skip-git-repo-check --sandbox --json'};}
    if(args[0]==='features')return {code:0,out:broadcastCodexArgs.flatMap((v,i,a)=>v==='--disable'?[a[i+1]+' stable true']:[]).join('\n')};
    if(args[0]==='login'){assert.equal(input,'');return {code:0,out:kind==='api'?'Logged in with an API key':'Logged in using ChatGPT'};}
    assert.deepEqual(args,broadcastCodexArgs);assert.notEqual(cwd,env.CODEX_HOME);assert.equal(JSON.parse(input.slice(input.indexOf('\n')+1)).讲话,text);sends++;
    if(kind==='interrupted')throw Error('simulated timeout after send');
    const marker=input.match(/O_ACK:([0-9a-f-]{36})/)[1];assert.notEqual(marker,id);
    for(const e of codex)observe(JSON.stringify(e).replace(nonce,marker));return {code:0,out:''};
  };
  const send=createBroadcastDelivery(ports,executor),req={target:'codex',broadcastId:id,text,expectedStamp:cap.stamp};
  kind='api';assert.equal((await send(req)).state,'failed');assert.equal(sends,0);
  kind='paid';assert.equal((await send({...req,broadcastId:other})).state,'replied');
  assert.equal((await send({...req,broadcastId:other})).state,'uncertain');assert.equal(sends,1);
  kind='interrupted';assert.equal((await send({...req,broadcastId:nonce})).state,'uncertain');assert.equal(sends,2);
  assert.equal((await send({...req,broadcastId:nonce})).state,'uncertain');assert.equal(sends,2);
});
