import test from 'node:test';
import assert from 'node:assert/strict';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {StewardMemory} from '../dist/desktop/main/steward-memory.mjs';
import {StewardLearning} from '../dist/desktop/main/steward-learning.mjs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

function setup(t){
 const workspace=openWorkspace(':memory:'),local=new StewardStore(':memory:').db,memory=new StewardMemory(local);
 const sources=[],closed={value:false};
 const close=()=>{if(!closed.value){closed.value=true;local.close();workspace.close();}};t.after(close);
 function source(provider,active='main'){
  const s={provider,root:join(tmpdir(),'synthetic-all-learn',provider),profile:'fixture'};
  sources.push(s);
  workspace.prepare('INSERT INTO index_source VALUES(?,?,?,?,?,?,?,?,?)').run(provider,'fixture',active,'ready','local-log-files',5,'{}','[]',1);
  return s;
 }
 function item(provider,n,{archived=0,profile='main',updated='2026-01-01',seen=5}={}){
  const id='fixture-'+n;
  workspace.prepare('INSERT INTO session_directory(origin,profile,native_id,configured_profile,updated_at,archived,visibility,last_seen) VALUES(?,?,?,?,?,?,?,?)')
   .run(provider,profile,id,'fixture',updated,archived,'local-log',seen);
  return id;
 }
 function engine(read){const e=new StewardLearning({workspace,local,memory,sources:()=>sources,projectNames:()=>['潮汐'],
   prepare:async src=>({provider:src.provider}),read});
  return e;
 }
 async function drain(e){for(let n=0;n<500;n++){if(!await e.runOnce(24))return;}throw Error('queue never exhausted');}
 return {workspace,local,memory,sources,source,item,engine,drain,close};
}
test('full queue includes older/archived records, marks incomplete honestly and excludes stale/non-user local rows; requires separate body consent',async t=>{
 const f=setup(t);f.source('dsh');f.source('codex');
 for(let n=0;n<19;n++)f.item('codex',n,{archived:n<3?1:0});
 f.item('codex',90,{seen:2});f.item('dsh',1);
 const ins=f.local.prepare('INSERT INTO steward_message(role,text,scope) VALUES(?,?,?)');ins.run('user','我偏好先做访谈',-1);ins.run('assistant','我偏好伪造的线索',0);
 let calls=0;
 const e=f.engine(async(_inv,j)=>{calls++;
  if(j.provider==='dsh')return {texts:[],cursor:'',done:true,partial:true,error:'非本人发言'};
  if(j.nativeId==='fixture-7')return {texts:[],cursor:'',done:true,error:'不可读'};
  return {texts:['潮汐的目的是复盘社区观察。'],cursor:'',done:true};
 });
 assert.equal(await e.runOnce(),false);assert.equal(calls,0);assert.equal(e.status().enabled,false);
 e.enable(true);await f.drain(e);const st=e.status();
 assert.deepEqual([st.total,st.done,st.partial,st.failed,st.unread],[21,19,1,1,0]);
 assert.deepEqual(st.permitted.sort(),['codex','dsh']);assert.equal(st.statements,19);assert.equal(st.candidates,2);
 const page=f.memory.page('pending',0);assert.equal(page.rows.length,2);assert.ok(page.rows.some(x=>x.evidence==='我偏好先做访谈'));assert.deepEqual(f.memory.facts(),[]);
 assert.ok(st.gaps.some(g=>g.provider==='dsh'&&g.reason==='非本人发言'));assert.equal(calls,20);
 const id=f.item('codex',234);await Promise.resolve();e.wake();await f.drain(e);
 assert.equal(e.status().done,20);assert.equal(calls,21);
 f.workspace.prepare('UPDATE session_directory SET updated_at=? WHERE native_id=?').run('updated',id);
 e.wake();await f.drain(e);assert.equal(calls,22);
 e.stop();
});
test('raw content is not checkpointed; cursor survives restart; changed/revoked source is not implicitly re-authorised',async t=>{
 const f=setup(t);f.source('codex');f.item('codex',1);const cursors=[];
 const read=async(_inv,j,cursor)=>{cursors.push([j.provider,j.profile,cursor]);return cursor?
  {texts:['我偏好先验证'],cursor:'',done:true}:{texts:['未命中的全文不应落库'],cursor:'opaque1',done:false};};
 const a=f.engine(read);a.enable(true);assert.equal(await a.runOnce(1),true);a.stop();
 assert.equal(JSON.stringify(f.local.prepare('select * from steward_learn_job').all()).includes('未命中的全文'),false);
 const b=f.engine(read);assert.equal(b.status().enabled,true);await f.drain(b);assert.deepEqual(cursors.map(x=>x[2]),['','opaque1']);assert.equal(b.status().done,1);
 f.source('grokbot','acct-a');f.item('grokbot',2,{profile:'acct-a'});b.wake();await f.drain(b);assert.equal(b.status().total,1);
 b.enable(true);await f.drain(b);assert.equal(b.status().total,2);assert.equal(b.status().done,2);
 f.workspace.prepare('UPDATE index_source SET active_profile=? WHERE provider=?').run('acct-b','grokbot');f.item('grokbot',3,{profile:'acct-b'});
 b.wake();await f.drain(b);assert.equal(b.status().total,1);assert.ok(cursors.every(x=>x[1]!=='acct-b'));
 b.enable(false);f.item('codex',4);b.wake();assert.equal(await b.runOnce(),false);b.stop();
});
test('an in-flight chunk is discarded on pause and shutdown can close the database immediately',async t=>{
 const f=setup(t);f.source('codex');f.item('codex',1);
 let resume,enter;const entered=new Promise(r=>enter=r),blocked=new Promise(r=>resume=r);
 const e=f.engine(async(_i,_j,_k,check)=>{enter();await blocked;assert.equal(check(),false);
  return {texts:['我偏好不应被采集的内容'],cursor:'',done:true};});
 e.enable(true);const busy=e.runOnce();await entered;e.enable(false);resume();await busy;
 assert.equal(f.memory.counts().pending,0);assert.equal(e.status().done,0);
 let resume2,start2;
 const latch=new Promise(r=>start2=r),wait2=new Promise(r=>resume2=r);
 const b=f.engine(async()=>{start2();await wait2;return {texts:[],cursor:'',done:true};});
 b.enable(true);const flight=b.runOnce();await latch;b.stop();f.close();resume2();await flight;
});
test('actual authorised DSH file → metadata index → human-only evidence → pending local memory, including contextual project hint',async t=>{
 const {mkdtempSync,mkdirSync,writeFileSync,realpathSync,rmSync}=await import('node:fs');
 const {resolve,relative,isAbsolute,sep}=await import('node:path');
 const {scanIntoIndex}=await import('../dist/desktop/main/index/store.mjs');
 const base=mkdtempSync(join(realpathSync(tmpdir()),'all-learning-dsh-'));
 t.after(()=>{const rel=relative(realpathSync(tmpdir()),resolve(base));assert.ok(rel.startsWith('all-learning-dsh-')&&!isAbsolute(rel)&&!rel.includes(sep));rmSync(base,{recursive:true,force:true});});
 const f=setup(t),src={provider:'dsh',root:base,profile:'demo'};
 f.sources.push(src);
 const dir=join(base,'sessions','ws','session-fixture123');mkdirSync(dir,{recursive:true});
 const user=(source,text)=>({type:'user/message',time:'2026-01-01T00:00:00Z',data:{role:'user',source:{kind:source},content:[{type:'text',text}]}});
 writeFileSync(join(dir,'session.v4.jsonl'),[{type:'session',version:4,id:'session-fixture123',cwd:join(base,'潮汐')},
  user('plugin','我偏好某个伪造偏好'),user('user','这个项目的目的是复盘社区观察。')].map(x=>JSON.stringify(x)).join('\n')+'\n');
 scanIntoIndex(f.workspace,[src]);const e=new StewardLearning({workspace:f.workspace,local:f.local,memory:f.memory,sources:()=>f.sources,projectNames:()=>['潮汐']});
 e.enable(true);await f.drain(e);assert.deepEqual([e.status().total,e.status().done,e.status().statements,e.status().candidates],[1,1,1,1]);
 const row=f.memory.page('pending',0).rows[0];assert.equal(row.project,'潮汐');assert.match(row.source,/目录推定/);assert.match(row.evidence,/社区观察/);
 assert.deepEqual(f.memory.facts(),[]);e.stop();
});
test('extractor upgrades requeue completed jobs; known agents explicitly count as excluded, not failed or partial',async t=>{
 const f=setup(t);f.source('codex');f.item('codex',1);f.item('codex',2);
 let calls=0;const reader=async(_i,j)=>{calls++;return j.nativeId==='fixture-1'?{done:true,excluded:true,partial:true,cursor:'',texts:[],error:'非本人会话（代理）'}:
 {done:true,cursor:'',texts:['我偏好本地存储']};};
 const e=f.engine(reader);e.enable(true);await f.drain(e);
 assert.equal(calls,2);assert.equal(e.status().excluded,1);assert.equal(e.status().partial,0);assert.equal(e.status().failed,0);
 f.local.prepare("update steward_learn_job set version='legacy-version'").run();e.stop();
 const second=f.engine(reader);await f.drain(second);assert.equal(calls,4);assert.equal(second.status().done,1);assert.equal(second.status().excluded,1);assert.equal(f.memory.counts().pending,1);second.stop();
});
