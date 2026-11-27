import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative,isAbsolute,sep} from 'node:path';
import {StewardInquiry} from '../dist/desktop/main/steward-inquiry.mjs';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {StewardMemory} from '../dist/desktop/main/steward-memory.mjs';
const DAY=86400000;
const p=(name,more={})=>({id:'id:'+name,name,kind:'confirmed',intent:'',progress:'',tracks:['software'],sessions:4,providers:['codex'],facts:[],...more});
const map=(...projects)=>({projects,totalSessions:projects.reduce((n,p)=>n+p.sessions,0),unassignedSessions:0});
function rig(t){
  const db=new StewardStore(':memory:').db;t.after(()=>db.close());let time=100*DAY;
  const q=new StewardInquiry(db,()=>time),m=new StewardMemory(db);
  return {q,m,db,wait:(days=1.01)=>time+=days*DAY};
}
const fact=(project,facet,value)=>({kind:project?'project':'person',project,facet,value,evidence:value});

test('portrait: real-world trigger shape (6 pending, 0 confirmed person, project answered 1h ago); a local confirmation, not an invented identity',t=>{
 const {q,m,db,wait}=rig(t),atlas=map(p('潮汐'));
 const project=q.next(atlas);q.respond(project.id,'answer','保留社区口述史。',atlas);wait(1/24);
 for(let i=0;i<5;i++)m.add(fact('项目'+i,'shortGoal','交付可用版本'+i),'项目线索');
 m.add(fact('','preference','我希望先看到实机验收。'),'自己的发言');
 assert.equal(m.counts().pending,6);assert.equal(q.next(atlas),null);
 const first=q.startPortrait(atlas);assert.equal(first.project,'');assert.equal(first.mode,'portrait');assert.equal(first.facet,'verify:preference');
 assert.match(first.reason,/待核对/);assert.ok(!m.facts().some(x=>x.kind==='person'));
 assert.deepEqual(q.portraitState(),{active:true,answered:0,limit:3});
 const fresh=new StewardInquiry(db,()=>101*DAY);
 assert.deepEqual(fresh.startPortrait(atlas),first);assert.deepEqual(fresh.next(atlas,false),first);
 const saved=fresh.respond(first.id,'answer','是的',atlas);assert.equal(saved.memoryId,m.facts().find(x=>x.kind==='person')?.id);
 assert.throws(()=>fresh.respond(first.id,'answer','是的',atlas));assert.equal(fresh.portraitState().answered,1);
 const second=fresh.next(atlas);assert.equal(second.facet,'goal');assert.equal(second.mode,'portrait');
 fresh.respond(second.id,'answer','发布一个可以让社区试用的版本。',atlas);
 const third=fresh.startPortrait(atlas);assert.equal(third.facet,'background');assert.doesNotMatch(third.question,/姓名|身份证/);
 fresh.respond(third.id,'answer','我的日常工作是社区访谈。',atlas);
 assert.deepEqual(fresh.portraitState(),{active:false,answered:3,limit:3});assert.equal(fresh.startPortrait(atlas),null);
 assert.deepEqual(m.facts().filter(x=>x.kind==='person').map(x=>x.facet).sort(),['background','goal','preference']);
 assert.equal(m.counts().pending,5);assert.equal(m.counts().share,false);
 assert.ok(!JSON.stringify(fresh.history()).includes('实机验收'));
});

test('portrait: defers current project atomically, remembers pause, restores the original project & never guesses from a blank workspace',t=>{
 const {q,m,wait}=rig(t),atlas=map(p('鹿原'));
 const ordinary=q.next(atlas);const a=q.startPortrait(atlas);assert.equal(a.facet,'goal');assert.equal(a.mode,'portrait');
 assert.equal(q.history().find(x=>x.id===ordinary.id).status,'deferred');
 assert.throws(()=>q.respond(ordinary.id,'answer','给错问题的回复',atlas));
 assert.throws(()=>q.respond(a.id,'answer','为什么？',atlas));assert.equal(q.portraitState().answered,0);
 q.pausePortrait();assert.equal(q.portraitState().active,false);
 assert.equal(q.startPortrait(atlas),null);assert.equal(q.next(atlas),null);wait(2);
 assert.equal(q.startPortrait(atlas),null);assert.equal(q.next(atlas).id,ordinary.id);assert.deepEqual(m.facts(),[]);
 wait(14);const resumed=q.startPortrait(atlas);assert.equal(resumed.mode,'portrait');
 assert.match(q.respond(resumed.id,'answer','别再问我了。',atlas).notice,/停止/);wait(90);
 assert.equal(q.startPortrait(atlas),null);assert.equal(q.next(atlas).id,ordinary.id);
});

