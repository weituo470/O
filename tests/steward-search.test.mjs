import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {StewardMemory} from '../dist/desktop/main/steward-memory.mjs';
import {StewardLearning} from '../dist/desktop/main/steward-learning.mjs';
import {evidenceTerm} from '../dist/desktop/main/steward-search.mjs';
function setup(t){
 const w=openWorkspace(':memory:'),local=new StewardStore(':memory:').db,mem=new StewardMemory(local),src={provider:'dsh',profile:'active',root:join(tmpdir(),'all-search-fixture')};
 let permitted=[src],body={a:['明天下午要去虹桥黑客松现场。','My favorite desk is blue.'],b:['我的工作目标是保存潮汐。','可疑密码是隐秘线索不能索引'],c:['她来过蓝色车站。']};
 w.prepare("INSERT INTO index_source VALUES('dsh','active','active','ready','local-log-files',99,'{}','[]',1)").run();
 for(const k of Object.keys(body))w.prepare("INSERT INTO session_directory(origin,profile,native_id,configured_profile,title,updated_at,archived,visibility,last_seen) VALUES('dsh','active',?,'active','与关键字无关的标题','v1',0,'local-log',99)").run(k);
 const make=()=>new StewardLearning({workspace:w,local,memory:mem,sources:()=>permitted,projectNames:()=>['雾灯集市'],prepare:async()=>({}),read:async(_i,j)=>({texts:body[j.nativeId],cursor:'',done:true})});
 const e=make();t.after(()=>{e.stop();local.close();w.close();});
 const drain=async()=>{while(await e.runOnce(40)){}};
 return {w,local,mem,e,body,drain,revoke:()=>{permitted=[];}};
}
test('offline checks actual authored words, not titles; per-install HMAC terms store no raw body, term or query',async t=>{
 const {e,local,drain}=setup(t);assert.deepEqual(e.searchEvidence('黑客松'),[]);e.enable(true);await drain();
 assert.equal(evidenceTerm('找我提过黑客松的会话'),'黑客松');
 assert.equal(e.searchEvidence('我在哪说过黑客松？')[0].nativeId,'a');
 assert.equal(e.searchEvidence('blackbird').length,0);
 assert.equal(e.searchEvidence('favorite desk')[0].strength,'完整短语');
 const row=e.searchEvidence('虹桥黑客松')[0];assert.equal(row.nativeId,'a');assert.ok(!JSON.stringify(row).includes('明天'));
 assert.equal(e.searchEvidence('与关键字无关的标题').length,0);
 assert.equal(e.searchEvidence('隐秘线索').length,0);
 for(const table of ['evidence_term','evidence_turn','evidence_secret','evidence_fact']){
  const dump=JSON.stringify(local.prepare('select * from '+table).all());for(const plaintext of ['黑客松','明天','favorite','潮汐'])assert.ok(!dump.includes(plaintext));
 }
});
test('pause, revoked source, deleted session and new data version suppress old postings immediately',async t=>{
 const {e,w,drain,revoke,body}=setup(t);e.enable(true);await drain();
 e.enable(false);assert.deepEqual(e.searchEvidence('车站'),[]);e.enable(true);await drain();
 assert.equal(e.searchEvidence('车站')[0].nativeId,'c');
 w.prepare("DELETE FROM session_directory WHERE native_id='c'").run();
 assert.deepEqual(e.searchEvidence('车站'),[]);
 w.prepare("UPDATE session_directory SET updated_at='v2' WHERE native_id='a'").run();
 assert.deepEqual(e.searchEvidence('黑客松'),[]);
 body.a=['海边灯塔是红色的。'];e.wake();await drain();assert.deepEqual(e.searchEvidence('黑客松'),[]);assert.equal(e.searchEvidence('灯塔')[0].nativeId,'a');
 revoke();assert.deepEqual(e.searchEvidence('灯塔'),[]);
});
test('forgetting a discovered fact also hides its evidence; original-tool data is untouched',async t=>{
 const {e,mem,body,drain}=setup(t);body.b=['我的目标是保存潮汐。'];e.enable(true);await drain();
 assert.equal(e.searchEvidence('潮汐')[0].nativeId,'b');
 const fact=mem.page('pending',0).rows.find(x=>x.evidence.includes('潮汐'));assert.ok(fact);
 mem.review(fact.id,'forget');assert.deepEqual(e.searchEvidence('潮汐'),[]);
 assert.deepEqual(e.projectMentions('潮汐'),[]);
 assert.equal(body.b[0],'我的目标是保存潮汐。');
});
test('only confirmed progress is attributable to its still-authorized original session',async t=>{
 const {e,mem,body,drain,revoke}=setup(t);
 body.a=['我刚刚完成雾灯集市的关卡编辑器，可以试玩了。'];
 e.enable(true);await drain();assert.deepEqual(e.projectProgress('雾灯集市'),[]);
 const fact=mem.page('pending',0).rows.find(x=>x.facet==='progress');assert.ok(fact);
 mem.review(fact.id,'accept',fact.text);
 const [hit]=e.projectProgress('雾灯集市');
 assert.equal(hit.nativeId,'a');assert.equal(hit.provider,'dsh');assert.match(hit.text,/关卡编辑器/);
 revoke();assert.deepEqual(e.projectProgress('雾灯集市'),[]);
});

test('project locator gets all live exact mentions before ranking by activity, not the 12-row evidence display limit',async t=>{
 const {e,w,body,drain,revoke}=setup(t);
 const insert=w.prepare("INSERT INTO session_directory(origin,profile,native_id,configured_profile,title,updated_at,archived,visibility,last_seen) VALUES('dsh','active',?,'active','匿名记录',?,0,'local-log',99)");
 for(let i=0;i<16;i++){const k='orchard-'+i;body[k]=['今天和同事去了雪梨园。'];insert.run(k,'2026-11-'+String(i+1).padStart(2,'0')+'T12:00:00Z');}
 assert.deepEqual(e.projectMentions('雪梨园'),[]);e.enable(true);await drain();
 assert.equal(e.searchEvidence('雪梨园').length,12);
 const refs=e.projectMentions('雪梨园');assert.equal(refs.length,16);
 assert.ok(refs.some(s=>s.nativeId==='orchard-15'));assert.deepEqual(e.projectMentions('雪桂园'),[]);
 w.prepare("UPDATE session_directory SET archived=1 WHERE native_id='orchard-15'").run();
 assert.equal(e.projectMentions('雪梨园').length,15);revoke();assert.deepEqual(e.projectMentions('雪梨园'),[]);
});
