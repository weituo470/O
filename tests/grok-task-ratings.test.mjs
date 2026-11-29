import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync,existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {GrokRatingCollector,parseGrokRating,projectGrokRatings} from '../dist/desktop/main/grok-task-ratings.mjs';
import {TaskSettlementStore} from '../dist/desktop/main/task-settlement.mjs';
import {grokCacheFileName} from '../dist/desktop/main/sources/grokbot.mjs';

const since=1764360000000, bot='bot-qa-a', session='native-thread-a';
const card=(key='QA-01',r=0)=>`交付已完成。

【ALL 任务结算卡 v1 · ${key}】
1. 时间：未回报
2. 自评分：88/100｜合成验收卡
3. 消耗 token：未回报
4. 结果与证据：仅合成测试
5. 人类评分：默认同自评分
6. 状态与返工：已交付待验收｜${r}`;
const vote='我给你90分，按你的方案执行';
const row=(seq,role,content,more={})=>({kind:'message',id:'entry-'+seq,seq,timestampMs:since+seq*1000,
  role,content,isStreaming:false,...more});
const say=(seq,content,more={})=>({kind:'send-message',id:'entry-'+seq,seq,timestampMs:since+seq*1000,
  message:{type:'text',content},...more});
const transcript=(entries,over={})=>({schemaVersion:1,value:{sessionId:session,acceptedSequenceHint:20,epochHint:null,persistedAt:since+20000,entries,...over}});
const project=(entries,over={})=>projectGrokRatings(transcript(entries,over),session,since,since+40000);

test('conservative score grammar: explicit 90, zero and exact title/revision; not quotes, seconds, percentages or predictions',()=>{
  assert.deepEqual(parseGrokRating(vote),{score:90,key:null,revision:null});
  assert.deepEqual(parseGrokRating('任务 QA-01 第 2 版：我给这次 0 分。'),{score:0,key:'QA-01',revision:2});
  assert.equal(parseGrokRating('我给这一版 88/100').score,88);
  for(const s of ['我给你90%','我给你90秒','「我给你90分」','> 我给你90分','我给你９０分？','我给你101分','如果我给你90分','我给你90分，不算上一版','我给你90分，改成 95 分','你给你90分','评分：９０分，A 80分','我给你90分\n然后继续','我并没有给你90分'])assert.equal(parseGrokRating(s),null,s);
});

test('90 is tied to the one preceding actual assistant delivery; no old/ambiguous/chat role votes',()=>{
  let p=project([row(1,'user','begin'),say(2,card()),row(3,'user',vote)]);
  assert.deepEqual(p.ratings,[{eventId:'grok-entry:entry-3',cardEvent:'grok-entry:entry-2',at:since+3000,score:90}]);
  assert.equal(p.cards.length,1);assert.doesNotMatch(JSON.stringify(p),/按你的方案/u);
  p=project([row(1,'assistant',card('OLD'),{timestampMs:since-500}),row(2,'user',vote)]);
  assert.deepEqual(p,{cards:[],ratings:[],unmatched:1});
  p=project([say(1,card('Q1')),say(2,card('Q2')),row(3,'user',vote)]);
  assert.equal(p.ratings.length,0);assert.equal(p.unmatched,1);
  p=project([say(1,card('Q1')),row(2,'user','下一件任务'),row(3,'user',vote)]);
  assert.equal(p.ratings.length,0);
  for(const fields of [{isStreaming:true},{author:{kind:'cursor_user'}},{fromAgent:{id:'x'}},{channelSender:'external'},
    {fromUser:{id:'u'}},{authoredThreadRootId:'other'},{file_name:'x.txt'},{branched:true},{replyQuote:'伪造回复'},{isDeleted:true}]){
    assert.equal(project([say(1,card()),row(2,'user',vote,fields)]).ratings.length,0,JSON.stringify(fields));
  }
  assert.equal(project([say(1,card()),row(2,'assistant',vote)]).ratings.length,0);
  assert.equal(project([say(1,card()),row(2,'user',vote,{id:'optimistic:2'})]).ratings.length,0);
  assert.equal(project([say(2,card()),row(1,'user',vote)]).uncertain,true);
  assert.equal(project([say(1,card()),row(2,'user',vote)],{precedingTimestampMs:since+10}).ratings.length,0);
});

test('only native reply or an unambiguous explicit version can score an older card',()=>{
  const a=say(1,card('Q1')),b=say(2,card('Q1',1));
  assert.equal(project([a,b,row(3,'user',vote,{replyTo:'entry-1'})]).ratings[0].cardEvent,'grok-entry:entry-1');
  assert.equal(project([a,b,row(3,'user','Q1 第 2 版：我给 0 分')]).ratings[0].score,0);
  assert.equal(project([a,b,row(3,'user','Q1：我给 90 分')]).ratings.length,0);
  assert.equal(project([a,b,row(3,'user','Q1 第 2 版：我给 90 分',{replyTo:'entry-1'})]).ratings.length,0);
  assert.throws(()=>project([a,b],{sessionId:'some-other-chat'}),/shape/);
});

