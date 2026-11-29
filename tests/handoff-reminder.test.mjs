import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {HandoffReminder} from '../dist/desktop/main/handoff-reminder.mjs';
import {FlowStore} from '../dist/desktop/main/items/flow.mjs';
import {handoffBrief} from '../dist/desktop/main/steward-handoff.mjs';
import {sessionFingerprinter} from '../dist/desktop/main/items/tombstones.mjs';
function fixture(t,file=':memory:'){
  const db=openWorkspace(file);t.after(()=>{if(db.isOpen)db.close();});
  const sources=[{provider:'codex',profile:'c',root:'C:/synthetic'}],now=1900000000000;
  const clock=day=>Date.parse('2026-11-'+day+'T10:00:00Z');
  db.exec("INSERT OR IGNORE INTO index_source VALUES('codex','c','c','ready','local-log',8,'{}','[]',1)");
  db.exec("INSERT OR IGNORE INTO work_item(id,name,search_name,intent,confirmed_progress,updated_at) VALUES('i','潮汐','潮汐','','',1)");
  for(const id of ['primary','secondary']){
    db.prepare("INSERT OR IGNORE INTO session_directory(origin,profile,native_id,configured_profile,updated_at,visibility,last_seen) VALUES('codex','c',?,'c',?,'local-log',8)").run(id,new Date(clock(20)).toISOString());
    db.prepare("INSERT OR IGNORE INTO work_item_session VALUES('i','codex','c',?)").run(id);
  }
  db.exec("INSERT OR IGNORE INTO work_item_takeover VALUES('i','codex','c','primary')");
  const reminder=new HandoffReminder(db,()=>sources,()=>now),flow=new FlowStore(db,()=>sources);
  const read=()=>reminder.seen(handoffBrief(db,flow,{},now).observedTakeovers??[]);
  const stamp=(day,id='primary')=>db.prepare('UPDATE session_directory SET updated_at=? WHERE native_id=?').run(new Date(clock(day)).toISOString(),id);
  return {db,sources,reminder,read,stamp};
}
test('only a viewed, explicit handoff arms one passive update; acknowledge survives restart and does not regress',t=>{
  const dir=mkdtempSync(join(tmpdir(),'o-handoff-reminder-')),file=join(dir,'w.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const f=fixture(t,file);f.stamp(21);assert.equal(f.reminder.updated(),false);
  f.read();f.stamp(28,'secondary');assert.equal(f.reminder.updated(),false);
  f.stamp(19);f.read();f.stamp(21);assert.equal(f.reminder.updated(),false);
  f.stamp(23);assert.equal(f.reminder.updated(),true);
  f.read();assert.equal(f.reminder.updated(),false);f.db.close();
  const r=fixture(t,file);assert.equal(r.reminder.updated(),false);
  r.stamp(24);assert.equal(r.reminder.updated(),true);r.db.close();
});
for (const [caseName,sql] of [
  ['switch takeover and return',"UPDATE work_item_takeover SET native_id='secondary'; UPDATE work_item_takeover SET native_id='primary'"],
  ['delete and rebind',"DELETE FROM work_item_takeover; INSERT INTO work_item_takeover VALUES('i','codex','c','primary')"],
  ['revoke and reauthorize same account',"UPDATE index_source SET enabled=0; UPDATE index_source SET enabled=1"],
  ['account switch and return',"UPDATE index_source SET active_profile='else'; UPDATE index_source SET active_profile='c'"],
  ['closed and reopened',"UPDATE work_item SET closed=1; UPDATE work_item SET closed=0"],
  ['archived and restored',"UPDATE session_directory SET archived=1; UPDATE session_directory SET archived=0"],
  ['unavailable and restored',"UPDATE index_source SET status='unavailable'; UPDATE index_source SET status='ready'"],
])test('invalidates across '+caseName,t=>{
  const f=fixture(t);f.read();f.stamp(24);assert.equal(f.reminder.updated(),true);
  f.db.exec(sql);assert.equal(f.reminder.updated(),false);
});
test('local tombstones, stale snapshots, future activity and absent runtime grants fail closed',t=>{
  const f=fixture(t);f.read();f.stamp(26);const [grant]=f.sources.splice(0);
  assert.equal(f.reminder.updated(),false);f.sources.push(grant);
  f.db.exec('UPDATE session_directory SET last_seen=1');assert.equal(f.reminder.updated(),false);
  f.db.exec("UPDATE session_directory SET last_seen=8,updated_at='2099-01-01'");assert.equal(f.reminder.updated(),false);
  f.stamp(28);assert.equal(f.reminder.updated(),true);
  f.db.prepare('INSERT INTO forgotten_session VALUES(?)').run(sessionFingerprinter(f.db)('codex','c','primary'));
  assert.equal(f.reminder.updated(),false);
  assert.deepEqual(f.db.prepare('SELECT * FROM handoff_seen_v1').all(),[]);
});
