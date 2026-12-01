import test from 'node:test';
import assert from 'node:assert/strict';
import {dayMs,inRiverWindow,riverIndex,riverTracks} from '../src/renderer/river-layout.ts';
import {forestClusters,forestZoom,initialForestCamera,orbit,projector,treeBase} from '../src/renderer/forest-layout.ts';

const now=Date.parse('2026-11-30T04:00:00Z');
const source=(id,age,tracks,provider='codex')=>({
  id,provider,profile:'fixture',nativeId:id,title:id,tracks,updatedAt:age===null?null:
    new Date(now-age*dayMs).toISOString(),visibility:'local-log',stale:false,archived:false,
  reason:'bound',corrected:false,
});
const p=(id,...sessions)=>({id,name:id,itemId:null,intent:'',progress:'',takeover:null,sessions});
const snap=(...lanes)=>({lanes:lanes.map(([id,projects])=>({id,projects}))});

test('home has one rear root and two equally spaced front roots at all supported sizes',()=>{
  assert.equal(riverTracks.length,3);
  const {life,software,metacognition}=treeBase;
  assert.equal(life[1],software[1]);assert.equal(life[1],metacognition[1]);
  assert.ok(life[2]<software[2]-3);
  assert.equal(software[2],metacognition[2]);
  for(const [w,h] of [[320,285],[400,350],[620,320],[980,485],[1600,515]]){
    const cast=projector(w,h,initialForestCamera);
    const [back,left,right]=[life,software,metacognition].map(cast);
    assert.ok(Math.abs(back.x-(left.x+right.x)/2)<.001);
    assert.ok(Math.abs(left.y-right.y)<.001);
    assert.ok(left.y-back.y>h*.32); assert.ok(right.x-left.x>w*.38);
    assert.ok(left.z>back.z);
  }
});

test('orbit, pitch and zoom preserve depth and bounded camera; home is reproducible',()=>{
  const front=projector(1000,480,initialForestCamera), orbitCam=orbit(initialForestCamera,.55,.18);
  const side=projector(1000,480,orbitCam);
  const a=[-4,2.8,0],b=[-4,2.8,1.6];
  assert.notEqual(front(a).z,front(b).z);
  assert.notDeepEqual(front(a),side(a));
  assert.notEqual(side(a).x,side(b).x);
  assert.notEqual(side(treeBase.software).z,side(treeBase.metacognition).z);
  assert.equal(orbit(initialForestCamera,10,10).yaw,.67);
  assert.equal(forestZoom(initialForestCamera,10).zoom,1.65);
  assert.deepEqual(projector(1000,480,initialForestCamera)(a),front(a));
});

test('project slots in home pose clear root labels and neighbouring targets at wide and narrow widths',()=>{
  const idx=riverIndex(snap(...riverTracks.map(t=>[t,Array.from({length:6},(_,i)=>p(t+i,source(t+i,1,[t])))])));
  for(const [w,h] of [[320,285],[400,350],[620,320],[980,485],[1600,515]]){
    const compact=w<620,cast=projector(w,h,initialForestCamera);
    const nodes=forestClusters(inRiverWindow(idx,5,now),now,5,compact);
    const boxes=[
      ...riverTracks.map(t=>({...cast(treeBase[t]),key:t,halfW:48,halfH:23})),
      ...nodes.map(n=>({...cast(n.point),key:n.key,halfW:compact?22:42,halfH:22})),
    ];
    for(const [i,a] of boxes.entries()){
      assert.ok(a.x-a.halfW>=0&&a.x+a.halfW<=w&&a.y-a.halfH>=0&&a.y+a.halfH<=h);
      for(const b of boxes.slice(i+1)){
        assert.ok(Math.abs(a.x-b.x)>a.halfW+b.halfW || Math.abs(a.y-b.y)>a.halfH+b.halfH,
          'overlap at '+w+': '+a.key+' / '+b.key);
      }
    }
  }
});

test('time ranges, full identities, cross-line projects and unassigned sessions stay distinct',()=>{
  const shared=source('shared',2,['life','software']);
  const idx=riverIndex(snap(['life',[p('project:a',shared)]],
    ['software',[{...p('project:a:view',shared),canonicalId:'project:a'},p('p2',source('shared',10,['software'],'dsh'))]],
    ['metacognition',[p('p3',source('older',38,['metacognition']),source('undated',null,['metacognition']))]],
    ['unassigned',[p('independent:one',source('leave-here',1,[]))]]));
  for(const [limit,count] of [[5,1],[15,2],[50,3]]){
    const entries=inRiverWindow(idx,limit,now),out=forestClusters(entries,now,limit,false);
    assert.equal(out.flatMap(g=>g.entries).length,count);
    assert.equal(out.filter(g=>g.entries.some(e=>e.session===shared)).length,1);
    assert.deepEqual(out.find(n=>n.entries.some(e=>e.session===shared)).tracks,['life','software']);
  }
});

test('three hundred dense sessions remain reachable in capped branches at either width',()=>{
  const rows=Array.from({length:300},(_,i)=>p('p'+i,source('row'+i,i/60,['software'])));
  const idx=riverIndex(snap(['software',rows]));
  const entries=inRiverWindow(idx,5,now);
  for(const compact of [false,true]){
    const groups=forestClusters(entries,now,5,compact),sessions=groups.flatMap(g=>g.entries);
    assert.equal(groups.length,compact?2:4);
    assert.equal(sessions.length,300);
    assert.equal(new Set(sessions.map(e=>e.key)).size,300);
    assert.ok(groups.at(-1).entries.length>=297);
  }
});


