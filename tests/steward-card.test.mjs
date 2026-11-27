import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {StewardMemory} from '../dist/desktop/main/steward-memory.mjs';
import {EvidenceLookup} from '../dist/desktop/main/steward-search.mjs';
import {readPersonCard,editPersonCard} from '../dist/desktop/main/steward-card.mjs';

const c=(facet,value,project='')=>({kind:project?'project':'person',project,facet,value,evidence:'原文：'+value});
function rig(t){const db=new StewardStore(':memory:').db;t.after(()=>db.close());return [db,new StewardMemory(db)];}
test('card projects only confirmed self facts in the five dimensions; notebook filter counts/pages only personal leads',t=>{
  const [db,m]=rig(t);assert.deepEqual(readPersonCard(db),{rows:[],pending:0});
  m.remember(c('background','从事交互设计'));m.remember(c('goal','筹备两个工作坊','沿海田野调查'));
  m.remember({...c('background','不属于空项目的个人行'),project:'有项目'});
  for(let i=0;i<10;i++)m.add(c('goal','待核实的方案'+i),'本地线索');
  m.add(c('motivation','项目待核实动机','沿海田野调查'),'本地线索');
  const card=readPersonCard(db);
  assert.equal(card.rows.length,1);assert.equal(card.rows[0].text,'从事交互设计');assert.equal(card.pending,10);
  assert.equal(m.page('pending',0,true).rows.length,8);
  assert.equal(m.page('pending',99,true).page,1);
  assert.equal(m.page('pending',99,true).rows.length,2);
  assert.ok(m.page('confirmed',0,true).rows.every(r=>r.kind==='person'&&!r.project));
  assert.equal(m.page('pending',1).rows.length,3,'unfiltered notebook still includes project clues');
});
test('one manual addition is a durable confirmed memory, with no second profile or implicit sharing',t=>{
  const dir=mkdtempSync(join(tmpdir(),'all-person-card-')),file=join(dir,'fixture.sqlite');
  t.after(()=>{for(const suffix of ['','-wal','-shm','-journal'])rmSync(file+suffix,{force:true});rmdirSync(dir);});
  let db=new StewardStore(file).db;
  try{
    new StewardMemory(db);editPersonCard(db,{facet:'strength',text:'我擅长将线索整理成故事'});editPersonCard(db,{facet:'strength',text:' 我擅长将线索整理成故事 '});
    editPersonCard(db,{facet:'longGoal',text:'长期维护一份地方档案'});
  }finally{db.close();}
  db=new StewardStore(file).db;
  try{
    const m=new StewardMemory(db),card=readPersonCard(db);assert.equal(card.rows.length,2);assert.equal(card.pending,0);
    assert.equal(m.counts().share,false);assert.equal(m.counts().confirmed,2);assert.ok(card.rows.every(r=>/人物卡/u.test(r.source)));
    assert.equal(card.rows.find(r=>r.facet==='strength').text,'我擅长将线索整理成故事');
  }finally{db.close();}
});
test('edit corrects one fact in place, protects the earlier evidence and rejects conflicts, forged ids, cross-facet, pending and secrets',t=>{
  const [db,m]=rig(t);
  m.remember(c('preference','先听完想法'));m.remember(c('preference','先给选项'));
  m.add(c('preference','先出草图'),'本机线索');m.remember(c('goal','收集样本','田野录音'));
  const original=m.facts().find(r=>r.text==='先听完想法'),id=original.id;
  const edit={facet:'preference',text:'先和我商量',expected:original.text,id};
  editPersonCard(db,edit);
  const row=m.facts().find(r=>r.id===id);assert.equal(row.text,edit.text);assert.equal(row.evidence,original.evidence);
  assert.ok(row.source.includes(original.source));assert.ok(row.source.includes('人物卡中更正'));
  for(const bad of [
    {...edit,text:'另一个窗口旧草稿'}, {...edit,id:9999}, {...edit,facet:'goal',expected:edit.text},
    {...edit,expected:edit.text,text:'先给选项'}, {facet:'preference',text:'先出草图'},
    {...edit,id:m.facts().find(r=>r.kind==='project').id,expected:'收集样本'},
    {...edit,id:m.page('pending',0).rows[0].id,expected:'先出草图'},
    {facet:'strength',text:' API key: abcdef12345 '},{facet:'preference',text:'  '},
    {facet:'background',text:'有控制符\u0000'}, {facet:'progress',text:'不是个人维度'},
    {facet:'goal',text:'假的',project:'田野录音'}, {facet:'goal',text:'目标',expected:'没有条目'},
  ])assert.throws(()=>editPersonCard(db,bad));
  assert.equal(m.facts().find(r=>r.id===id).text,edit.text);
});
test('manual corrections keep retrieval linked and forgetting suppresses both spellings with no remaining plaintext',t=>{
  const [db,m]=rig(t),facet='goal',old='记录海岸灯塔',next='记录海湾灯船';
  editPersonCard(db,{facet,text:old});
  const id=readPersonCard(db).rows[0].id;
  editPersonCard(db,{id,facet,expected:old,text:next});
  assert.equal(m.add(c(facet,next),'重复导入'),0);
  db.exec("CREATE TABLE steward_learn_job(job TEXT PRIMARY KEY,visible INTEGER,state TEXT,version TEXT); INSERT INTO steward_learn_job VALUES('unit',1,'done','v1')");
  const lookup=new EvidenceLookup(db);
  lookup.add('unit','我的目标是记录海湾灯船。',[c(facet,next)]);
  assert.equal(lookup.query('灯船').length,1);
  m.review(id,'forget');
  assert.deepEqual(readPersonCard(db),{rows:[],pending:0});assert.equal(lookup.query('灯船').length,0);
  for(const text of [old,next]){
    assert.equal(m.add(c(facet,text),'重复导入'),0);assert.throws(()=>editPersonCard(db,{facet,text}));
    for(const table of ['steward_memory','steward_memory_alias'])assert.ok(!JSON.stringify(db.prepare('select * from '+table).all()).includes(text));
  }
});