test('portrait: privately filtered or dismissed clues do not surface as another version of the same question',t=>{
 const {q,m,wait}=rig(t),empty=map();
 m.add(fact('','background','我叫张三。'),'个人口述');m.add(fact('','goal','想发布内部工具。'),'个人口述');
 const g=q.next(empty);assert.equal(g.facet,'verify:goal');
 q.respond(g.id,'never',undefined,empty);
 assert.equal(q.startPortrait(empty),null,'recent dismissal wins over immediate automatic activation');
 wait(2);
 const a=q.startPortrait(empty);assert.equal(a.facet,'preference');assert.doesNotMatch(a.question+a.reason,/张三|内部工具/);
 q.respond(a.id,'answer','暂时不想说。',empty);assert.deepEqual(m.facts(),[]);
 wait(2);assert.equal(q.startPortrait(empty),null);assert.equal(q.next(empty),null);
});

test('portrait: cold start is possible; known background and focus are not asked for again',t=>{
 const {q,m,db}=rig(t),empty=map();
 assert.equal(q.next(empty),null);
 db.prepare('INSERT INTO steward_user_profile VALUES(1,?,?,0,1)').run('搭档','我做工业设计，目标是把新工具交给同事试用。');
 const a=q.startPortrait(empty);assert.equal(a.facet,'preference');
 q.respond(a.id,'answer','先给例子，然后再说原理。',empty);
 assert.equal(q.portraitState().active,false);assert.equal(q.portraitState().answered,1);
 assert.equal(q.startPortrait(empty),null);assert.equal(m.counts().confirmed,1);
});

test('one evidence-backed gap at a time; explicit answer is durable, attributable, editable and removable',t=>{
 const {q,m,wait}=rig(t);const atlas=map(p('潮汐'),p('临港',{kind:'registered',sessions:0}));
 const first=q.next(atlas);assert.equal(first.project,'潮汐');assert.equal(first.facet,'motivation');assert.match(first.reason,/建档/);
 assert.equal(q.next(atlas).id,first.id);assert.ok(!first.question.includes('临港'));
 assert.throws(()=>q.respond(first.id,'answer','是的',atlas),/具体/);
 assert.throws(()=>q.respond(first.id,'answer','API key: testing-123',atlas),/密码/);
 assert.throws(()=>q.respond(first.id+1,'answer','另一个问题',atlas));
 const r=q.respond(first.id,'answer','让沿海社区能保存自己的口述史。',atlas);
 assert.ok(r.memoryId);const f=m.facts()[0];assert.equal(f.project,'潮汐');assert.equal(f.facet,'motivation');
 assert.match(f.evidence,/为什么.*\n.*口述史/s);assert.match(f.source,/总管补问/);assert.equal(m.counts().share,false);
 assert.equal(q.next(atlas),null);wait();assert.notEqual(q.next(atlas)?.facet,'motivation');
 m.review(f.id,'accept','帮助社区保留访谈记录');assert.equal(m.facts()[0].text,'帮助社区保留访谈记录');
 m.review(f.id,'forget');assert.deepEqual(m.facts(),[]);assert.ok(!JSON.stringify(q.history()).includes('口述史'));
 assert.equal(q.history().find(e=>e.id===first.id).memoryId,r.memoryId);
});