test('one canonical project accumulates evidence across different sessions and lanes, not names or guesses',()=>{
  const a=source('a',2,['life']),b=source('b',1,['software']),c=source('c',11,['metacognition']);
  const make=(id,canonicalId,...rows)=>({...p(id,...rows),canonicalId,name:'重复项目名称'});
  const index=riverIndex(snap(
    ['life',[make('p:l','canonical-P',a),make('other','actually-different',source('same title',1,['life']))]],
    ['software',[make('p:s','canonical-P',b)]],['metacognition',[make('p:m','canonical-P',c)]],
    ['unassigned',[make('p:un','canonical-P',source('not classified',1,[]))]]
  ));
  const array=[...index.entries,...index.entries]; // repeated observation is not an extra node, session or edge
  for(const [days,tracks,ids] of [[5,['life','software'],['a','b']],[15,riverTracks,['a','b','c']]]){
    const view=forestClusters(array,now,days,false);
    const node=view.find(n=>n.project==='canonical-P');
    assert.equal(view.length,2);
    assert.equal(node.kind,'project');assert.equal(node.projectCount,1);assert.deepEqual(node.tracks,tracks);
    assert.equal(node.track,'life');assert.equal(node.title,'重复项目名称');
    assert.deepEqual(node.entries.map(e=>e.session.nativeId).sort(),ids);
    assert.ok(node.entries.every(e=>e.tracks.length===1),'project union must not change session evidence');
    assert.ok(view.find(n=>n.project==='actually-different'));
    assert.equal(new Set(view.map(n=>n.key)).size,2);
  }
  const subset=array.filter(e=>e.project==='canonical-P');
  const [shared]=forestClusters(subset,now,5,true);
  assert.deepEqual(shared.tracks,['life','software']);assert.equal(shared.project,'canonical-P');
});

test('a lone shared session is not confused with a project; projects can draw all roots from one observed session',()=>{
  const sharedA=source('id',1,riverTracks),sharedB=source('id',1,['life','software'],'grokbot');
  const rows=riverIndex(snap(['life',[p('independent:one',sharedA),p('shared-project',sharedB)]]));
  const out=forestClusters(rows.entries,now,5,false);
  assert.equal(out.length,2);
  assert.deepEqual(out.find(n=>n.kind==='session').tracks,riverTracks);
  assert.equal(out.find(n=>n.kind==='session').projectCount,0);
  assert.equal(out.find(n=>n.kind==='project').project,'shared-project');
  assert.deepEqual(out.find(n=>n.kind==='project').tracks,['life','software']);
  assert.equal(new Set(out.flatMap(n=>n.entries.map(e=>e.key))).size,2);
});

test('dense graph keeps every project/session in one exact membership bucket, shared sectors clear roots and other targets',()=>{
  const masks=[1,2,4,3,5,6,7],memberships=new Map();
  const projects=masks.flatMap(mask=>Array.from({length:5},(_,i)=>{
    const tracks=riverTracks.filter((_,j)=>mask&(1<<j)),id='m'+mask+'p'+i;
    memberships.set(id,tracks);
    // Unlike a shared session, each of the project's sources can be single-track.
    return p(id,...tracks.map((track,j)=>source(id+'_'+j,i/2,[track])));
  }));
  const idx=riverIndex(snap(['life',projects]));
  for(const [w,h] of [[320,285],[400,350],[620,320],[980,485],[1600,515]]){
    const compact=w<620, cast=projector(w,h,initialForestCamera);
    const out=forestClusters(idx.entries,now,5,compact),seen=new Set();
    assert.ok(out.length<=20);assert.equal(out.reduce((n,g)=>n+g.projectCount,0),projects.length);
    const boxes=riverTracks.map(t=>({...cast(treeBase[t]),key:t,halfW:48,halfH:23}));
    for(const n of out){
      for(const e of n.entries){
        assert.ok(!seen.has(e.key));seen.add(e.key);assert.deepEqual(n.tracks,memberships.get(e.project));
      }
      if(n.kind==='overflow'){
        assert.equal(n.project,null);
        assert.equal(n.projectCount,new Set(n.entries.map(e=>e.project)).size);
      }
      boxes.push({...cast(n.point),key:n.key,halfW:compact?22:42,halfH:22});
    }
    assert.equal(seen.size,idx.total);
    for(const [i,a] of boxes.entries()){
      assert.ok(a.x-a.halfW>=0&&a.x+a.halfW<=w&&a.y-a.halfH>=0&&a.y+a.halfH<=h);
      for(const b of boxes.slice(i+1))assert.ok(Math.abs(a.x-b.x)>a.halfW+b.halfW || Math.abs(a.y-b.y)>a.halfH+b.halfH,
        'collision for '+w+'px: '+a.key+' vs '+b.key);
    }
    for(const mask of [3,5,6,7]){
      const chosen=idx.entries.filter(e=>e.project==='m'+mask+'p0');
      const [one]=forestClusters(chosen,now,5,compact);
      assert.equal(one.kind,'project');assert.deepEqual(one.tracks,memberships.get(one.project));
      const v=cast(one.point),r=riverTracks.map(t=>cast(treeBase[t]));
      if(mask===3)assert.ok(v.x<r[0].x && v.y>r[0].y && v.y<r[1].y);
      if(mask===5)assert.ok(v.x>r[0].x && v.y>r[0].y && v.y<r[2].y);
      if(mask===6)assert.ok(v.x>r[1].x && v.x<r[2].x);
      if(mask===7)assert.ok(Math.abs(v.x-r[0].x)<1 && v.y>r[0].y && v.y<r[1].y);
    }
  }
});