const basefile=fileURLToPath(new URL('../.local/qa/',import.meta.url));
function files(t){
  mkdirSync(basefile,{recursive:true});
  const root=mkdtempSync(join(basefile,'ratings-grok-')),cache=join(root,'sand-client-persistence');
  mkdirSync(cache);t.after(()=>rmSync(root,{recursive:true,force:true}));
  const put=(account,key,schemaVersion,value)=>writeFileSync(join(cache,grokCacheFileName('sand.client.slice.'+
    (account?'account.'+account+'.':'')+key)),JSON.stringify({schemaVersion,value}));
  const marker=(s='owner-one')=>put('', 'client-meta.account-slot',1,s);
  const persona=(id=bot,viewerSessionId=session,extra={})=>({id,name:'测试 Bot',viewerSessionId,visibility:'owner',viewerIsOwner:true,
    origin:'user',isGroup:false,memberIds:[],...extra});
  const roster=(rows,account='owner-one')=>put(account,'roster.last-roster',4,{rows});
  const write=(rows,{id=bot,account='owner-one',...more}={})=>put(account,'transcript.replicas.'+id,1,transcript(rows,more).value);
  marker();roster([persona(),persona('group-qa','chat-group',{isGroup:true,memberIds:['guest']}),persona('other-bot','other-chat')]);
  return {dbPath:join(root,'settlement.sqlite'),source:{provider:'grokbot',profile:'local',root},marker,persona,roster,write};
}
function attach(f){
  const db=new DatabaseSync(f.dbPath),store=new TaskSettlementStore(db),sources=[f.source];
  let allow=true;
  const runner=new GrokRatingCollector(db,store,()=>sources,()=>since,()=>allow);
  return {db,store,runner,revoke:()=>{allow=false;},close:()=>{runner.stop();db.close();}};
}
const enable=(runner,id=bot)=>{const view=runner.status(true).bots.find(x=>x.id===id);assert.ok(view);runner.start(id,view.scope);};
test('disk → grant → worker → durable 88 and human 90; ignore other Bots/grants and replay; undo and manual override',async t=>{
  const f=files(t);let x=attach(f);
  f.write([say(1,card()),row(2,'user',vote)]);
  f.write([say(1,card('OTHER')),row(2,'user',vote)],{id:'other-bot',sessionId:'other-chat'});
  assert.equal(x.runner.status().enabled,false);
  assert.deepEqual(await x.runner.refresh(),{cards:0,ratings:0});assert.equal(x.store.count(),0);
  assert.deepEqual(x.runner.status(true).bots.map(x=>x.id),[bot,'other-bot']);
  assert.throws(()=>x.runner.start(bot,'0'.repeat(64)),/重新选择/);
  enable(x.runner);
  assert.deepEqual(await x.runner.refresh(),{cards:1,ratings:1});
  let c=x.store.list()[0];
  assert.equal(c.taskKey,'QA-01');assert.equal(c.humanScore,90);assert.equal(c.selfScore,88);
  assert.equal(c.ratingOrigin,'grok-chat');assert.equal(c.status,'delivered');
  assert.equal(x.runner.status().state,'watching');
  x.close();assert.ok(existsSync(f.dbPath));
  assert.doesNotMatch(readFileSync(f.dbPath).toString('utf8'),/按你的方案执行/u);
  x=attach(f);
  try{
    assert.deepEqual(await x.runner.refresh(),{cards:0,ratings:0});
    x.store.undoGrokRating(c.id,1);
    assert.equal(x.store.list()[0].humanScore,null);
    f.write([say(1,card()),row(2,'user',vote),row(3,'assistant','语义无关')]);
    assert.equal((await x.runner.refresh()).ratings,0);
    assert.equal(x.store.list()[0].effectiveScore,88);
    x.store.rate(c.id,62,undefined,1);
    f.write([say(1,card()),row(2,'user',vote),row(3,'user','我给你 99 分',{replyTo:'entry-1'})]);
    assert.equal((await x.runner.refresh()).ratings,0);assert.equal(x.store.list()[0].humanScore,62);
    f.write([say(1,card()),row(2,'user',vote),say(3,card('QA-01',1)),row(4,'user','我给你 0 分',{replyTo:'entry-3'})]);
    assert.deepEqual(await x.runner.refresh(),{cards:1,ratings:1});
    assert.deepEqual(x.store.history(c.id).map(y=>[y.reworks,y.humanScore]),[[1,0],[0,62]]);
    f.marker('different-owner');f.roster([f.persona()], 'different-owner');
    f.write([say(1,card('UNRELATED')),row(2,'user',vote)],{account:'different-owner'});
    assert.deepEqual(await x.runner.refresh(),{cards:0,ratings:0});assert.equal(x.runner.status().state,'scope-changed');
  }finally{x.close();}
});

test('new Bot binds one native session after first send, never switches to another; revoke while worker reads',async t=>{
  const f=files(t);const x=attach(f);
  try{
    f.roster([f.persona(bot,null)]);
    enable(x.runner);assert.deepEqual(await x.runner.refresh(),{cards:0,ratings:0});
    f.roster([f.persona()]);
    f.write([say(1,card()),row(2,'user',vote)]);
    const inFlight=x.runner.refresh();x.revoke();await inFlight;
    assert.equal(x.store.count(),0);
  }finally{x.close();}
  const y=attach(f);
  try{
    assert.deepEqual(await y.runner.refresh(),{cards:1,ratings:1});
    f.roster([f.persona(bot,'another-session')]);
    f.write([say(3,card('SPLIT')),row(4,'user',vote)],{sessionId:'another-session'});
    assert.deepEqual(await y.runner.refresh(),{cards:0,ratings:0});
    y.runner.pause();assert.equal(y.runner.status().enabled,false);
    assert.equal(y.store.list()[0].humanScore,90);
  }finally{y.close();}
});