test('pending evidence can withdraw an open question before it is answered; no guessed facts or duplicates',t=>{
 const {q,m,wait}=rig(t),atlas=map(p('灯塔',{progress:'完成访谈'}));
 const pending=q.next(atlas);assert.equal(pending.facet,'motivation');
 m.add(fact('灯塔','shortGoal','项目的短期目标是保存社区历史。'),'合成用户发言');
 const res=q.respond(pending.id,'answer','过时的问题',atlas);assert.equal(res.memoryId,undefined);
 assert.equal(q.history()[0].status,'resolved');assert.deepEqual(m.facts(),[]);
 assert.equal(q.next(atlas),null);wait();const after=q.next(atlas);
 assert.ok(!after||!['motivation','progress','shortGoal'].includes(after.facet));
});

test('directory is a clue, not a project: ignore noisy/ambiguous leads; positive/negative disambiguation precedes tracking',t=>{
 const {q,m,wait}=rig(t);
 const noisy=map(p('node_modules',{kind:'observed',sessions:99}),p('草纸',{kind:'observed',sessions:1}),
   p('同名',{kind:'observed',sessions:77,id:'left'}),p('同名',{kind:'observed',sessions:50,id:'right'}));
 assert.equal(q.next(noisy),null);
 const atlas=map(p('白杉',{kind:'observed',sessions:15}),p('石竹',{kind:'observed',sessions:7,providers:['codex','dsh']}));
 const a=q.next(atlas);assert.equal(a.facet,'scope');assert.deepEqual(m.facts(),[]);
 assert.throws(()=>q.respond(a.id,'answer','哪个目录',atlas),/不能替你猜/);
 q.respond(a.id,'answer','不用，只是一个临时目录。',atlas);assert.deepEqual(m.facts(),[]);
 wait(3);assert.equal(q.next(atlas),null);wait(5);const b=q.next(atlas);
 assert.ok(b&&b.project!==a.project);q.respond(b.id,'answer','是，需要跟进',atlas);
 assert.equal(m.facts()[0].project,b.project);assert.equal(m.facts()[0].facet,'background');wait(8);
 assert.equal(q.next(atlas).facet,'motivation');
});

test('persists current card, cooldown, skip and permanent suppression across reopen',t=>{
 let db;const dir=mkdtempSync(join(tmpdir(),'all-inquiry-'));t.after(()=>{if(db?.isOpen)db.close(); const rel=relative(tmpdir(),dir);assert.ok(!isAbsolute(rel)&&!rel.includes(sep)&&rel.startsWith('all-inquiry-'));rmSync(dir,{recursive:true,force:true});});
 const path=join(dir,'isolated.sqlite');let time=0;
 const scope=map(p('白杉',{kind:'observed',sessions:12}));
 db=new DatabaseSync(path);let q=new StewardInquiry(db,()=>time);
 const a=q.next(scope);db.close();
 db=new DatabaseSync(path);q=new StewardInquiry(db,()=>time);
 assert.deepEqual(q.next(scope),a);q.respond(a.id,'skip',undefined,scope);
 time+=10*DAY;assert.equal(q.next(scope),null);time+=5*DAY;
 const b=q.next(scope);assert.ok(b&&b.id!==a.id);q.respond(b.id,'never',undefined,scope);
 time+=365*DAY;assert.equal(q.next(scope),null);assert.deepEqual(q.history().map(h=>h.status),['never','skipped']);
});

test('verifies the original preference in chat before asking for a new focus; personal answers are not attached to a project',t=>{
 const {q,m,wait}=rig(t),empty=map();assert.equal(q.next(empty),null);
 m.add(fact('','preference','偏好先验证再发布'),'本人陈述');
 const candidate=m.page('pending',0).rows[0], asked=q.next(empty);
 assert.equal(asked.facet,'verify:preference');assert.match(asked.question,/偏好先验证再发布/);assert.equal(asked.project,'');
 assert.equal(q.respond(asked.id,'answer','是的',empty).memoryId,candidate.id);
 assert.equal(m.facts()[0].text,'偏好先验证再发布');assert.equal(m.counts().confirmed,1);
 assert.equal(q.next(empty),null);wait();
 const a=q.next(empty);assert.ok(a&&!a.project&&a.facet==='goal');q.respond(a.id,'answer','把一个小工具交给社区试用',empty);
 const f=m.facts().find(f=>f.facet==='goal');assert.equal(f.kind,'person');assert.equal(f.project,'');
});

