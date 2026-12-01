import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';
import { sessionFingerprinter } from '../dist/desktop/main/items/tombstones.mjs';
import { WorkspaceTimeline } from '../dist/desktop/main/project-timeline-workspace.mjs';
import { ProjectTimeline } from '../dist/desktop/main/project-timeline.mjs';
const p='item:fixture',id='fixture';
const sources=['codex','dsh'].map(provider=>({provider,profile:'fixture',root:'C:/fixture/'+provider}));
function seed(db){
  db.prepare("INSERT INTO work_item(id,name,search_name,intent,confirmed_progress,updated_at) VALUES(?,'Fixture','Fixture','','旧进展',1)").run(id);
  for(const s of sources){
    db.prepare('INSERT INTO index_source VALUES(?,?,?,?,?,?,?,?,1)').run(s.provider,s.profile,s.profile,'ready','local-log',42,'{}','[]');
    db.prepare('INSERT INTO session_directory(origin,profile,native_id,configured_profile,title,visibility,last_seen) VALUES(?,?,?,?,?,?,42)')
      .run(s.provider,s.profile,s.provider+'-chat',s.profile,s.provider+' conversation','local-log');
    db.prepare('INSERT INTO work_item_session VALUES(?,?,?,?)').run(id,s.provider,s.profile,s.provider+'-chat');
  }
  db.prepare('INSERT INTO work_item_takeover VALUES(?,?,?,?)').run(id,'codex','fixture','codex-chat');
}
function setup(db,store,sourcesNow=()=>sources){
  const workspace=new WorkspaceTimeline(db,sourcesNow),ledger=new ProjectTimeline(store,e=>workspace.visible(e));
  const snapshot=()=>{workspace.sync(id,p,ledger);return ledger.view(p);};
  return {workspace,ledger,snapshot};
}
function fixture(t){
  const db=openWorkspace(':memory:'),mem=new DatabaseSync(':memory:');t.after(()=>{db.close();mem.close();});
  seed(db);return {db,mem,...setup(db,mem)};
}

test('bootstrap records observation time, not generic item timestamp or a made-up historical handoff',t=>{
  const {db,workspace,ledger,snapshot}=fixture(t),v=snapshot();
  assert.match(v.owner.value,/Codex/);assert.match(v.owner.evidence.quote,/首次观察.*不是交接发生时间/);
  assert.equal(v.progress.value,'旧进展');assert.ok(v.progress.effectiveAt>1);assert.equal(v.previousOwners.length,0);
  assert.equal(workspace.visible(v.owner.evidence),true);assert.deepEqual(ledger.evidence(v.owner.id),v.owner.evidence);
  db.exec("UPDATE work_item SET updated_at=99,blocker='updated' WHERE id='fixture'; UPDATE work_item_takeover SET origin=origin;");
  assert.equal(snapshot().owner.id,v.owner.id);assert.equal(db.prepare('SELECT count(*) AS n FROM timeline_workspace_event').get().n,2);
});
test('origin action uses the journaled exact session and revalidates revocation on click',t=>{
  const {db,workspace,snapshot}=fixture(t),v=snapshot();
  const r=workspace.refFor(v.owner.evidence);
  assert.deepEqual(r,{provider:'codex',profile:'fixture',nativeId:'codex-chat'});assert.equal(workspace.refFor(v.progress.evidence),null);
  db.prepare('INSERT INTO forgotten_session VALUES(?)').run(sessionFingerprinter(db)(r.provider,r.profile,r.nativeId));
  assert.equal(workspace.refFor(v.owner.evidence),null);
});

test('same-millisecond edits are ordered by authoritative event ordinal, no phantom handoff or stale value after a clear',t=>{
  const {db,snapshot}=fixture(t);
  db.exec("UPDATE work_item_takeover SET origin='dsh',native_id='dsh-chat'; UPDATE work_item SET confirmed_progress='完成联测';");
  const stamp=Date.now()-1;db.prepare('UPDATE timeline_workspace_event SET stamp=?').run(stamp); // fixture a real possible clock tie
  const v=snapshot();assert.match(v.owner.value,/DSH/);assert.match(v.previousOwners[0].value,/Codex/);
  assert.equal(v.progress.value,'完成联测');assert.equal(v.conflicts.length,0);
  db.exec("DELETE FROM work_item_takeover; UPDATE work_item SET confirmed_progress='';");
  db.prepare('UPDATE timeline_workspace_event SET stamp=? WHERE id>4').run(stamp);
  const cleared=snapshot();assert.equal(cleared.owner,null);assert.equal(cleared.progress,null);
  assert.ok(cleared.previousOwners.some(x=>x.value.includes('DSH')));
  db.prepare('INSERT INTO work_item_takeover VALUES(?,?,?,?)').run(id,'codex','fixture','codex-chat');
  db.prepare('UPDATE timeline_workspace_event SET stamp=? WHERE id>6').run(stamp);
  assert.match(snapshot().owner.value,/Codex/);
});

