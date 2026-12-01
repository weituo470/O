import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';
import { FlowStore } from '../dist/desktop/main/items/flow.mjs';
import { ItemStore } from '../dist/desktop/main/items/store.mjs';
import { ReviewStore } from '../dist/desktop/main/items/review.mjs';

// Synthetic SQL metadata only. No scanner, no process spawn, no real configuration.
const config = ['codex','dsh','grokbot'].map(provider => ({provider,profile:'synthetic',root:'C:\\demo-roots\\'+provider}));
const native = i => '11111111-2222-4333-8444-'+String(i).padStart(12,'0');
function fixture() {
  const db = openWorkspace(':memory:');
  for (const s of config) db.prepare('INSERT INTO index_source VALUES (?,?,?,?,?,?,?,?,1)')
    .run(s.provider,s.profile,s.profile,'ready',s.provider==='grokbot'?'desktop-cache-only':'local-log-files',91,'{}','[]');
  const allow = {sources:config};
  const flow = new FlowStore(db,()=>allow.sources);
  const items = new ItemStore(db), reviews = new ReviewStore(db);
  function session(i,provider,title,cwd=null,updatedAt='2026-01-01',profile='synthetic') {
    const nativeId = native(i);
    db.prepare(`INSERT INTO session_directory(origin,profile,native_id,configured_profile,title,cwd,updated_at,
      visibility,resume_kind,last_seen) VALUES (?,?,?,'synthetic',?,?,?,?,?,91)`)
      .run(provider,profile,nativeId,title,cwd,updatedAt,provider==='grokbot'?'local-visible':'local-log',
        provider==='codex'?'codex-thread':'reference-only');
    return {provider,profile,nativeId};
  }
  const item = (name,tracks) => items.execute({op:'create',fields:{name,tracks,intent:'明确动机',progress:'已确认，非推断'}})[0].id;
  return {db,allow,flow,items,reviews,session,item};
}
function flat(snapshot) {
  return snapshot.lanes.flatMap(l=>l.projects.flatMap(p=>p.sessions.map(s=>({lane:l.id,p,s}))));
}
function lookup(rows,r) {
  return rows.find(x=>x.s.nativeId===r.nativeId && x.s.profile===r.profile && x.s.provider===r.provider);
}

test('automatic flow works without items or bindings: folder grouping, normalized paths, explicit semantics and uncertainty', () => {
  const {db,session,flow} = fixture();
  try {
    const a = session(1,'codex','开发登录接口','C:\\Factory\\Lab A');
    const b = session(1,'dsh','继续','c:/factory/Lab A/');
    const c = session(2,'codex','复盘我的决策方法','C:\\Users\\Demo');
    const d = session(3,'grokbot','虹桥黑客松报名');
    const e = session(4,'grokbot','随手记一件事','C:\\Users\\Demo\\Documents');
    const f = session(5,'codex','software 目录下无证据','C:\\Archive\\Small Tool');
    const g = session(6,'dsh','...', 'C:\\Archive\\Small Tool');
    const h = session(7,'dsh','虹桥黑客松报名和自我反思');
    const s = flow.snapshot(), rows = flat(s);
    assert.deepEqual(s.lanes.map(l=>l.id),['life','software','metacognition','unassigned']);
    assert.equal(rows.length,8);
    assert.equal(new Set(rows.map(x=>x.s.id)).size,8);
    assert.equal(lookup(rows,a).p.id,lookup(rows,b).p.id);
    assert.equal(lookup(rows,a).p.name,'Lab A');
    assert.equal(lookup(rows,b).lane,'software');
    assert.equal(lookup(rows,b).s.reason,'cwd');
    assert.equal(lookup(rows,c).lane,'metacognition');
    assert.equal(lookup(rows,d).lane,'life');
    assert.equal(lookup(rows,e).lane,'unassigned');
    assert.equal(lookup(rows,f).p.id,lookup(rows,g).p.id);
    assert.equal(lookup(rows,g).lane,'unassigned');
    assert.equal(lookup(rows,h).s.reason,'semantic');
    assert.deepEqual(lookup(rows,h).s.tracks,['life','metacognition']);
    assert.deepEqual(lookup(rows,e).s.tracks,[]);
    assert.ok(rows.every(x=>!x.p.takeover));
    assert.deepEqual(flow.snapshot(),s,'idempotent read');
  } finally {db.close();}
});