test('empty profile: work evidence makes a personal collaboration question possible above dozens of unverified folders, never a real-name question',t=>{
 const {q,m,wait}=rig(t);
 const unverified=Array.from({length:64},(_,i)=>p('目录'+i,{kind:'observed',sessions:25}));
 const atlas=map(...unverified,p('杉林',{kind:'registered',intent:'创建目录',progress:'已归档第一批',sessions:0,providers:[]}));
 const a=q.next(atlas);assert.equal(a.facet,'goal');assert.equal(a.project,'');
 assert.match(a.reason,/登记或口述/);assert.doesNotMatch(a.question,/姓名|实名|叫什么|身份证/);
 assert.throws(()=>q.respond(a.id,'answer','是的',atlas),/具体/);assert.deepEqual(m.facts(),[]);
 const answer=q.respond(a.id,'answer','优先推进能给社区试用的第一版。',atlas);
 const fact=m.facts().find(f=>f.id===answer.memoryId);assert.equal(fact.kind,'person');assert.equal(fact.facet,'goal');
 assert.equal(fact.text,'优先推进能给社区试用的第一版。');wait(3);assert.notEqual(q.next(atlas)?.facet,'goal');
});

test('credible learned utterances can prompt for focus even when no registry, profile, or confirmed personal statements exist',t=>{
 const {q,m,db}=rig(t);const folders=map(p('临时',{kind:'observed',sessions:66}));
 db.exec('CREATE TABLE steward_learn_job(visible INTEGER,statements INTEGER); INSERT INTO steward_learn_job VALUES(0,4),(1,0)');
 assert.equal(q.next(folders),null);
 db.exec('INSERT INTO steward_learn_job VALUES(1,3)');const a=q.next(folders);
 assert.equal(a.facet,'goal');assert.match(a.reason,/本机记录里识别到了你的发言/);
 q.respond(a.id,'answer','不确定',folders);assert.deepEqual(m.facts(),[]);
});

test('two concrete project verifications can lead but do not permanently starve a pending personal goal; never ask for the same already-known focus',t=>{
 const {q,m,wait}=rig(t);const atlas=map(p('流沙',{kind:'registered'}),p('青原'));
 for(const [project,facet] of [['流沙','shortGoal'],['青原','longGoal'],['波谷','motivation'],['南山','goal']])
   m.add(fact(project,facet,'为'+project+'做可重复使用的工作笔记。'),'本机原句');
 m.add(fact('','goal','我想先完成第一项社区试点。'),'用户自己说');
 const original=m.page('pending',0).rows.find(r=>r.kind==='person');
 for(let n=0;n<2;n++){const a=q.next(atlas);assert.ok(a.project&&a.facet.startsWith('verify:'));q.respond(a.id,'answer','是的',atlas);wait();}
 const personal=q.next(atlas);assert.equal(personal.facet,'verify:goal');assert.equal(personal.project,'');
 assert.equal(q.respond(personal.id,'answer','现在优先为社区整理无障碍笔记。',atlas).memoryId,original.id);
 const updated=m.facts().find(f=>f.id===original.id);assert.equal(updated.text,'现在优先为社区整理无障碍笔记。');assert.equal(updated.project,'');
 wait(3);assert.ok(q.next(atlas)?.project);
});

test('local evidence: distinguish unverified project records and ask for confirmation of the specific missing part',t=>{
 const {q,m,wait}=rig(t);
 const make=task=>map(p('灯塔',{kind:'registered',intent:'记录海岸变化',localEvidence:[{source:'项目登记 · 上次任务',text:task}]}));
 const atlas=make('完成第一轮海岸线采样');const a=q.next(atlas);assert.equal(a.facet,'progress');assert.match(a.question,/上次任务.*第一轮海岸线采样/);
 const changed=make('完成第二轮海岸线采样');assert.equal(q.respond(a.id,'answer','是的',changed).memoryId,undefined);assert.equal(m.counts().confirmed,0);
 wait();const b=q.next(changed);q.respond(b.id,'answer','是的',changed);assert.equal(m.facts()[0].text,'完成第二轮海岸线采样');
});

