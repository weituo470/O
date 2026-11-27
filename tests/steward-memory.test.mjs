import test from 'node:test';
import assert from 'node:assert/strict';
import { StewardStore } from '../dist/desktop/main/steward.mjs';
import { StewardMemory, selectMemory,recallOpportunity } from '../dist/desktop/main/steward-memory.mjs';

test('review, edit, retrieval and forgetting are explicit; rejected evidence is not resurrected',()=>{
 const store=new StewardStore(':memory:'),mem=new StewardMemory(store.db);
 try{
 const c={kind:'project',project:'潮汐',facet:'shortGoal',value:'想用它参加海洋黑客松',evidence:'我想用它参加海洋黑客松。'};
 assert.equal(mem.add(c,'总管对话'),1);
 assert.equal(mem.add(c,'重复证据'),0);
 assert.equal(mem.counts().pending,1);
 assert.equal(mem.counts().share,false);
 assert.deepEqual(mem.facts(),[]);
 const {id}=mem.page('pending',0).rows[0];
 mem.review(id,'accept','先做海洋黑客松演示');
 assert.match(recallOpportunity(mem.facts(),[],'哪个项目适合参加黑客松？'),/潮汐.*先做海洋黑客松演示/);
 const selected=selectMemory(mem.facts(),'我准备参加黑客松',[]);
 assert.deepEqual(selected,[{kind:'project',project:'潮汐',facet:'shortGoal',text:'先做海洋黑客松演示'}]);
 assert.equal(mem.page('confirmed',0).rows[0].evidence,c.evidence);
 mem.sharing(true);assert.equal(mem.counts().share,true);
 mem.review(id,'forget'); assert.equal(mem.add(c,'晚些时候重新导入'),0);
 assert.equal(mem.counts().confirmed,0);
 assert.equal(JSON.stringify(store.db.prepare('select * from steward_memory').all()).includes('海洋'),false);
 }finally{store.db.close();}
});