test('ordinary workspace transactions roll back the observer with them; removing an item cascades and revokes workspace citations',t=>{
  const {db,ledger,snapshot}=fixture(t),base=snapshot();
  db.exec("BEGIN; UPDATE work_item SET confirmed_progress='不应提交'; DELETE FROM work_item_takeover; ROLLBACK;");
  assert.equal(snapshot().progress.value,'旧进展');assert.equal(snapshot().owner.id,base.owner.id);
  db.exec("DELETE FROM work_item WHERE id='fixture'");assert.equal(snapshot().owner,null);
  assert.equal(ledger.evidence(base.progress.id),null);assert.equal(ledger.evidence(base.owner.id),null);
});

test('a disconnected, stale, forgotten, unbound or wrong-generation account cannot leak its current or historic ownership claim',t=>{
  const db=openWorkspace(':memory:'),mem=new DatabaseSync(':memory:');t.after(()=>{db.close();mem.close();});seed(db);
  const root=sources[0].root;
  db.prepare('INSERT INTO approved_source(provider,root_key,root,profile,enabled) VALUES(?,?,?,?,1)')
    .run('codex',root.toLowerCase(),root,'fixture');
  let granted=[...sources];const {snapshot,ledger}=setup(db,mem,()=>granted);const original=snapshot().owner;
  granted=[{...sources[0],root:'C:/another-account'},sources[1]];assert.equal(ledger.evidence(original.id),null);granted=[...sources];
  granted=granted.filter(s=>s.provider!=='codex');assert.equal(snapshot().owner,null);assert.equal(ledger.evidence(original.id),null);granted=[...sources];
  for(const [change,restore] of [
    ["UPDATE index_source SET active_profile='wrong'","UPDATE index_source SET active_profile='fixture'"],
    ["UPDATE index_source SET enabled=0","UPDATE index_source SET enabled=1"],
    ["UPDATE index_source SET status='unavailable'","UPDATE index_source SET status='ready'"],
    ["UPDATE session_directory SET archived=1","UPDATE session_directory SET archived=0"],
    ["UPDATE session_directory SET last_seen=1","UPDATE session_directory SET last_seen=42"]
  ]){db.exec(change);assert.equal(ledger.evidence(original.id),null);db.exec(restore);assert.ok(ledger.evidence(original.id));}
  const fp=sessionFingerprinter(db)('codex','fixture','codex-chat');db.prepare('INSERT INTO forgotten_session VALUES(?)').run(fp);
  assert.equal(ledger.evidence(original.id),null);db.exec('DELETE FROM forgotten_session');
  db.exec("INSERT INTO workspace_meta VALUES('source-consent-generation:v1:codex','new-grant')");
  assert.equal(snapshot().owner,null);assert.equal(ledger.evidence(original.id),null);
  // Newly switched ownership can itself be hidden before first sync. It must still close the preceding assignment.
  db.exec("UPDATE work_item_takeover SET origin='dsh',native_id='dsh-chat';");
  granted=granted.filter(s=>s.provider!=='dsh');assert.equal(snapshot().owner,null);
  granted=[...sources];const next=snapshot().owner;assert.match(next.value,/DSH/);
  db.exec("DELETE FROM work_item_session WHERE origin='dsh'");assert.equal(ledger.evidence(next.id),null);assert.equal(snapshot().owner,null);
});

test('disk reopen reuses the observed snapshot; rescans do not overwrite independent corrections',t=>{
  const dir=mkdtempSync(join(tmpdir(),'o-workspace-timeline-')),work=join(dir,'work.sqlite'),mem=join(dir,'memory.sqlite');
  let d=openWorkspace(work),m=new DatabaseSync(mem);t.after(()=>{if(d.isOpen)d.close();if(m.isOpen)m.close();rmSync(dir,{recursive:true,force:true});});
  seed(d);let f=setup(d,m);const c=f.snapshot().progress;
  const fix=f.ledger.review({id:c.id,action:'correct',value:'尚未完成验收'});d.close();m.close();d=openWorkspace(work);m=new DatabaseSync(mem);
  f=setup(d,m);assert.equal(f.snapshot().progress.id,fix);assert.equal(f.ledger.evidence(c.id),null);
  assert.equal(d.prepare('SELECT count(*) AS n FROM timeline_workspace_event').get().n,2);
  const different=openWorkspace(':memory:');try{seed(different);const w=new WorkspaceTimeline(different,()=>sources);assert.equal(w.visible(c.evidence),false);}
  finally{different.close();}
});
