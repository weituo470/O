import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,appendFileSync,linkSync} from 'node:fs';
import {join,dirname,relative,isAbsolute,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {zstdCompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {TaskSettlementStore} from '../dist/desktop/main/task-settlement.mjs';
import {SettlementCollector} from '../dist/desktop/main/settlement-collector.mjs';
const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',otherId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const card=(key,summary='交付并测试完成')=>'【ALL 任务结算卡 v1 · '+key+'】\n1. 时间：开工未回报；首交 14:00；耗时未回报\n2. 自评分：88/100｜已验证真实界面\n3. 消耗 token：未回报\n4. 结果与证据：'+summary+'\n5. 人类评分：待你评分\n6. 状态与返工：已交付待验收｜0';
const lines=(...rows)=>rows.map(r=>JSON.stringify(r)).join('\n')+'\n';
const t0=Date.parse('2026-11-27T02:00:00.000Z');
const cHeader=(id,extras)=>({type:'session_meta',payload:{id,source:'cli',...extras}});
const ce=(txt,delta=50,phase='final_answer',role='assistant')=>({type:'response_item',timestamp:new Date(t0+delta).toISOString(),payload:{type:'message',role,phase,content:[{type:'output_text',text:txt}]}});
const complete=(txt)=>({type:'event_msg',timestamp:new Date(t0+70).toISOString(),payload:{type:'task_complete',last_agent_message:txt}});
const cn=id=>'rollout-2026-11-27T10-00-00-'+id+'.jsonl';
function fixture(t,provider,separate=false){
 const base=mkdtempSync(join(realpathSync(tmpdir()),'all-settle-scan-')),root=join(base,'source');mkdirSync(root);
 const db=openWorkspace(join(base,'workspace.sqlite')),local=separate?new DatabaseSync(':memory:'):db,store=new TaskSettlementStore(local);
 let s=[{provider,profile:'profile-a',root}],clock=t0;
 const getSources=()=>s;
 const collector=new SettlementCollector(db,store,getSources,()=>clock,local);
 db.prepare('INSERT INTO index_source (provider,configured_profile,active_profile,status,scope,last_scan,files,issues,enabled) VALUES (?,?,?,?,?,1,?,?,1)')
   .run(provider,'profile-a','profile-a','ready','local-log-files','{}','[]');
 const index=(sid,when=t0+300)=>db.prepare('INSERT INTO session_directory (origin,profile,native_id,configured_profile,updated_at,archived,last_seen,visibility) VALUES (?,?,?,?,?,0,1,?)')
    .run(provider,'profile-a',sid,'profile-a',new Date(when).toISOString(),'local-log');
 index(id);
 function put(f,b){const p=join(root,'sessions',f);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,b);return p;}
 t.after(()=>{collector.stop();if(local!==db&&local.isOpen)local.close();if(db.isOpen)db.close();const rel=relative(realpathSync(tmpdir()),base);assert.ok(!isAbsolute(rel)&&!rel.includes(sep)&&/^all-settle-scan-[a-z0-9]+$/i.test(rel));rmSync(base,{recursive:true,force:true});});
 return {collector,store,db,local,put,base,root,index,getSources,swap:x=>{s=x;},advance:t=>{clock=t;}};
}
test('metadata permission does not grant card scanning; capture native final only after consent, deduplicate changed files, do not persist non-card text',async t=>{
 const f=fixture(t,'codex'),text='PRIVATE-CHAT-NOT-PERSISTED\n'+card('first');
 const path=f.put(join('2026','11','27',cn(id)),lines(cHeader(id),ce(card('early'),-1),ce(card('forged-user'),50,'final_answer','user'),
   ce(card('progress'),50,'commentary'),ce('~~~\n'+card('quoted')),ce(text),complete(text)));
 assert.equal((await f.collector.refresh()).captured,0);assert.equal(f.store.count(),0);
 f.collector.setEnabled('codex',true);
 assert.equal((await f.collector.refresh()).captured,1);assert.equal(f.store.list()[0].taskKey,'first');
 assert.equal((await f.collector.refresh()).captured,0);assert.equal(f.db.prepare('SELECT count(*) n FROM settlement_scan_seen').get().n,1);
 appendFileSync(path,lines(ce(card('second'),90)));assert.equal((await f.collector.refresh()).captured,1);assert.equal(f.store.count(),2);
 const dump=JSON.stringify(f.db.prepare('SELECT * FROM all_task_delivery').all());assert.ok(!dump.includes('PRIVATE-CHAT'));
 f.collector.setEnabled('codex',false);appendFileSync(path,lines(ce(card('off'),101)));
 assert.equal((await f.collector.refresh()).captured,0);
 f.advance(t0+130);f.collector.setEnabled('codex',true);assert.equal((await f.collector.refresh()).captured,0);assert.equal(f.store.count(),2);
});
test('Codex: structured trailing citations do not hide a default-scored card; other text is never stripped or stored',async t=>{
 const f=fixture(t,'codex'),footer=['<oai-mem-citation>','<citation_entries>','MEMORY.md:3-6|note=[private sample note]','</citation_entries>','<rollout_ids>',id,'</rollout_ids>','</oai-mem-citation>'].join('\n');
 const c=key=>card(key).replace('待你评分','默认同自评分'),good=c('citation-ok')+'\n'+footer;
 f.put(cn(id),lines(cHeader(id),ce(good),complete(good),ce(c('followed')+'\n'+footer+'\nordinary trailing content'),
    ce(c('malformed')+'\n'+footer.replace('MEMORY.md:3-6|note=[private sample note]','not a citation')),ce(c('extra')+'\ncomment\n'+footer)));
 f.collector.setEnabled('codex',true);await f.collector.refresh();
 assert.deepEqual(f.store.list().map(x=>[x.taskKey,x.selfScore,x.humanScore]),[['citation-ok',88,null]]);
 assert.ok(!JSON.stringify(f.local.prepare('SELECT * FROM all_task_delivery').all()).includes('private sample note'));
});
test('DSH v4 concatenated compressed frames: only last committed model message of successfully closed root turn; no chunks, tools, reasoning or aborted turns',async t=>{
 const f=fixture(t,'dsh');
 const msg=(turn,content,kind='model')=>({type:'assistant/message',time:t0+50,data:{turn,message:{role:'assistant',source:{kind},content}}});
 const end=(turn,kind='completed')=>({type:'turn/end',time:t0+100,data:{turn,reason:{kind}}});
 const str=text=>[{type:'text',text}];
 const f1=zstdCompressSync(Buffer.from(lines({type:'session',version:4,id:'session-'+id},msg(1,str(card('failed'))),end(1,'aborted'),
   msg(2,str(card('intermediate'))),msg(2,str('another final')),end(2))));
 const f2=zstdCompressSync(Buffer.from(lines(msg(3,[{type:'reasoning',text:card('reasoning')},...str(card('done'))]),end(3),msg(4,str(card('untrusted')),'plugin'),end(4))));
 f.put(join('work','session-'+id,'session.v4.jsonl.zstd'),Buffer.concat([f1,f2]));f.collector.setEnabled('dsh',true);
 assert.equal((await f.collector.refresh()).captured,1);assert.equal(f.store.list()[0].taskKey,'done');
});
test('revocation cancels in-flight collection, root switch cannot inherit grants, stale/unindexed/forked/linked logs are not accepted',async t=>{
 const f=fixture(t,'codex');
 const tracked=f.put(cn(id),lines(cHeader(id,{forked_from_id:'elsewhere'}),ce(card('child'))));
 f.put(cn(otherId),lines(cHeader(otherId),ce(card('unindexed'))));f.collector.setEnabled('codex',true);
 assert.equal((await f.collector.refresh()).captured,0);
 writeFileSync(tracked,lines(cHeader(id),ce(card('next'))));
 const pending=f.collector.refresh();f.collector.setEnabled('codex',false);await pending;assert.equal(f.store.count(),0);
 f.collector.setEnabled('codex',true);f.db.prepare('UPDATE session_directory SET last_seen=0').run();
 assert.equal((await f.collector.refresh()).captured,0);
 f.db.prepare('UPDATE session_directory SET last_seen=1').run();
 linkSync(tracked,join(f.base,'external'));assert.equal((await f.collector.refresh()).captured,0);
 f.swap([{provider:'codex',profile:'profile-a',root:f.base}]);assert.equal(f.collector.status().find(x=>x.provider==='codex').enabled,false);
 f.swap([]);assert.throws(()=>f.collector.setEnabled('dsh',true));assert.throws(()=>f.collector.setEnabled('claude',true));
});
test('consent and file cursors stay out of the backed-up workspace; quitting prevents in-flight access to closed SQLite handles',async t=>{
 const f=fixture(t,'codex',true),path=f.put(cn(id),lines(cHeader(id),ce(card('private'))));
 f.collector.setEnabled('codex',true);assert.equal((await f.collector.refresh()).captured,1);
 const count=(db)=>db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name IN('settlement_consent','settlement_scan_seen','all_task_ticket')").get().n;
 assert.equal(count(f.db),0);assert.equal(count(f.local),3);
 appendFileSync(path,lines(ce(card('later'))));const pending=f.collector.refresh();f.collector.stop();f.db.close();f.local.close();
 assert.equal((await pending).captured,0);
});
test('Desktop 0.171 app-server UUIDv7/root/vscode account-scoped rollout requires separately explicit ALL-local-accounts scope; a changed scope starts fresh and cannot grant internal threads',async t=>{
 const f=fixture(t,'codex',true),hex=t0.toString(16).padStart(12,'0'),uid=hex.slice(0,8)+'-'+hex.slice(8)+'-7a12-bddb-abcdef123456';
 f.db.prepare('DELETE FROM session_directory').run();f.index(uid);
 const meta={source:'vscode',originator:'Codex Desktop',thread_source:'user',session_id:uid,account_scoped:true,creator_user_id:'private-creator',creator_account_id:'private-account'};
 const file=f.put(join('2026','11','27',cn(uid)+'.zstd'),zstdCompressSync(Buffer.from(lines(cHeader(uid,meta),ce(card('scope0'),50)))));
 assert.equal(f.collector.setEnabled('codex',true).find(r=>r.provider==='codex').includeAccountScoped,false);
 assert.deepEqual(await f.collector.refresh(),{captured:0,skipped:1});assert.deepEqual(await f.collector.refresh(),{captured:0,skipped:1});
 f.advance(t0+110);assert.ok(f.collector.setEnabled('codex',true,{includeAccountScoped:true}).find(x=>x.provider==='codex').includeAccountScoped);
 const token=()=>f.local.prepare('SELECT token,since FROM settlement_consent').get();
 const first=token();f.advance(t0+120);f.collector.setEnabled('codex',true,{includeAccountScoped:true});assert.deepEqual(token(),first);
 assert.equal((await f.collector.refresh()).captured,0); // no retroactive import on a wider scope
 appendFileSync(file,zstdCompressSync(Buffer.from(lines(ce(card('scope1'),150)))));assert.equal((await f.collector.refresh()).captured,1);
 assert.equal(f.store.list()[0].nativeId,uid);assert.equal(f.store.list()[0].taskKey,'scope1');
 writeFileSync(file,zstdCompressSync(Buffer.from(lines(cHeader(uid,{...meta,thread_source:'guardian_review'}),ce(card('not-a-user-thread'),150)))));
 assert.deepEqual(await f.collector.refresh(),{captured:0,skipped:1});
 f.advance(t0+160);f.collector.setEnabled('codex',true);assert.notEqual(token().token,first.token);assert.equal(token().since,t0+160);
 assert.throws(()=>f.collector.setEnabled('dsh',true,{includeAccountScoped:true}));
});
test('conflicting deliveries with reused native task and rework number are skipped and do not overwrite the first result',async t=>{
 const f=fixture(t,'codex');
 f.put(cn(id),lines(cHeader(id),ce(card('same','first'),10),ce(card('same','second'),20)));
 f.collector.setEnabled('codex',true);assert.deepEqual(await f.collector.refresh(),{captured:1,skipped:1});
 assert.equal(f.store.list()[0].result,'first');assert.deepEqual(await f.collector.refresh(),{captured:0,skipped:1});
});
