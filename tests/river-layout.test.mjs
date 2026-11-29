import test from 'node:test';
import assert from 'node:assert/strict';
import {riverIndex,inRiverWindow,layoutRiver,zoomRiver,dayMs,timeX} from '../src/renderer/river-layout.ts';

const now=Date.parse('2026-11-27T10:00:00Z');
const sess=(id,ago,over={})=>({provider:'codex',profile:'synthetic',nativeId:id,id:'node:'+id,title:id,
  updatedAt:Number.isFinite(ago)?new Date(now-ago).toISOString():null,visibility:'local-log',stale:false,archived:false,
  compressed:false,reason:'bound',corrected:false,...over});
const group=(id,sessions)=>({id,name:id,itemId:null,intent:'',progress:'',takeover:null,sessions});
const lane=(id,projects)=>({id,projects});
test('river window is a rolling last-activity period, inclusive at both ends; future/undated are never recent',()=>{
 const idx=riverIndex({lanes:[lane('life',[group('item:one',[sess('a',0),sess('b',5*dayMs),sess('c',5*dayMs+1),
    sess('d',16*dayMs),sess('e',-1000),sess('f',NaN),sess('g',60*dayMs)])])]});
 assert.equal(idx.undated,1);assert.equal(idx.total,7);
 assert.deepEqual(inRiverWindow(idx,5,now).map(e=>e.session.nativeId),['b','a']);
 assert.deepEqual(inRiverWindow(idx,15,now).map(e=>e.session.nativeId),['c','b','a']);
 assert.deepEqual(inRiverWindow(idx,50,now).map(e=>e.session.nativeId),['d','c','b','a']);
 assert.ok(timeX(now-5*dayMs,now-5*dayMs,now,800)<timeX(now,now-5*dayMs,now,800));
});
test('one node per full source identity, canonical project across lane views; no attribution to an unassigned node',()=>{
 const a=sess('shared',1000,{tracks:['life','software']}),b={...a,profile:'B',tracks:[]},c={...a,provider:'dsh'};
 const idx=riverIndex({lanes:[lane('life',[{...group('item:work',[a,c]),canonicalId:'item:work'}]),
   lane('software',[{...group('item:work:view:software',[a]),canonicalId:'item:work'}]),lane('unassigned',[group('independent:any',[b])])]});
 assert.equal(idx.total,3);assert.equal(idx.entries.filter(e=>e.project==='item:work').length,2);
 const unassigned=idx.entries.find(e=>e.session.profile==='B');assert.equal(unassigned.lane,'unassigned');assert.equal(unassigned.project,null);
 const layout=layoutRiver(idx.entries,now-dayMs,now,600,340,1);
 assert.deepEqual(layout.find(g=>g.lane==='life').links,['software']);
 assert.equal(layout.reduce((n,g)=>n+g.entries.length,0),3);
});
test('dense coincident sessions are all retained, no fictional second track for mixed membership',()=>{
 const sessions=Array.from({length:3000},(_,i)=>sess('s'+i,3000,{tracks:i%2?['life','software']:['life']}));
 const idx=riverIndex({lanes:[lane('life',[group('item:a',sessions)])]});
 for(const k of [.25,1,16]){const groups=layoutRiver(idx.entries,now-dayMs,now,360,305,k);
   assert.equal(groups.length,1);assert.equal(groups[0].entries.length,3000);
   assert.equal(new Set(groups[0].entries.map(e=>e.key)).size,3000);assert.deepEqual(groups[0].links,[]);}
});
test('zoom centered at pointer and bounded; bucket detail resolves upon zoom',()=>{
 const c={x:27,y:-16,k:1},x=120,y=88,z=zoomRiver(c,2,x,y);
 assert.equal((x-c.x)/c.k,(x-z.x)/z.k);assert.equal((y-c.y)/c.k,(y-z.y)/z.k);
 assert.equal(zoomRiver(c,1000,0,0).k,16);assert.equal(zoomRiver(c,.0001,0,0).k,.25);
 const idx=riverIndex({lanes:[lane('software',[group('item:a',[sess('a',dayMs*.6),sess('b',dayMs*.59)])])]});
 assert.equal(layoutRiver(idx.entries,now-dayMs,now,800,338,1).length,1);
 assert.equal(layoutRiver(idx.entries,now-dayMs,now,800,338,16).length,2);
});
