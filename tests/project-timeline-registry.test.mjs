import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {RegistryTimeline} from '../dist/desktop/main/project-timeline-registry.mjs';
import {ProjectTimeline} from '../dist/desktop/main/project-timeline.mjs';

test('historical project-specific register evidence is a candidate, never an owner or a completed task inferred from a plan',()=>{
 const db=new DatabaseSync(':memory:');db.exec("CREATE TABLE steward_settings(key TEXT PRIMARY KEY,value INTEGER); INSERT INTO steward_settings VALUES('learning-v1',1)");
 const hints=[{source:'项目登记 · 上次任务',text:'计划测试是否已经完成关卡。'},{source:'项目登记 · 登记状态',text:'已跑通地图漫游。'},{source:'STATUS.md',text:'已经部署存档。'},{source:'项目登记 · 角色',text:'已完成接手。'}];
 const row={name:'雾灯集市',key:'id',folderKey:'shared',hints};
 const adapter=new RegistryTimeline(db,()=>({entries:[row,{...row,name:'另一个项目',key:'other'}],readFiles:0,skipped:0,present:true}));
 const ledger=new ProjectTimeline(db,e=>e.kind==='user'||adapter.visible(e));
 adapter.sync('雾灯集市','one',ledger);let s=ledger.view('one');
 assert.deepEqual(s.candidates.map(c=>c.value),['已跑通地图漫游。']);assert.equal(s.owner,null);assert.equal(s.progress,null);
 ledger.review({id:s.candidates[0].id,action:'reject'});adapter.sync('雾灯集市','one',ledger);
 assert.equal(ledger.view('one').candidates.length,0);
 hints[1].text='已修复镜头抖动。';adapter.sync('雾灯集市','one',ledger);s=ledger.view('one');
 assert.equal(s.candidates.length,1);assert.equal(s.candidates[0].effectiveAt,null);
 db.exec("UPDATE steward_settings SET value=0 WHERE key='learning-v1'");assert.equal(ledger.view('one').candidates.length,0);
 db.exec("UPDATE steward_settings SET value=1 WHERE key='learning-v1'");assert.equal(ledger.view('one').candidates.length,0);db.close();
});
