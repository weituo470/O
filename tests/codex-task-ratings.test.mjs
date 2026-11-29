import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,writeFileSync,appendFileSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {CodexRatingCollector,projectCodexRatings} from '../dist/desktop/main/codex-task-ratings.mjs';
import {TaskSettlementStore} from '../dist/desktop/main/task-settlement.mjs';
const id='00000000-0000-7000-8000-000000000001',at=Date.parse('2026-11-28T12:00:00Z');
const clock=(n)=>new Date(at+n).toISOString();
const row=(type,payload,ms)=>({type,payload,timestamp:clock(ms)});
const event=(type,payload,ms)=>row('event_msg',{type,...payload},ms);
const hdr=(extra={})=>row('session_meta',{id,session_id:id,source:'vscode',thread_source:'user',account_scoped:true,
  creator_user_id:'user-proof',creator_account_id:'acct-proof',...extra},-1000);
const turn=(id,ms,trigger='composer')=>event('task_started',{turn_id:id,root_turn_id:id,turn_attribution:{
  turn_id:id,root_turn_id:id,turn_trigger:trigger,parent_turn_id:null,initiating_agent_path:null}},ms);
const user=(id,body,ms,provenance='user',more={})=>row('response_item',{type:'message',role:'user',id:'msg-'+id,
  content:[{type:'input_text',text:body}],internal_chat_message_metadata_passthrough:{turn_id:id,content_item_metadata:[{provenance:{type:provenance}}]},...more},ms);
const final=(id,body,ms,phase='final_answer')=>row('response_item',{type:'message',role:'assistant',phase,status:'completed',
  content:[{type:'output_text',text:body}],internal_chat_message_metadata_passthrough:{turn_id:id}},ms);