test('items supply explicit project and takeover; same folder/name inference is conservative on conflict', () => {
  const {db,session,flow,items,item} = fixture();
  try {
    const project = item('North Star',['software','life']);
    const a=session(1,'codex','主会话','C:\\Demo\\north'), b=session(2,'dsh','接着继续','C:\\Demo\\north');
    const c=session(3,'grokbot','North Star 早期方案',null,'2030-01-01'), d=session(4,'grokbot','installingnorth starry');
    items.execute({op:'bind',id:project,session:a}); items.execute({op:'takeover',id:project,session:a});
    let rows=flat(flow.snapshot());
    assert.equal(lookup(rows,b).p.itemId,project);
    assert.deepEqual(new Set(lookup(rows,b).s.tracks),new Set(['software','life']));
    assert.equal(lookup(rows,b).s.reason,'cwd');
    assert.equal(lookup(rows,c).s.reason,'name');
    assert.equal(lookup(rows,d).lane,'unassigned');
    assert.deepEqual(lookup(rows,c).p.takeover,a,'recent activity does not take over');
    const other = item('Second Task',['life']);
    items.execute({op:'bind',id:other,session:b});
    const ambig=session(5,'dsh','继续','C:\\Demo\\north');
    rows=flat(flow.snapshot());
    assert.equal(lookup(rows,ambig).s.reason,'conflict');
    assert.equal(lookup(rows,ambig).lane,'unassigned');
    assert.deepEqual(lookup(rows,ambig).s.tracks,[]);
    assert.equal(lookup(rows,b).lane,'life','explicit single binding wins over conflicting workspace hints');
    item('North Star',['life']);
    assert.equal(lookup(flat(flow.snapshot()),c).s.reason,'conflict','same project title is not identity');
    assert.equal(rows.length,new Set(rows.map(x=>x.s.id)).size);
  } finally {db.close();}
});

test('without curated items, an exact distinctive workspace label in another tool links project, not unrelated or ambiguous sessions', () => {
  const {db,session,flow}=fixture();
  try {
    const p=session(1,'codex','潮汐笔记：开发离线编辑器','C:\\Demo\\Projects\\潮汐笔记');
    const h=session(2,'grokbot','给潮汐笔记做一轮梳理');
    const other=session(3,'dsh','搭建交互原型','C:\\Demo\\Projects\\微光日历');
    const both=session(4,'grokbot','对照潮汐笔记、微光日历');
    const loose=session(5,'grokbot','其他闲聊'), another=session(6,'grokbot',null);
    const rows=flat(flow.snapshot());
    assert.equal(lookup(rows,h).p.id,lookup(rows,p).p.id);
    assert.equal(lookup(rows,h).lane,'software');
    assert.equal(lookup(rows,h).s.reason,'name');
    assert.equal(lookup(rows,other).lane,'software');
    assert.equal(lookup(rows,both).s.reason,'conflict');
    assert.equal(lookup(rows,both).lane,'unassigned');
    assert.notEqual(lookup(rows,loose).p.id,lookup(rows,another).p.id);
    assert.equal(lookup(rows,loose).p.name,'其他闲聊');
    session(7,'codex','调试桌面客户端','D:\\Demo\\Other\\潮汐笔记');
    const again=flat(flow.snapshot());
    assert.equal(lookup(again,h).s.reason,'conflict');
    assert.equal(lookup(again,h).lane,'unassigned');
    assert.equal(lookup(again,p).s.id,lookup(rows,p).s.id);
    assert.equal(lookup(again,p).p.id,lookup(rows,p).p.id);
  } finally {db.close();}
});

test('distinct same-named folders cannot converge on an unbound namesake item; explicit bindings still win', () => {
  const {db,session,items,item,flow}=fixture();
  try {
    const target=item('潮汐工坊',['software']);
    const left='C:/North/潮汐工坊',right='D:/South/潮汐工坊';
    const a=session(30,'codex','开发登录接口',left);
    assert.equal(lookup(flat(flow.snapshot()),a).p.itemId,target,'unique basename still helps identify an item');
    const b=session(31,'dsh','潮汐工坊：线下活动',right);
    const peer=session(32,'grokbot','准备线下活动',left);
    const snapshot=()=>flat(flow.snapshot());
    let rows=snapshot();
    const leftId=lookup(rows,a).p.canonicalId,rightId=lookup(rows,b).p.canonicalId;
    assert.match(leftId,/^workspace:/);assert.match(rightId,/^workspace:/);
    assert.notEqual(leftId,rightId,'two observed absolute paths, even when one title repeats the basename');
    assert.equal(lookup(rows,peer).p.canonicalId,leftId);
    items.execute({op:'bind',id:target,session:a});
    rows=snapshot();
    assert.equal(lookup(rows,a).s.reason,'bound');
    assert.equal(lookup(rows,a).p.canonicalId,'item:'+target);
    assert.equal(lookup(rows,peer).p.itemId,target,'the binding can corroborate its own exact directory');
    assert.equal(lookup(rows,b).p.canonicalId,rightId,'the binding must not leak across same-named paths');
  } finally {db.close();}
});

