import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,relative} from 'node:path';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {FlowStore} from '../dist/desktop/main/items/flow.mjs';
import {ReviewStore} from '../dist/desktop/main/items/review.mjs';
import {ReturnSuggestionsStore} from '../dist/desktop/main/return-suggestions.mjs';
const day=86_400_000,zero=Date.parse('2026-11-27T17:31:00+08:00'),refKey=r=>[r.provider,r.profile,r.nativeId].join('/');
const cfg=['codex','dsh','claude'].map(provider=>({provider,profile:'synthetic',root:'C:\\Demo\\'+provider}));
function fixture(t,path=':memory:'){
  const db=openWorkspace(path); t.after(()=>{if(db.isOpen)db.close();});
  for(const c of cfg)db.prepare('INSERT OR IGNORE INTO index_source VALUES(?,?,?,?,?,?,?,?,1)').run(c.provider,c.profile,c.profile,'ready','local-log-files',4,'{}','[]');
  const allow={list:cfg},clock={value:zero},flow=new FlowStore(db,()=>allow.list);
  const rec=new ReturnSuggestionsStore(db,flow,()=>clock.value);
  const insert=db.prepare('INSERT INTO session_directory(origin,profile,native_id,configured_profile,title,cwd,updated_at,visibility,resume_kind,last_seen) VALUES(?,?,?,?,?,?,?,?,?,4)');
  function put(id,title,age=1,cwd=null,provider='codex'){
    const nativeId='00000000-0011-4222-8333-'+String(id).padStart(12,'0'),r={provider,profile:'synthetic',nativeId};
    insert.run(r.provider,r.profile,r.nativeId,'synthetic',title,cwd,typeof age==='number'?new Date(clock.value-age*day).toISOString():age,'local-log',provider==='codex'?'codex-thread':'reference-only');
    return r;
  }
  function item(id,name,pinned=false,closed=false){
    db.prepare('INSERT INTO work_item(id,name,search_name,intent,confirmed_progress,updated_at,at_hand,closed) VALUES(?,?,?,?,?,1,?,?)').run(id,name,name,'','',+pinned,+closed);
  }
  function bind(id,r,take=false){const a=[id,r.provider,r.profile,r.nativeId];db.prepare('INSERT INTO work_item_session VALUES(?,?,?,?)').run(...a);if(take)db.prepare('INSERT INTO work_item_takeover VALUES (?,?,?,?)').run(...a);}
  function list(limit){return rec.execute(limit===undefined?{op:'list'}:{op:'set-limit',limit}).suggestions;}
  return {db,allow,clock,flow,rec,put,item,bind,list};
}

test('default count 3; local numeric preference persists across database reopen and invalid input neither resets nor expands it',t=>{
  const base=resolve(tmpdir()),dir=mkdtempSync(join(base,'all-returns-'));assert.match(relative(base,dir),/^all-returns-[A-Za-z0-9]+$/u);
  const path=join(dir,'test.sqlite');let f=fixture(t,path);
  try{
    assert.deepEqual(f.rec.execute({op:'list'}),{limit:3,suggestions:[]});
    for(let i=0;i<11;i++)f.put(i,'题目 '+i,i/10);
    assert.equal(f.list().length,3);assert.equal(f.list(10).length,10);assert.equal(f.list(1).length,1);
    for(const limit of [0,11,-1,1.5,Infinity,NaN,true,'4',null])assert.throws(()=>f.rec.execute({op:'set-limit',limit}));
    assert.throws(()=>f.rec.execute({op:'list',title:'not accepted'}));assert.equal(f.list().length,1);
    f.db.close();f=fixture(t,path);assert.equal(f.rec.execute({op:'list'}).limit,1);assert.equal(f.list().length,1);
  }finally{if(f.db.isOpen)f.db.close();rmSync(dir,{recursive:true,force:true});}
});

test('real binds/pins/takeovers and deliberate return, not merely similar workspace titles, provide independent reasons and recency is diverse',t=>{
  const f=fixture(t),project='C:\\Demo\\NorthLab',fresh=f.put(10,'风向更新',0,'C:\\Demo\\Wind'),
    pinned=f.put(11,'主机调试',4,project),neighbor=f.put(12,'惯性算法',1,project),link=f.put(13,'航次 B',3,null,'dsh'),
    handoff=f.put(14,'航次 C',4),sameID=f.put(14,'另一工具的独立会话',1,null,'dsh'),chosen=f.put(15,'偏航复验',40);
  f.item('north','NorthLab',true);f.item('old','航线');f.item('focus','探针');
  f.bind('north',pinned);f.bind('old',link);f.bind('focus',handoff,true);
  f.rec.recordContinued(chosen);
  const rows=f.list(10),of=r=>rows.find(c=>refKey(c.session)===refKey(r));
  assert.equal(of(pinned).signal,'pinned');assert.equal(of(pinned).projectName,'NorthLab');assert.equal(of(neighbor).signal,'recent');
  assert.equal(of(link).signal,'linked');assert.equal(of(handoff).signal,'takeover');assert.equal(of(chosen).signal,'opened');
  assert.equal(of(sameID).signal,'recent');assert.equal(of(fresh).signal,'recent');assert.equal(of(fresh).projectName,'Wind');
  assert.deepEqual(rows.slice(0,3).map(c=>c.signal),['pinned','takeover','opened']);assert.equal(new Set(rows.map(c=>refKey(c.session))).size,rows.length);
  assert.deepEqual(f.list(10),rows);
  const stored=JSON.stringify(f.db.prepare("SELECT value FROM workspace_meta WHERE key LIKE 'return-suggestions:%'").all());
  assert.ok(!stored.includes(chosen.nativeId)&&!stored.includes('偏航复验')&&!stored.includes('synthetic')&&!stored.includes('NorthLab'));
  f.clock.value+=31*day;assert.ok(!f.list().some(c=>refKey(c.session)===refKey(chosen)),'past choices expire');
});

