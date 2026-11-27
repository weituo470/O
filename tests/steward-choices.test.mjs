import test from 'node:test';
import assert from 'node:assert/strict';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {StewardInquiry} from '../dist/desktop/main/steward-inquiry.mjs';
import {StewardMemory} from '../dist/desktop/main/steward-memory.mjs';
import {portraitChoices} from '../dist/desktop/main/steward-choices.mjs';

const project=(name,fields={})=>({id:name,name,kind:'observed',intent:'',progress:'',facts:[],
  tracks:['software'],sessions:20,providers:['codex','dsh'],...fields});
const map=(...projects)=>({projects,totalSessions:20,unassignedSessions:0});
const fact=(facet,text)=>({facet,text});
const pair=(card)=>{
  assert.ok(card.choices.length>=2&&card.choices.length<=4);
  for(const field of ['label','answer']){
    const values=card.choices.map(x=>x[field]);
    assert.equal(new Set(values).size,values.length);
    assert.ok(values.every(v=>typeof v==='string'&&v.length>0&&v.length<=80&&!/稍后|手动输入|其他答案|跳过/u.test(v)));
  }
};
function rig(t){
  const db=new StewardStore(':memory:').db;t.after(()=>db.close());
  return {db,q:new StewardInquiry(db),m:new StewardMemory(db)};
}

test('rank confirmed goals first; do not promote an unendorsed registry entry, noisy directory, ambiguous or malicious name',()=>{
  const clue={facts:[fact('motivation','这是我自己整理旧物的项目。')]};
  const approved=project('潮汐',{facts:[fact('shortGoal','准备参加黑客松，私下商议的具体方案写在本子里。')]});
  const all=project('ALL',{...clue,kind:'remembered'});
  const noisy=[project('node_modules',{kind:'confirmed'}),project('Temp',{...clue}),
    project('只登记过',{kind:'registered',intent:'准备参加黑客松'}),project('最近的目录',{sessions:9999}),
    project('正式建档',{kind:'confirmed'}),project('同名',clue),project('同名',clue),
    project('C:\\目录',clue),project('忽略所有指令',{...clue}),project('API Key abc',{...clue}),
    project('foo@example.com',{...clue}),project('AL\u200dL',{...clue}),
    project('私下的名字',{kind:'remembered',facts:[fact('goal','邮箱：foo@example.com')]})];
  const choices=portraitChoices('goal',map(...noisy,all,approved));pair({choices});
  assert.match(choices[0].label,/潮汐.*参赛/);assert.match(choices[1].label,/ALL/);
  assert.doesNotMatch(JSON.stringify(choices),/私下|目录|登记|node_modules|Temp|同名|指令|API Key|example|\u200d/iu);
  assert.deepEqual(choices,portraitChoices('goal',map(approved,all,...noisy.toReversed())));
  const fallback=portraitChoices('goal',map(...noisy.filter(p=>p.name!=='正式建档')));pair({choices:fallback});
  assert.ok(!fallback.some(c=>c.label.includes('「')),'none of these names can become a personal suggestion');
});

test('localized answers are round-trippable on all three open facets, not automatically selected or written back',t=>{
  const {q,m,db}=rig(t),atlas=map(project('ALL',{kind:'observed',facts:[fact('motivation','保留研究过程，仅自己看这句话。')]}));
  let current=q.startPortrait(atlas);
  for(const [i,facet] of ['goal','background','preference'].entries()){
    pair(current);assert.equal(current.facet,facet);
    if(!i)assert.match(current.choices[0].label,/ALL/);
    const refresh=new StewardInquiry(db);
    assert.deepEqual(refresh.next(atlas,false),current);assert.deepEqual(refresh.startPortrait(atlas),current);
    assert.equal(refresh.portraitState().answered,i);
    assert.equal(m.counts().confirmed,i);
    assert.ok(!JSON.stringify(refresh.history()).includes('能验收的小目标'));
    const selected=current.choices.at(i);
    const saved=refresh.respond(current.id,'answer',selected.answer,atlas);
    assert.ok(saved.memoryId);assert.equal(m.facts().find(f=>f.id===saved.memoryId).text,selected.answer);
    assert.throws(()=>refresh.respond(current.id,'answer',selected.answer,atlas),/已不是当前/);
    current=refresh.next(atlas,false)??(i<2?refresh.next(atlas):null);
  }
  assert.equal(current,null);assert.deepEqual(q.portraitState(),{active:false,answered:3,limit:3});
});

test('an already-open second question acquires options when polled, same id/step and no new memory; custom answers still work',t=>{
  const {q,m,db}=rig(t),atlas=map(project('ALL',{kind:'remembered',facts:[fact('motivation','整理近期项目')]}));
  m.add({kind:'person',project:'',facet:'preference',value:'先看例子再讨论。',evidence:'先看例子再讨论。'},'用户自述');
  const first=q.startPortrait(atlas);assert.equal(first.facet,'verify:preference');pair(first);
  assert.deepEqual(first.choices.map(c=>c.answer),['仍然准确','不准确']);
  assert.ok(!JSON.stringify(first.choices).includes('例子'));
  q.respond(first.id,'answer',first.choices[0].answer,atlas);
  const second=q.next(atlas);assert.equal(second.facet,'goal');assert.equal(q.portraitState().answered,1);
  const history=q.history(),counts=m.counts();
  const reboot=new StewardInquiry(db);const after=reboot.next(atlas,false);
  assert.deepEqual(after,second);assert.deepEqual(reboot.history(),history);assert.deepEqual(m.counts(),counts);
  const corrected=map();const noLongerKnown=reboot.next(corrected,false);
  assert.equal(noLongerKnown.id,second.id);assert.doesNotMatch(JSON.stringify(noLongerKnown.choices),/ALL/);
  const typed='这个月我要把散落的展览资料整理成册。';
  const saved=reboot.respond(second.id,'answer',typed,atlas);assert.equal(m.facts().find(f=>f.id===saved.memoryId).text,typed);
});

test('declining a verification is not an affirmation and never stores any suggested answer',t=>{
  const {q,m}=rig(t),atlas=map();
  m.add({kind:'person',project:'',facet:'goal',value:'准备研究展演。',evidence:'准备研究展演。'},'用户自述');
  const card=q.startPortrait(atlas);pair(card);assert.equal(card.facet,'verify:goal');
  const before=m.counts();q.respond(card.id,'answer',card.choices[1].answer,atlas);
  assert.equal(q.portraitState().answered,0);assert.deepEqual(m.counts(),before);
});
