import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectTimeline } from '../dist/desktop/main/project-timeline.mjs';

const p='Fixture Town', canRead=e=>e.generation==='grant-1', clock=()=>1000;
const session=(anchor,over={})=>({kind:'session',label:'fixture chat',quote:'quoted fixture statement',anchor,
  ref:{provider:'codex',profile:'fixture',nativeId:'fixture-chat'},generation:'grant-1',...over});
const workspace=anchor=>({kind:'workspace',label:'approved project record',quote:'fixture record',anchor,generation:'grant-1'});
const note=(anchor,value,t,other={})=>({project:p,facet:'owner',value,effectiveAt:t,evidence:session(anchor),...other});
function memory(t,visibility=canRead) {
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());return new ProjectTimeline(db,visibility,clock);
}

test('backfill is not a chronological handoff: evidence links, original event times, uncertainty and account isolation',t=>{
  const ledger=memory(t);
  const b=ledger.ingest(note('m2','Team B',20,{mode:'recorded'}));
  const a=ledger.ingest(note('m1','Team A',10));
  const undated=ledger.ingest(note('undated','unknown-date report',null,{facet:'progress'}));
  assert.equal(ledger.view(p).owner,null,'a chat does not become authoritative even when recorded mode is requested');
  assert.deepEqual(ledger.view(p).candidates.map(x=>x.id),[b,a,undated]);
  for(const id of [b,a,undated])ledger.review({id,action:'confirm'});
  const v=ledger.view(p);
  assert.equal(v.owner.value,'Team B');assert.equal(v.owner.recordedAt,1000);assert.equal(v.owner.effectiveAt,20);
  assert.deepEqual(v.previousOwners.map(c=>c.value),['Team A']);
  assert.deepEqual(ledger.evidence(v.owner.id),session('m2'));assert.equal(v.progress,null);
  assert.equal(ledger.view(p,15).owner.value,'Team A');
  assert.equal(ledger.view('Other Town').owner,null);
  assert.notEqual(ledger.ingest(note('m1','another account',11,{evidence:session('m1',{ref:{provider:'codex',profile:'neighbor',nativeId:'fixture-chat'}})})),a);
});

test('explicit previous owner is historical even if the start date cannot be inferred',t=>{
  const ledger=memory(t);
  const from=ledger.ingest(note('m1:from','Team A',null,{relation:'previous'}));
  ledger.review({id:from,action:'confirm'});
  assert.equal(ledger.view(p).owner,null);assert.equal(ledger.view(p).previousOwners[0].effectiveAt,null);
  const to=ledger.ingest(note('m1:to','Team B',21,{relation:'current'}));
  ledger.review({id:to,action:'confirm'});
  assert.equal(ledger.view(p).owner.value,'Team B');assert.equal(ledger.view(p).previousOwners[0].value,'Team A');
});

test('user correction remains after DB reopen + rescanning the original source, another grant and a mirrored copy',t=>{
  const dir=mkdtempSync(join(tmpdir(),'o-timeline-'));
  const file=join(dir,'memory.sqlite');let db=new DatabaseSync(file);t.after(()=>{if(db.isOpen)db.close();rmSync(dir,{recursive:true,force:true});});
  const src=note('m1','incorrect team',42);
  let ledger=new ProjectTimeline(db,()=>true,clock);
  const old=ledger.ingest(src);ledger.review({id:old,action:'confirm'});
  const mirror=ledger.ingest({...src,evidence:session('independent mirror',{quote:'also an incorrect attribution'})});
  ledger.review({id:mirror,action:'confirm'});
  const manuallyDuplicated=ledger.declare({project:p,facet:'owner',value:'incorrect team',effectiveAt:42});
  const fixed=ledger.review({id:old,action:'correct',value:'correct team'});
  db.close();db=new DatabaseSync(file);ledger=new ProjectTimeline(db,()=>true,clock);
  assert.equal(ledger.ingest(src),null);assert.equal(ledger.ingest({...src,evidence:session('m1',{generation:'grant-2'})}),null);
  assert.equal(ledger.ingest({...src,evidence:session('another mirror')}),null);
  const view=ledger.view(p);
  assert.equal(view.owner.id,fixed);assert.equal(view.owner.effectiveAt,42);assert.equal(view.owner.recordedAt,1000);
  assert.equal(view.owner.evidence.kind,'user');assert.equal(view.owner.evidence.quote,'correct team');
  assert.ok(!JSON.stringify(view).includes('incorrect'));assert.equal(ledger.evidence(old),null);assert.equal(ledger.evidence(mirror),null);
  assert.equal(ledger.evidence(manuallyDuplicated),null);
  assert.throws(()=>ledger.review({id:old,action:'confirm'}));
  // A genuinely later, independently confirmed re-assignment is not a zombie replay.
  const next=ledger.review({id:fixed,action:'transition',value:'incorrect team',effectiveAt:100});
  assert.equal(ledger.view(p).owner.id,next);assert.equal(ledger.view(p).previousOwners[0].id,fixed);
});