test('disabling project visibility withdraws an open cue; allowNew=false never generates one',t=>{
 const {q}=rig(t);const atlas=map(p('灯塔'));
 assert.equal(q.next(atlas,false),null);assert.equal(q.history().length,0);
 const a=q.next(atlas);assert.equal(q.next(atlas,false).id,a.id);
 assert.equal(q.next(map(),false),null);assert.equal(q.history()[0].status,'resolved');
 assert.equal(q.next(atlas,false),null);
});

test('an unfiled project with two suggested horizons: check the original row, never both at once or an extra duplicate',t=>{
 const {q,m,db,wait}=rig(t), atlas=map(p('别的项目'));
 const short=fact('堤岸','shortGoal','先到社区书展介绍第一版。');
 const long=fact('堤岸','longGoal','长期交给社区自己维护。');
 m.add(short,'合成历史 · 用户原句');m.add(long,'合成历史 · 用户原句');
 const stored=m.page('pending',0).rows, sid=stored.find(f=>f.facet==='shortGoal').id,lid=stored.find(f=>f.facet==='longGoal').id;
 const a=q.next(atlas);assert.equal(a.project,'堤岸');assert.equal(a.facet,'verify:shortGoal');
 assert.match(a.question,/社区书展/);assert.match(a.reason,/待核对.*用户原句/);
 assert.equal(q.next(atlas).question,a.question);assert.equal(m.facts().length,0);
 assert.ok(!JSON.stringify(q.history()).includes(short.value));
 const reply=q.respond(a.id,'answer','是，仍然准确',atlas);assert.equal(reply.memoryId,sid);
 assert.equal(m.facts()[0].text,short.value);assert.equal(m.facts()[0].evidence,short.evidence);
 assert.equal(m.counts().pending,1);assert.equal(q.next(atlas),null);
 wait();const b=q.next(atlas);assert.equal(b.facet,'verify:longGoal');
 const changed=q.respond(b.id,'answer','不对，现在计划把它做成公开课程。',atlas);assert.equal(changed.memoryId,lid);
 const corrected=m.facts().find(f=>f.id===lid);assert.equal(corrected.text,'现在计划把它做成公开课程。');assert.match(corrected.source,/更正/);
 assert.equal(corrected.evidence,long.evidence);assert.equal(db.prepare('SELECT count(*) n FROM steward_memory').get().n,2);
 wait();assert.ok(!q.next(atlas)?.facet.startsWith('verify:'));
});

test('skipping or denying a suggestion does not implicitly remember it; reviewing it elsewhere invalidates a stale prompt',t=>{
 const {q,m,wait}=rig(t), atlas=map();m.add(fact('山间','motivation','保留民间乐谱。'),'合成用户发言');
 const a=q.next(atlas);assert.equal(a.facet,'verify:motivation');q.respond(a.id,'skip',undefined,atlas);
 assert.equal(m.counts().pending,1);wait(2);assert.equal(q.next(atlas),null);
 wait(13);const b=q.next(atlas);q.respond(b.id,'answer','不是',atlas);assert.equal(m.counts().confirmed,0);assert.equal(m.counts().pending,1);
 wait(40);assert.equal(q.next(atlas),null);
 m.add(fact('远星','goal','保留声音样本。'),'合成用户发言');const c=q.next(atlas);assert.equal(c.project,'远星');
 const duplicate=m.page('pending',0).rows.find(f=>f.project==='远星');m.review(duplicate.id,'forget');
 const stale=q.respond(c.id,'answer','是的',atlas);assert.equal(stale.memoryId,undefined);assert.equal(m.facts().length,0);
 assert.ok(!JSON.stringify(q.history()).includes('保留声音样本'));
});
