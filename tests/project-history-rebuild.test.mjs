import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve,relative,isAbsolute,sep} from 'node:path';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {scanIntoIndex} from '../dist/desktop/main/index/store.mjs';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {StewardMemory} from '../dist/desktop/main/steward-memory.mjs';
import {StewardLearning} from '../dist/desktop/main/steward-learning.mjs';
import {historicClaims} from '../dist/desktop/main/project-history-rebuild.mjs';
import {sourceConsentGenerationKey} from '../dist/desktop/main/sources/permissions.mjs';

const ref={provider:'dsh',profile:'fixture',nativeId:'historic-town'};
const job={key:'j',version:'1',ref,generation:'history:demo',label:'DSH',strong:false,truncated:false};
const title='雾灯集市',time='2026-01-01T01:02:03Z';
function parse(text,j=job){return historicClaims(title,[title,'其他项目','雾灯集市｜子项目'],j,{ord:2,at:Date.parse(time),text});}
test('explicit transfer distinguishes prior/current, witnesses source span and rejects requests, hearsay, negation and cross-project collisions',()=>{
 const cs=parse('雾灯集市此前由 Grok Bot 负责，现在由 Codex 接手，联机大厅已经跑通');
 assert.deepEqual(cs.map(c=>[c.facet,c.relation,c.value]),[['owner','previous','Grok Bot'],['owner','current','Codex'],['progress','unspecified','联机大厅已经跑通']]);
 assert.ok(cs.every(c=>c.mode==='candidate'&&c.effectiveAt===Date.parse(time)&&c.evidence.ref.nativeId===ref.nativeId&&c.evidence.label.endsWith('#2')));
 assert.equal(new Set(cs.map(c=>c.evidence.anchor)).size,3);
 assert.deepEqual(parse('雾灯集市从 DSH 移交给 Codex').map(c=>c.value),['DSH','Codex']);
 assert.deepEqual(parse('雾灯集市我先在 Grok Bot 里进行的开发，现在已经由 Codex 接手了').map(c=>c.value),['Grok Bot','Codex']);
 for(const bad of ['帮我看看雾灯集市由 Codex 接手了吗','请你在雾灯集市联机大厅已经跑通后交接','雾灯集市打算由 Codex 接管','据说雾灯集市已完成联机大厅','雾灯集市｜子项目现在由 Grok Bot 接手','雾灯集市和其他项目都已发布','雾灯集市我先在 Grok Bot 里进行的开发','这个项目已经完成联调'])assert.deepEqual(parse(bad),[],bad);
 assert.equal(parse('这个项目已经完成联调',{...job,strong:true})[0].facet,'progress');
 for(const bad of ['雾灯集市的流程评审由 DSH 负责','雾灯集市的登录模块由 Codex 负责','雾灯集市整体已上线，联机大厅由小黄接手'])assert.ok(!parse(bad).some(c=>c.facet==='owner'),bad);
 assert.ok(parse('去年，雾灯集市由 DSH 移交给 Codex').every(c=>c.effectiveAt===null&&c.relation!=='current'));
});
test('old memory forget hides existing cited spans across restarts and edited source revisions; forgotten native session cannot be restored',async t=>{
 const f=fixture(t),text='我刚刚完成雾灯集市的关卡编辑器，可以试玩了。',observed=[];
 f.write([f.make(130,text)]);let e=f.engine();e.enable(true);
 while(await e.runOnce(128)){};const mem=new StewardMemory(f.local),old=mem.page('pending',0).rows.find(r=>r.text.includes('关卡编辑器'));assert.ok(old);
 const replay=()=>e.rebuildProjectHistory(title,[ref],c=>observed.push(c),8);while((await replay()).pending){}
 const claim=observed.find(c=>c.value.includes('关卡编辑器'));assert.ok(claim&&e.projectHistoryVisible(claim.evidence));
 mem.review(old.id,'forget');assert.equal(e.projectHistoryVisible(claim.evidence),false);
 e.stop();e=f.engine();assert.equal(e.projectHistoryVisible(claim.evidence),false);
 f.write([f.make(130,text),{...f.make(131,'雾灯集市已经实现联机登录'),time:'2026-01-03T00:00:00Z'}]);observed.length=0;
 while((await replay()).pending){};assert.ok(!observed.some(c=>c.value.includes('关卡编辑器')));
 const other=observed[0];assert.ok(other&&e.projectHistoryVisible(other.evidence));
 const {sessionFingerprinter}=await import('../dist/desktop/main/items/tombstones.mjs');
 f.ws.prepare('INSERT INTO forgotten_session VALUES(?)').run(sessionFingerprinter(f.ws)(ref.provider,ref.profile,ref.nativeId));assert.ok(!e.projectHistoryVisible(other.evidence));assert.equal((await replay()).eligible,0);
});
function fixture(t){
 const tmp=realpathSync(tmpdir()),base=mkdtempSync(join(tmp,'o-projecthistory-it-')),src={provider:'dsh',profile:ref.profile,root:join(base,'dsh')},all=[src];
 const ws=openWorkspace(join(base,'workspace.db')),store=new StewardStore(join(base,'local.db')),local=store.db;
 let learning;const engine=()=>learning=new StewardLearning({workspace:ws,local,memory:new StewardMemory(local),sources:()=>all,projectNames:()=>[title,'其他项目']});
 t.after(()=>{learning?.stop();local.close();ws.close();const rel=relative(tmp,resolve(base));assert.ok(rel.startsWith('o-projecthistory-it-')&&!isAbsolute(rel)&&!rel.includes(sep));rmSync(base,{recursive:true,force:true});});
 const path=join(src.root,'sessions','ws','session-'+ref.nativeId,'session.v4.jsonl');
 const make=(id,content)=>({type:'user/message',seq:id,time,data:{role:'user',source:{kind:'user'},content:[{type:'text',text:content}]}});
 function write(extra=[]){
  const rows=[{type:'session',version:4,id:'session-'+ref.nativeId,cwd:join(base,title)},make(1,'雾灯集市目前由 Codex 负责'),
   {type:'assistant/message',seq:2,time,data:{content:[{type:'text',text:'雾灯集市已发布了不属实的功能'}]}},
   ...Array.from({length:85},(_,n)=>make(n+3,'一条无关的笔记'+n)),make(120,'雾灯集市联机大厅已经跑通'),...extra];
  mkdirSync(dirname(path),{recursive:true});writeFileSync(path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');scanIntoIndex(ws,all);learning?.wake();
 }
 return {ws,local,engine,write,make,all};
}
test('real DSH format: backfill old turns, persist slice cursor across reopen, incremental source changes, no read without body grants; O personal messages stay undated',async t=>{
 const f=fixture(t);f.write();const received=[];const save=c=>{received.push(c);return received.length;};
 f.local.prepare("INSERT INTO steward_message(role,text,scope) VALUES('user',?,-1)").run('雾灯集市之前由 Grok Bot 负责');
 let e=f.engine(),step=()=>e.rebuildProjectHistory(title,[ref],save,1);
 assert.equal((await step()).enabled,false);assert.equal(received.length,0);
 e.enable(true);let r=await step();assert.equal(r.scanned,1);assert.equal(r.pending,2);
 assert.equal(received[0].value,'Codex');assert.ok(e.projectHistoryVisible(received[0].evidence));
 e.stop();e=f.engine();r=await step();assert.equal(r.complete,1);assert.equal(received.filter(x=>x.value==='Codex').length,1);
 r=await step();assert.equal(r.pending,0);assert.equal(r.complete,2);assert.equal(r.partial,0);
 assert.ok(received.some(c=>c.effectiveAt===Date.parse(time)&&c.value.includes('大厅')));
 assert.ok(received.some(c=>c.effectiveAt===null&&c.evidence.kind==='workspace'&&c.relation==='previous'&&e.projectHistoryVisible(c.evidence)));
 assert.ok(!received.some(c=>c.evidence.quote.includes('不属实')||c.evidence.quote.includes('无关')));
 assert.equal((await step()).scanned,0);
 f.write([{...f.make(121,'雾灯集市已完成存档迁移'),time:'2026-01-02T00:00:00Z'}]);assert.ok(!e.projectHistoryVisible(received[0].evidence));
 while((await step()).pending){};assert.ok(received.some(c=>c.value.includes('存档迁移')));assert.ok(e.projectHistoryVisible(received[0].evidence));
 f.ws.prepare('INSERT OR REPLACE INTO workspace_meta VALUES(?,?)').run(sourceConsentGenerationKey('dsh'),'a-new-source');e.wake();
 assert.equal((await step()).eligible,1);assert.ok(!e.projectHistoryVisible(received[0].evidence));
 e.enable(false);assert.ok(received.every(c=>!e.projectHistoryVisible(c.evidence)));
});