test('timeline transition differs from retract; revoked/rejected latest evidence does not revive the previous owner',t=>{
  let enabled=true;const ledger=memory(t,e=>enabled&&canRead(e));
  const early=ledger.declare({project:p,facet:'owner',value:'Team A',effectiveAt:10});
  const next=ledger.ingest(note('m2','Team B',20));ledger.review({id:next,action:'confirm'});
  assert.equal(ledger.view(p).owner.id,next);
  enabled=false;const hidden=ledger.view(p);
  assert.equal(hidden.owner,null);assert.deepEqual(hidden.previousOwners.map(c=>c.id),[early]);assert.equal(ledger.evidence(next),null);
  assert.ok(!JSON.stringify(hidden).includes('Team B'));
  assert.throws(()=>ledger.review({id:next,action:'correct',value:'not allowed'}));assert.equal(ledger.ingest(note('other','X',25)),null);
  enabled=true;ledger.review({id:next,action:'reject'});
  assert.equal(ledger.view(p).owner,null);assert.equal(ledger.view(p,19).owner.id,early);assert.equal(ledger.ingest(note('m2','Team B',20)),null);
  const after=ledger.declare({project:p,facet:'owner',value:'Team C',effectiveAt:50});assert.equal(ledger.view(p).owner.id,after);
  assert.throws(()=>ledger.review({id:early,action:'transition',value:'Team D',effectiveAt:80}));
  assert.throws(()=>ledger.review({id:after,action:'transition',value:'Team D',effectiveAt:49}));
});

test('conflicts do not pick the last inserted; correcting one clears contradiction without merging projects or facets',t=>{
  const ledger=memory(t);
  const now=ledger.ingest(note('m1','one',20,{mode:'recorded',evidence:workspace('registry:1')}));
  const other=ledger.ingest(note('m2','two',20,{mode:'recorded',evidence:workspace('registry:2')}));
  const progress=ledger.declare({project:p,facet:'progress',value:'completed tutorial',effectiveAt:20});
  const separate=ledger.declare({project:p+' mobile',facet:'owner',value:'separate',effectiveAt:20});
  const v=ledger.view(p);assert.equal(v.owner,null);assert.equal(v.progress.id,progress);assert.equal(v.conflicts.length,2);
  assert.deepEqual(new Set(v.conflicts.map(c=>c.id)),new Set([now,other]));assert.equal(ledger.view(p+' mobile').owner.id,separate);
  ledger.review({id:other,action:'reject'});assert.equal(ledger.view(p).owner.id,now);
});

test('stable provenance idempotence, validation rollback, visibility fail-closed, no privileged evidence injection',t=>{
  const ledger=memory(t);
  const o=note('msg:1','v',12);const first=ledger.ingest(o);assert.equal(first,ledger.ingest(o));
  assert.throws(()=>ledger.review({id:first,action:'correct',value:'  '}));
  assert.ok(ledger.evidence(first));assert.equal(ledger.view(p).candidates.length,1);
  assert.throws(()=>ledger.ingest({...o,evidence:{...session('forged'),kind:'user'}}));
  assert.throws(()=>ledger.ingest({...o,effectiveAt:NaN}));
  assert.equal(ledger.evidence(-2),null);assert.throws(()=>ledger.view(p,-1));
  const denied=memory(t,()=>{throw Error('missing consent db');});assert.equal(denied.ingest(o),null);
  assert.equal(ledger.ingest({...o,evidence:session('m9',{generation:'old grant'})}),null);
  const fact=memory(t,()=>true);fact.ingest({...o,mode:'recorded',evidence:{...workspace('old-steward'),generation:'history:steward:2'}});
  assert.equal(fact.view(p).owner,null);assert.equal(fact.view(p).candidates.length,1);
});