const close=(id,body,ms,more={})=>event('task_complete',{turn_id:id,root_turn_id:id,last_agent_message:body,...more},ms);
const card=(key='QA-CODEX-90',rev=0)=>`合成测试结果

【ALL 任务结算卡 v1 · ${key}】
1. 时间：未回报
2. 自评分：88/100｜合成测试
3. 消耗 token：未回报
4. 结果与证据：仅测试这个收集器
5. 人类评分：默认同自评分
6. 状态与返工：已交付待验收｜${rev}`;
const done=(id,ms,key,revision)=>[turn(id,ms-1),final(id,card(key,revision),ms),close(id,card(key,revision),ms+1)];
const lines=(rows)=>(rows.length?rows.map(x=>JSON.stringify(x)).join('\n')+'\n':'');
const project=(rows)=>projectCodexRatings(Buffer.from(lines(rows)),at,at+100000);
const vote='我给你90分，按你的方案执行';
test('matches native root final and direct human 90; does not need a before-grant task header',()=>{
  const p=project([final('delivery',card(),5),close('delivery',card(),6),turn('rate',7),user('rate',vote,8)]);
  assert.equal(p.cards.length,1);
  assert.deepEqual(p.ratings,[{eventId:'codex-user:msg-rate',cardEvent:'codex-turn:delivery',at:at+8,score:90}]);
  assert.doesNotMatch(JSON.stringify(p),/按你的方案执行/);
  assert.equal(project([final('delivery',card(),5,'commentary'),close('delivery',card(),6),turn('rate',7),user('rate',vote,8)]).ratings.length,0);
  assert.equal(project([final('delivery',card(),5),close('delivery',card(),6,{root_turn_id:'parent'}),turn('rate',7),user('rate',vote,8)]).ratings.length,0);
});
test('ignores model, harness, subagent, mixed attachments and non-composer ratings; ambiguity is never applied',()=>{
  for(const rows of [[turn('v',7),user('v',vote,8,'harness')],[turn('v',7,'subagent'),user('v',vote,8)],
    [turn('v',7),user('v',vote,8,'user',{content:[{type:'input_text',text:vote},{type:'input_image'}]})],
    [turn('v',7),user('v',vote,8,'user',{id:null})],[turn('v',7),final('v',vote,8)],
    [turn('v',7),user('v','这是90秒，别打分',8)]])
    assert.equal(project([...done('a',4),...rows]).ratings.length,0);
  const ambiguous=[...done('a',4,'A'),...done('b',8,'B'),turn('rate',12),user('rate',vote,13)];
  assert.equal(project(ambiguous).ratings.length,0);assert.equal(project(ambiguous).unmatched,1);
  assert.equal(project([...done('a',4),turn('later',6),user('later','下一件事',7),close('later','not a card',8),
    turn('v',10),user('v',vote,11)]).ratings.length,0);
});
test('explicit version is distinct from latest; no history/rollback and no half-written record',()=>{
  const both=[...done('a',4,'Q'),...done('b',8,'Q',1),turn('r',12)];
  assert.equal(project([...both,user('r','Q 第 1 版：我给你 90 分',13)]).ratings[0].cardEvent,'codex-turn:a');
  assert.equal(project([...both,user('r','Q：我给你 90 分',13)]).ratings.length,0);
  assert.deepEqual(project([...both,user('r',vote,13),event('thread_rolled_back',{},14)]),
    {cards:[],ratings:[],unmatched:0,blocked:true});
  assert.equal(project([...done('old',-5),turn('v',2),user('v',vote,3)]).ratings.length,0);
  const fragment=Buffer.from(lines([...done('a',4),turn('v',8)])+JSON.stringify(user('v',vote,9)).slice(0,-5));
  assert.equal(projectCodexRatings(fragment,at,at+100).ratings.length,0);
});
test('actual file offset → trusted collector → SQLite 88 and human 90; durable recovery and manual priority',async t=>{
  const qa=fileURLToPath(new URL('../.local/qa',import.meta.url));mkdirSync(qa,{recursive:true});
  const dir=mkdtempSync(join(qa,'codex-rating-test-')),root=join(dir,'codex'),sessions=join(root,'sessions','2026','11','28'),dbPath=join(dir,'settlement.sqlite');
  mkdirSync(sessions,{recursive:true});t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(sessions,'rollout-2026-11-28T12-00-00-'+id+'.jsonl');
  const source={provider:'codex',profile:'test',root};let permitted=true;
  const attach=()=>{const db=new DatabaseSync(dbPath),store=new TaskSettlementStore(db);
    const c=new CodexRatingCollector(db,store,k=>k===id&&permitted?{source,nativeId:id,updatedAt:clock(0)}:null,()=>true,()=>at);
    return {c,store,close:()=>{c.stop();db.close();}};};
  writeFileSync(file,lines([hdr(),...done('old',-5,'OLD')]));
  let x=attach();
  try{
    assert.equal(x.c.status().enabled,false);
    await x.c.start(id);
    assert.deepEqual(await x.c.refresh(),{cards:0,ratings:0});
    appendFileSync(file,lines([...done('a',4),turn('v',7),user('v',vote,8)]));
    assert.deepEqual(await x.c.refresh(),{cards:1,ratings:1});
    const c=x.store.list()[0];
    assert.deepEqual([c.taskKey,c.selfScore,c.humanScore,c.ratingOrigin,c.status,c.revision],['QA-CODEX-90',88,90,'codex-chat','delivered',1]);
  }finally{x.close();}
  assert.doesNotMatch(readFileSync(dbPath).toString('utf8'),/按你的方案执行/);
  x=attach();
  try{
    assert.deepEqual(await x.c.refresh(),{cards:0,ratings:0});
    const c=x.store.list()[0];
    x.store.undoNativeRating(c.id,1);assert.equal(x.store.list()[0].effectiveScore,88);
    x.store.rate(c.id,65,undefined,1);
    appendFileSync(file,lines([close('v','ok',9),turn('r',11),user('r','QA-CODEX-90 第 1 版：我给你99分',12)]));
    assert.deepEqual(await x.c.refresh(),{cards:0,ratings:0});
    assert.equal(x.store.list()[0].humanScore,65);
    permitted=false;assert.equal(x.c.status().state,'scope-changed');
    assert.deepEqual(await x.c.refresh(),{cards:0,ratings:0});
  }finally{x.close();}
});
