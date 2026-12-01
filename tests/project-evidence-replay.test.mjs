import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {ItemStore} from '../dist/desktop/main/items/store.mjs';
import {FlowStore} from '../dist/desktop/main/items/flow.mjs';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {StewardMemory} from '../dist/desktop/main/steward-memory.mjs';
import {StewardLearning} from '../dist/desktop/main/steward-learning.mjs';
import {EvidenceLookup} from '../dist/desktop/main/steward-search.mjs';
import {buildPortfolio} from '../dist/desktop/main/steward-portfolio.mjs';
import {StewardTimeline,projectTimelineScope} from '../dist/desktop/main/project-timeline-service.mjs';
import {replayProjectEvidence} from '../scripts/replay-project-evidence.mjs';

test('explicit offline replay runs the product projection: corrected claims, prior project history, live withdrawal, no persistent probe writes',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'o-scoped-proof-')),w=openWorkspace(join(dir,'all.sqlite')),s=new StewardStore(join(dir,'steward.sqlite')),name='合成木星码头',sources=()=>[];
 let real;
 try{
  const mem=new StewardMemory(s.db),l=new StewardLearning({workspace:w,local:s.db,memory:mem,sources,projectNames:()=>[name]});
  new EvidenceLookup(s.db);l.enable(true);
  real=new StewardTimeline(s.db,w,sources,()=>l);
  new ItemStore(w).execute({op:'create',fields:{name,intent:'仅用于隔离测试',progress:'已经跑通地图加载',tracks:['software']}});
  const snap=new FlowStore(w,sources).snapshot(),scope=projectTimelineScope(name,snap,buildPortfolio(snap));
  const id=real.ledger.declare({project:scope.key,facet:'owner',value:'过期甲'});real.ledger.review({id,action:'correct',value:'当前乙'});
  const insert=s.db.prepare("INSERT INTO steward_message(role,text,scope) VALUES('user',?,-1)");
  insert.run('合成木星码头之前由 Grok Bot 负责。');insert.run('无关的其他项目由丙负责。');
  const count=()=>s.db.prepare('SELECT count(*) n FROM project_timeline_claim').get().n,before=count();
  await replayProjectEvidence({dataDir:dir,desktop:dir,documents:dir,project:name,consume:({view,report,validate})=>{
   assert.equal(validate(),true);assert.equal(view.owner.value,'当前乙');assert.equal(view.progress.value,'已经跑通地图加载');
   assert.equal(view.reconstruction.eligible,1);assert.equal(view.reconstruction.complete,1);
   assert.deepEqual(view.reconstruction.bySource,[{label:'O 本人消息',count:1}]);
   assert.deepEqual(view.reconstruction.ungrantedBodySources,[]);assert.deepEqual(view.reconstruction.metadataOnlySources,[]);
   assert.ok(view.candidates.some(c=>/Grok Bot/u.test(c.value)));assert.doesNotMatch(JSON.stringify(view),/过期甲|其他项目|丙负责/u);
   assert.equal(report.productionWrites,0);assert.equal(count(),before);
   // A concurrent change must cancel publishing even after the PNG has been rendered.
   s.db.prepare("UPDATE steward_settings SET value=0 WHERE key='learning-v1'").run();
   assert.equal(validate(),false);
  }});
  assert.equal(count(),before);l.stop();
 }finally{w.close();s.db.close();rmSync(dir,{recursive:true,force:true});}
});