test('closed, archived, stale, unauthorized, account-switched and forgotten sessions cannot be suggested even when chosen or pinned',t=>{
  const f=fixture(t),closed=f.put(1,'已关闭工作'),arch=f.put(2,'归档工作'),stale=f.put(3,'过时的索引'),gone=f.put(4,'待遗忘'),
    dsh=f.put(5,'后来撤掉的来源',2,null,'dsh'),account=f.put(6,'将切换账号',1,null,'claude');
  for(const r of [closed,arch,stale,gone,dsh,account])f.rec.recordContinued(r);
  f.item('end','已关闭项目',true,true);f.bind('end',closed,true);
  f.db.prepare('UPDATE session_directory SET archived=1 WHERE native_id=?').run(arch.nativeId);
  f.db.prepare('UPDATE session_directory SET last_seen=0 WHERE native_id=?').run(stale.nativeId);
  f.db.prepare("UPDATE index_source SET active_profile='different' WHERE provider='claude'").run();
  f.allow.list=cfg.filter(c=>c.provider!=='dsh');
  const seenBefore=f.db.prepare("SELECT value FROM workspace_meta WHERE key='return-suggestions:choices'").get().value;
  f.rec.recordContinued(dsh);assert.equal(f.db.prepare("SELECT value FROM workspace_meta WHERE key='return-suggestions:choices'").get().value,seenBefore);
  const review=new ReviewStore(f.db),receipt=review.execute({op:'propose',session:gone})[0];
  review.execute({op:'approve',kind:'session',id:receipt.id,version:receipt.version});f.rec.forget(gone);
  assert.equal(JSON.parse(f.db.prepare("SELECT value FROM workspace_meta WHERE key='return-suggestions:choices'").get().value).length,5);
  assert.deepEqual(f.list(),[]);
  assert.doesNotThrow(()=>f.rec.forget({provider:'codex',profile:'synthetic',nativeId:'not/a/supported/id'}));
  f.put(4,'人为模拟恢复了旧索引行');assert.deepEqual(f.list(),[],'tombstone wins even over dangling catalog rows');
});

test('do not pad with placeholders, future, unseen or old activity; re-open signals and compressed DSH locator remain honest',t=>{
  const f=fixture(t);for(const [n,title,date] of [[1,null,0],[2,'未命名会话',0],[3,'New Chat',0],[4,'未来消息',-1],[5,'旧事',51],[6,'失去日期','abc'],[7,'未知时间',null]])f.put(n,title,date);
  const known=f.put(8,'可定位的压缩日志',10,null,'dsh');
  f.db.prepare('UPDATE session_directory SET compressed=1 WHERE native_id=?').run(known.nativeId);
  assert.deepEqual(f.list(10).map(x=>[x.session.nativeId,x.signal,x.session.compressed]),[[known.nativeId,'recent',true]]);
  f.item('p','标星项目',true);const invalidDate=f.put(9,'固定事项',-2);f.bind('p',invalidDate);
  assert.equal(f.list()[0].signal,'pinned');assert.equal(f.list()[0].session.updatedAt,null);
});

test('only trusted fixture mode uses the example clock; preview interactions do not train a workspace',t=>{
 const f=fixture(t);const sample=f.put(211,'示例项目步骤',300);
 assert.equal(f.list().length,0);
 const demo=new ReturnSuggestionsStore(f.db,f.flow,()=>zero,true);demo.recordContinued(sample);
 const state=demo.execute({op:'list'});assert.equal(state.suggestions[0].signal,'recent');assert.match(state.suggestions[0].reason,/^示例/);
 assert.equal(f.db.prepare("SELECT value FROM workspace_meta WHERE key='return-suggestions:choices'").get(),undefined);
});
test('3000 projected metadata rows: diverse projects, all identities unique; query count is bounded independently of rows',t=>{
 const f=fixture(t); f.db.exec('BEGIN');
 for(let i=0;i<3000;i++)f.put(i,'工作条目 '+i,(i%500)/200,'C:\\Demo\\Project-'+(i%26));
 f.db.exec('COMMIT');
 // Include a real recency fingerprint so the timing measures the busiest path.
 f.rec.recordContinued({provider:'codex',profile:'synthetic',nativeId:'00000000-0011-4222-8333-000000000001'});
 let prepares=0;const orig=f.db.prepare.bind(f.db);f.db.prepare=(sql)=>{prepares++;return orig(sql);};
 const start=performance.now(),rows=f.list(10),ms=performance.now()-start;delete f.db.prepare;
 assert.equal(rows.length,10);assert.equal(new Set(rows.map(r=>r.projectName)).size,10);assert.ok(prepares<=25,`unexpected per-row queries: ${prepares}`);
 assert.ok(ms<3500,`unexpected >3.5s for 3000 indexed rows: ${ms}`); t.diagnostic(`3,000 synthetic indexed sessions: ${prepares} prepared statements, ${ms.toFixed(1)} ms including complete authorized Flow snapshot.`);
});
