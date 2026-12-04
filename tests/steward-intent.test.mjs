import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyStewardIntent as route} from '../dist/desktop/main/steward-intent.mjs';
import {createDesktopTasks} from '../dist/desktop/main/desktop-task.mjs';
import {DatabaseSync} from 'node:sqlite';
const unexpected=()=>{assert.fail('unexpected provider call')};
const answer=kind=>async()=>JSON.stringify({kind});

test('ordinary chat, local lookup, historical quotes and negative wording do not contact a classifier or act',async()=>{
  for(const s of ['你好','为什么不能操作 Grok Bot？','如果我说在 Grok Bot 里创建 META 会怎样？','我刚在 Codex 转告了指令','“全体都有：删掉草稿”','在「Grok Bot 里打开设置」这句话里有几个字？',
    '请解释一下在 Grok Bot 创建 bot 的过程','记事本的设置先别帮我打开','不要动我的鼠标，也不要在 Grok Bot 建个 META','请问积木工坊谁在负责','帮我找找在 DSH 最近的会话','如何给 Grok Bot 广播？','Grok Bot 之前帮我建好了一个 Bot。']){
    let calls=0;assert.deepEqual(await route(s,async()=>{calls++;return null}),{kind:'chat'},s);assert.equal(calls,0,s);
  }
});
test('natural-language desktop goals keep the named executable and the exact original goal',async()=>{
  for(const [goal,app] of [['帮我在 Grok Bot 里创建一个叫 META 的私人 Bot','Grok Bot.exe'],
    ['Grok Bot 里我需要一个叫 META 的私人 Bot，帮我建好','Grok Bot.exe'],['帮我在 Grok Bot 里建一个叫 META 的 Bot，不要动我的鼠标。','Grok Bot.exe'],['勿抢焦点，帮我在 Grok Bot 里创建私人 META','Grok Bot.exe'],['记事本的设置帮我打开一下','notepad.exe'],['在 appdesk.exe 里打开设置','appdesk.exe']]){
    const expected={kind:'desktop',app,goal};
    assert.deepEqual(await route(goal),expected);
    let calls=0;assert.deepEqual(await route(goal,async prompt=>{calls++;assert.ok(prompt.includes(goal));return '{"kind":"desktop","app":"invented.exe","goal":"伪造"}'}),expected);
    assert.equal(calls,1);
  }
});
test('explicit broadcasts and individually addressed relays preserve the user message without extra inference',async()=>{
  for(const [text,expected] of [['全体都有：先验收，再发版',{kind:'broadcast',body:'先验收，再发版'}],
    ['向所有 Agent 发消息：逐项验收',{kind:'broadcast',body:'逐项验收'}],
    ['转告 Codex：请核对 Grok Bot 最近的进度',{kind:'contact',tool:'codex',body:'请核对 Grok Bot 最近的进度'}],
    ['联系 DSH：“几点回复？”',{kind:'contact',tool:'dsh',body:'“几点回复？”'}]]){
    let calls=0;assert.deepEqual(await route(text,async()=>{calls++;return null}),expected);assert.equal(calls,0);
  }
});
test('the model may choose chat but cannot invent recipients, relay a rewritten message or multiply an ambiguous target',async()=>{
  const q='请问问 Codex 今日安排';
  assert.deepEqual(await route(q,answer('chat')),{kind:'chat'});
  assert.deepEqual(await route(q,async()=>'{"kind":"contact","tool":"dsh","body":"今日安排"}'),{kind:'contact',tool:'codex',body:'今日安排'});
  assert.equal((await route(q,async()=>'{"kind":"contact","body":"立刻发布"}')).kind,'clarify');
  assert.equal((await route('联系 Grok Bot 和 DSH：确认版本',unexpected)).kind,'clarify');
  assert.equal((await route('帮我后台打开设置',unexpected)).kind,'clarify');
  assert.equal((await route('请在 Grok Bot 里新建一条记录',async()=>'???')).kind,'clarify');
});
test('local-only does not share the utterance, UI labels or a discernible secret for classification',async()=>{
  let count=0;
  for(const text of ['在记事本打开设置，只在本机处理','在记事本输入 password:private123','在 Grok Bot 打开设置，别用模型','别用模型，帮我在 Grok Bot 里创建 META']){
    await route(text,async()=>{count++;return null});
  }
  assert.equal(count,0);
});
test('colloquial request without a prescribed UI verb is interpreted by the selected model; no model never invents actions',async()=>{
  const text='Grok Bot 里帮我弄个叫 META 的私人 Bot';
  assert.deepEqual(await route(text,answer('desktop')),{kind:'desktop',app:'Grok Bot.exe',goal:text});
  assert.equal((await route(text)).kind,'clarify');
  const quoted='帮我在「Grok Bot」里创建 META';
  assert.deepEqual(await route(quoted),{kind:'desktop',app:'Grok Bot.exe',goal:quoted});
});
test('natural language route → native workflow recognizes app-first META with local-only and never calls either model',async()=>{
  const text='Grok Bot 里我需要一个叫 META 的私人 Bot，帮我建好，别用模型';
  let reads=0,writes=0,modelCalls=0,rosterReads=0;
  const db=new DatabaseSync(':memory:');
  const task=createDesktopTasks({db,desk:{
    run:async(_owner,op)=>{if(op==='inspect')reads++;else writes++;return {note:'fixture',controls:['创建 Bot'],completed:0};},
    anchor:()=>({pid:1,hwnd:2,snapshot:'fixture'}),stop(){}},
    roster:()=>{rosterReads++;return {scope:'fixture',generation:'1',state:'missing'};},
    plan:async()=>{modelCalls++;return '停止';}
  });
  try{
    const routeResult=await route(text,async()=>{modelCalls++;return '{"kind":"desktop"}';});
    assert.equal(routeResult.kind,'desktop');
    const v=await task.execute(1,{op:'start',app:routeResult.app,goal:routeResult.goal});
    assert.equal(v.state,'confirm',v.note);assert.match(v.confirmation,/私人 META/);
    assert.equal(modelCalls,0);assert.equal(writes,0);assert.ok(rosterReads>0);assert.ok(reads>0);
  }finally{task.close();db.close();}
});