test('thousands of synthetic observations and project labels do not require an all-pairs title scan; read errors roll back', (t) => {
  const {session,db,flow}=fixture();
  try {
    db.exec('BEGIN');
    for(let i=0;i<1000;i++) {
      const project='样本'+i+'号';
      session(i,'codex','开发登录接口','C:\\Dev\\'+project);
      session(i,'grokbot',project+'：需求记录');
      session(i,'dsh',project+'：技术验证');
    }
    db.exec('COMMIT');
    const start=performance.now(), snap=flow.snapshot(), elapsed=performance.now()-start;
    const software=snap.lanes.find(l=>l.id==='software');
    assert.equal(software.projects.length,1000);
    assert.ok(software.projects.every(p=>p.sessions.length===3));
    t.diagnostic('3000 sessions / 1000 projects: '+Math.round(elapsed)+' ms (synthetic, in-memory)');
    db.exec('ALTER TABLE work_item RENAME TO hidden_test_table');
    assert.throws(()=>flow.snapshot(),/no such table/);
    db.exec('BEGIN; ROLLBACK;');
  } finally {db.close();}
});

test('explicit corrections are scoped to a session, reversible, retained across store construction and cascade on approved forgetting', () => {
  const {db,session,flow,reviews} = fixture();
  try {
    const r=session(1,'dsh','复盘我的决策方法');
    const orig=lookup(flat(flow.snapshot()),r);
    let moved=lookup(flat(flow.setTrack(r,'life')),r);
    assert.equal(moved.lane,'life'); assert.equal(moved.s.reason,'manual'); assert.equal(moved.s.id,orig.s.id);
    assert.equal(lookup(flat(new FlowStore(db,()=>config).snapshot()),r).s.corrected,true);
    moved=lookup(flat(flow.setTrack(r,'unassigned')),r); assert.equal(moved.lane,'unassigned');
    assert.equal(lookup(flat(flow.setTrack(r,null)),r).lane,'metacognition');
    flow.setTrack(r,['life','software']);
    const [review]=reviews.execute({op:'propose',session:r});
    reviews.execute({op:'approve',id:review.id,kind:review.kind,version:review.version});
    assert.equal(db.prepare('SELECT COUNT(*) n FROM flow_track_override').get().n,0);
    assert.equal(flat(flow.snapshot()).length,0);
    assert.equal(flow.location(r),null);
    assert.throws(()=>flow.setTrack(r,'life'),/no longer visible/);
  } finally {db.close();}
});

