import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';
import { TaskSettlementStore } from '../dist/desktop/main/task-settlement.mjs';
import { SettlementService } from '../dist/desktop/main/settlement-service.mjs';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

// Historical v1 cards must pick up the policy on read, not require reimport/rewrite.
const body=(key,score,reworks=0,status='已交付待验收')=>[
  '【ALL 任务结算卡 v1 · '+key+'】','1. 时间：未回报','2. 自评分：'+score+'/100｜已完成隔离验证',
  '3. 消耗 token：未回报','4. 结果与证据：已核对合成数据','5. 人类评分：待你评分',
  '6. 状态与返工：'+status+'｜'+reworks].join('\n');
const event=(key,score,n=0,aborted=false)=>({eventId:key+':'+n,provider:'codex',profile:'test',nativeId:'synthetic',
  at:1+n,role:'assistant',final:true,text:body(key,score,n,aborted?'已中止':'已交付待验收')});
const summary=(defaultedCount,humanCount,effectiveAverage,humanAverage)=>({defaultedCount,humanCount,effectiveAverage,humanAverage});
const scoreOf=c=>[c.effectiveScore,c.scoreSource,c.humanScore,c.status];

test('defaults are derived per revision; explicit zero and explicit equal-to-self remain independent human feedback',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());const store=new TaskSettlementStore(db);
  assert.deepEqual(store.scoring(),summary(0,0,null,null));
  const a=store.capture(event('a',100)).id,b=store.capture(event('b',0,0,true)).id;
  assert.deepEqual(scoreOf(store.get(a)),[100,'self-default',null,'delivered']);
  assert.deepEqual(scoreOf(store.get(b)),[0,'self-default',null,'aborted']);
  assert.deepEqual(store.scoring(),summary(2,0,50,null));
  assert.deepEqual(scoreOf(store.rate(a,0,undefined,1)),[0,'human',0,'delivered']);
  assert.deepEqual(scoreOf(store.rate(b,0,undefined,1)),[0,'human',0,'aborted']);
  assert.deepEqual(store.scoring(),summary(0,2,0,0));
  store.capture(event('a',80,1));
  assert.deepEqual(store.history(a).map(scoreOf),[[80,'self-default',null,'delivered'],[0,'human',0,'delivered']]);
  assert.deepEqual(store.list(100,0,true).map(r=>r.id),[a]);assert.deepEqual(store.scoring(),summary(1,1,40,0));
  assert.throws(()=>store.rate(a,100,'accepted',1));assert.equal(store.get(a).status,'delivered');
  assert.equal(store.capture(event('a',80,1)).inserted,false);assert.deepEqual(store.scoring(),summary(1,1,40,0));
  store.rate(a,100,'accepted',2);assert.deepEqual(scoreOf(store.rate(a,88,undefined,2)),[88,'human',88,'accepted']);
  assert.deepEqual(store.scoring(),summary(0,2,44,44));
  assert.equal(store.forgetSession('codex','test','synthetic'),2);assert.deepEqual(store.scoring(),summary(0,0,null,null));
});

test('existing scores survive restart; optional override and defaults-only filter are consistent across capture, IPC and feedback',async t=>{
  const root=realpathSync(tmpdir()),dir=mkdtempSync(join(root,'all-score-test-'));
  const work=openWorkspace(join(dir,'all.sqlite')),dbPath=join(dir,'settlement.sqlite');
  let older=new DatabaseSync(dbPath);const legacy=new TaskSettlementStore(older);
  const a=legacy.capture(event('legacy-a',98)).id,b=legacy.capture(event('legacy-b',76)).id;
  legacy.rate(b,0,'rework',1);older.close();
  const open=()=>new SettlementService(work,dbPath,()=>[],dir,true,()=>{});
  let service=open();t.after(()=>{service?.close();work.close();
    assert.match(relative(root,dir),/^all-score-test-[A-Za-z0-9]+$/u);rmSync(dir,{force:true,recursive:true,maxRetries:3});});
  const get=()=>service.execute({op:'list',offset:0,pendingOnly:true});
  let s=await get();
  assert.equal(service.pendingRatings(),0);assert.equal(s.total,2);assert.equal(s.page.total,1);assert.deepEqual(s.cards.map(c=>c.id),[a]);
  assert.deepEqual(s.scoring,summary(1,1,49,0));
  await assert.rejects(service.execute({op:'rate',id:a,score:98,status:'delivered',revision:1}));
  await assert.rejects(service.execute({op:'rate',id:a,score:98,status:null,revision:1}));
  s=await service.execute({op:'rate',id:a,score:98,revision:1});
  assert.equal(s.page.total,0);assert.deepEqual(s.scoring,summary(0,2,49,49));
  service.close();service=open();
  s=await service.execute({op:'status'});
  assert.deepEqual(scoreOf(s.cards.find(c=>c.id===a)),[98,'human',98,'delivered']);
  assert.deepEqual(scoreOf(s.cards.find(c=>c.id===b)),[0,'human',0,'rework']);
  assert.deepEqual(s.scoring,summary(0,2,49,49));assert.equal(service.pendingRatings(),0);
});
