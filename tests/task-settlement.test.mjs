import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseTaskSettlement, SETTLEMENT_MARKER, SETTLEMENT_RULE, TaskSettlementStore } from '../dist/desktop/main/task-settlement.mjs';

const card=(n=0,tokens='未回报',task='fix-send')=>[
  SETTLEMENT_MARKER+task+'】','1. 时间：开工未回报；首交 14:00；耗时未回报',
  '2. 自评分：88/100｜检查了实际界面，未测窄屏。','3. 消耗 token：'+tokens,
  '4. 结果与证据：测试用例 send-ui 通过。','5. 人类评分：待你评分','6. 状态与返工：已交付待验收｜'+n,
].join('\n');
const event=(over={})=>({provider:'codex',profile:'local',nativeId:'sessionA',eventId:'last-message-1',at:123456789,role:'assistant',final:true,text:'普通回复，不入库。\n\n'+card(),...over});
function rig(t){const db=new DatabaseSync(':memory:');t.after(()=>db.close());return [new TaskSettlementStore(db),db];}

test('trailing exact card is inert data; field bounds, attribution and usage are checked',()=>{
  const c=card();
  assert.equal(parseTaskSettlement(c).selfScore,88);assert.equal(parseTaskSettlement(c+'\n\n').reworks,0);
  assert.match(SETTLEMENT_RULE,/^5\. 人类评分：默认同自评分$/mu);
  assert.deepEqual(parseTaskSettlement(c.replace('待你评分','默认同自评分')),parseTaskSettlement(c));
  for(const vote of ['88/100','0/100','默认同自评分 88/100','人工确认：88'])
    assert.equal(parseTaskSettlement(c.replace('待你评分',vote)),null);
  assert.equal(parseTaskSettlement('交付：\n\n'+c.replaceAll('\n','\r\n')).tokens,'未回报');
  for(const s of ['已知 185（不完整）','合计 150（已去重）','主 100；子 50；合计 150（已去重）','主 0；子 0；合计 0（已去重）']){
    assert.equal(parseTaskSettlement(card(3,s)).tokens,s);
  }
  for(const bad of [null,[],SETTLEMENT_RULE,'',c+'\n待办',c.replace('88/100','101/100'),c.replace('88/100','8.3/100'),c.replace('88/100','-1/100'),
    c.replace('待你评分','100'),c.replace('已交付待验收','已验收'),c.replace('状态与返工','状态'),c.replace('88/100｜检查了实际界面，未测窄屏。','88/100｜'),
    c.replace('fix-send','<任务号>'),c.replace('fix-send','../../abc'),card(10000),card(-1),c.replace('时间：','时间：\u0000'),
    card(0,'0'),card(0,'约 500'),card(0,'主 40；子 5；合计 40（已去重）'),card(0,'约 18,000 tokens'),card(0,'合计 00（已去重）'),
    c.replace('检查了实际界面，未测窄屏。','x'.repeat(301)),c.replace('send-ui','ghp_0123456789abcdefghijklmnop'),
    '> '+c.replaceAll('\n','\n> '),'\x60\x60\x60markdown\n'+c,'\x60\x60\x60markdown\n'+c+'\n\x60\x60\x60',' x'+c,
    'x'.repeat(512000)+'\n'+c])assert.equal(parseTaskSettlement(bad),null);
  assert.ok(parseTaskSettlement('示例结束：\n\x60\x60\x60js\n42\n\x60\x60\x60\n\n'+c));
});
test('capture requires attributed, final assistant content and does not retain full conversation',t=>{
  const [s,db]=rig(t);
  for(const over of [{role:'user'},{role:'tool'},{role:'system'},{final:false},{final:1},{provider:'other'},
    {nativeId:''},{eventId:'x\nabc'},{eventId:'a'.repeat(257)},{profile:' x'},{at:0},{at:Infinity},{at:0.1},{text:'普通对话'}])
    assert.equal(s.capture(event(over)),null);
  assert.equal(s.count(),0);
  const one=s.capture(event());assert.equal(one.inserted,true);
  assert.deepEqual(s.capture(event()),{...one,inserted:false});assert.equal(s.count(),1);
  const report=s.get(one.id);
  assert.equal(report.status,'delivered');assert.equal(report.humanScore,null);assert.equal(report.revision,1);assert.equal(report.at,123456789);
  for(const table of ['all_task_ticket','all_task_delivery','all_task_event'])assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM '+table).all()),/普通回复|last-message-1/);
  assert.equal(s.capture(event({at:123456999,text:card().replace('send-ui','覆盖'),eventId:'last-message-1'})),null);
  assert.equal(s.capture(event({eventId:'different-event',text:card().replace('fix-send','another-task')})).inserted,true);
  assert.equal(s.capture(event({eventId:'different-event-2',text:card().replace('send-ui','撞号改写')})),null);
  assert.equal(s.count(),2);assert.equal(s.get(one.id).result,'测试用例 send-ui 通过。');
});
test('source, account and native session isolate equal task numbers and event ids, including a manually pasted copy',t=>{
  const [s]=rig(t), ids=[];
  for(const over of [{},{provider:'manual'},{provider:'dsh'},{profile:'local-2'},{nativeId:'sessionB'}])ids.push(s.capture(event(over)).id);
  assert.equal(new Set(ids).size,5);s.rate(ids[0],40,'rework');
  assert.deepEqual(ids.map(id=>s.get(id).humanScore),[40,null,null,null,null]);
  assert.equal(s.list(1).length,1);assert.equal(s.list().length,5);assert.throws(()=>s.list(101));
});
test('rework is another delivery on the same task; no hidden shift of earlier human score and no stale UI writes',t=>{
  const [s,db]=rig(t),r=s.capture(event()),id=r.id;
  assert.equal(s.rate(id,0,'rework',1).humanScore,0);
  const newEvent=event({eventId:'retry',text:card(1,'已知 440（不完整）'),at:123456999});
  assert.deepEqual(s.capture(newEvent),{id,inserted:true});assert.equal(s.count(),1);
  assert.equal(s.get(id).humanScore,null);assert.equal(s.get(id).revision,2);
  assert.equal(s.history(id)[1].humanScore,0);
  for(const badScore of [NaN,Infinity,100.5,'90',-1,101])assert.throws(()=>s.rate(id,badScore));
  assert.throws(()=>s.rate(id,80,'delivered'));assert.throws(()=>s.rate(id,80,'accepted',1));
  assert.throws(()=>s.get('not-uuid'));assert.throws(()=>s.rate('not-uuid',42));assert.throws(()=>s.rate(id,100,'accepted',0));
  assert.equal(s.rate(id,100,'accepted',2).humanScore,100);
  assert.deepEqual(s.capture({...newEvent,eventId:'mirror-event'}),{id,inserted:false});assert.equal(s.get(id).status,'accepted');
  assert.equal(db.prepare('SELECT count(*) n FROM all_task_delivery').get().n,2);
  assert.deepEqual(s.capture(event()),{id,inserted:false});assert.equal(s.get(id).revision,2);
});
test('old out-of-order imports cannot replace latest; irreversible session forget removes its revisions and receipts only',t=>{
  const [s,db]=rig(t),r=s.capture(event({eventId:'late',text:card(1).replace('已交付待验收','已中止')}));
  s.capture(event());assert.equal(s.get(r.id).status,'aborted');assert.equal(s.history(r.id).length,2);
  s.rate(r.id,33,'aborted');s.capture(event({profile:'other'}));
  assert.throws(()=>s.forgetSession('codex','','sessionA'));assert.equal(s.forgetSession('codex','local','sessionA'),1);
  assert.equal(s.get(r.id),null);assert.deepEqual(s.history(r.id),[]);assert.equal(s.count(),1);
  for(const table of ['all_task_ticket','all_task_delivery','all_task_event'])assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,1);
  assert.equal(s.forgetSession('codex','local','sessionA'),0);
});
test('reopening SQLite preserves card, receipt and local rating without re-ingest',t=>{
  const dir=mkdtempSync(join(tmpdir(),'all-synthetic-settle-'));const path=join(dir,'settlement.sqlite');
  t.after(()=>{for(const ext of ['','-journal','-wal','-shm'])rmSync(path+ext,{force:true});rmdirSync(dir);});
  let db=new DatabaseSync(path);const s=new TaskSettlementStore(db);const r=s.capture(event());s.rate(r.id,78);db.close();
  db=new DatabaseSync(path);try{const reopened=new TaskSettlementStore(db);assert.equal(reopened.get(r.id).humanScore,78);assert.deepEqual(reopened.capture(event()),{...r,inserted:false});}finally{db.close();}
});