test('river memberships: one identity, per-session evidence, multi-line correction and stable project grouping', () => {
  const {db,session,flow}=fixture();
  try{
    const folder='C:/Synthetic/Glass House',a=session(61,'codex','开发登录接口',folder),
      b=session(62,'dsh','参加虹桥黑客松',folder),c=session(63,'dsh','继续',folder),
      d=session(64,'grokbot','参加虹桥黑客松：开发登录接口与自我反思',folder);
    const rows=flat(flow.snapshot());
    assert.deepEqual(lookup(rows,a).s.tracks,['software']);
    assert.deepEqual(lookup(rows,b).s.tracks,['life']);
    assert.deepEqual(lookup(rows,c).s.tracks,[],'inconclusive sibling evidence must not become a multi-line session');
    assert.equal(lookup(rows,c).s.reason,'conflict');
    assert.deepEqual(lookup(rows,d).s.tracks,['life','software','metacognition']);
    assert.equal(new Set(rows.map(r=>r.s.id)).size,4);
    assert.equal(new Set(rows.map(r=>r.p.canonicalId)).size,1);
    const changed=lookup(flat(flow.setTrack(a,['metacognition','life'])),a);
    assert.equal(changed.lane,'metacognition');assert.deepEqual(changed.s.tracks,['metacognition','life']);
    assert.equal(changed.p.canonicalId,lookup(rows,b).p.canonicalId);
    assert.equal(changed.s.id,lookup(rows,a).s.id);assert.equal(changed.s.reason,'manual');
    const reread=lookup(flat(new FlowStore(db,()=>config).snapshot()),a);
    assert.deepEqual(changed.s,reread.s);
    for(const bad of [['life','life'],['life','unassigned'],['other'],{},new Array(1),[null]]){
      assert.throws(()=>flow.setTrack(a,bad),/Invalid flow track/);
    }
    assert.deepEqual(lookup(flat(flow.snapshot()),a).s,changed.s);
    assert.deepEqual(lookup(flat(flow.setTrack(a,[])),a).s.tracks,[]);
    assert.equal(lookup(flat(flow.snapshot()),a).s.corrected,true);
    assert.deepEqual(lookup(flat(flow.setTrack(a,null)),a).s.tracks,['software']);
    assert.equal(lookup(flat(flow.snapshot()),a).s.corrected,false);
  }finally{db.close();}
});

test('only authorized, current, visible indexed sources can be listed or continued; fixture never executes', async () => {
  const {db,allow,session,flow} = fixture();
  try {
    const a=session(1,'codex','demo','C:\\Demo\\project-1');
    const b=session(2,'dsh','hidden'), c=session(3,'grokbot','another account',null,'2026','different-profile');
    const d=session(4,'codex','stale'), e=session(5,'grokbot','valid');
    db.prepare('UPDATE session_directory SET last_seen=5 WHERE native_id=?').run(d.nativeId);
    allow.sources=config.filter(s=>s.provider!=='dsh');
    const unavailable = {outcome:'unavailable',reason:'missing_source',fallback:null};
    const ports={discover(){throw Error('no discovery expected')},directoryExists(){throw Error('no path lookup expected')},
      openTerminal(){throw Error('no launch expected')},roots:{programFiles:'C:\\Program Files',windows:'C:\\Windows'}};
    assert.deepEqual(flat(flow.snapshot()).map(x=>x.s.title).sort(),['demo','valid']);
    for(const hidden of [b,c,d]) {
      assert.deepEqual(await flow.continueSession(hidden,'open',ports,false),unavailable);
      assert.throws(()=>flow.setTrack(hidden,'software'));
      assert.throws(()=>flow.setTrack(hidden,['software','life']));
    }
    assert.equal((await flow.continueSession(a,'open',ports,true)).reason,'preview_only');
    assert.equal((await flow.continueSession(e,'open',ports,false)).reason,'grok_reference');
    await assert.rejects(flow.continueSession({...a,nativeId:'../bypass'},'open',ports,true));
    db.prepare("UPDATE index_source SET enabled=0 WHERE provider='codex'").run();
    assert.deepEqual(await flow.continueSession(a,'copy',ports,false),unavailable);
    db.prepare("UPDATE index_source SET status='unavailable' WHERE provider='grokbot'").run();
    assert.equal(flow.location(e),null);
  } finally {db.close();}
});

test('continuing from a flow node requests only the exact original thread; revoke during discovery prevents launch', async () => {
  const {session,flow,allow,db} = fixture();
  try {
    const cwd = 'D:\\My workspace\\项目 A';
    const r = session(77,'codex','开发登录接口',cwd);
    const bins = {
      codex:'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe',
      terminal:'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.0.0.0_x64__8wekyb3d8bbwe\\wt.exe',
      powershell:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    };
    const calls = [];
    const ports = {
      roots:{programFiles:'C:\\Program Files',windows:'C:\\Windows'},
      directoryExists:() => true, discover:async()=>bins,
      openTerminal: async (...args) => {calls.push(args);return true;},
    };
    assert.equal((await flow.continueSession(r,'open',ports,false)).outcome,'requested');
    assert.deepEqual(calls[0][2],{executable:bins.codex,args:['resume',r.nativeId],cwd,
      codexHome:config[0].root,sourceProfile:r.profile});
    assert.equal((await flow.continueSession(r,'open',{...ports,discover:async()=>{
      allow.sources=[];return bins;
    }},false)).outcome,'unavailable');
    assert.equal(calls.length,1);
  } finally {db.close();}
});
