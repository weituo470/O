import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,readFileSync,existsSync,rmSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {sourceConsentGenerationKey} from '../dist/desktop/main/sources/permissions.mjs';
import {OpenLoopService,openLoopQuestion} from '../dist/desktop/main/open-loop-service.mjs';
import {prepareOpenLoopSource,readOpenLoopTurns} from '../dist/desktop/main/open-loop-sources.mjs';

const ms=Date.parse('2026-01-02T10:00:00Z'),iso=n=>new Date(ms+n).toISOString();
const id=n=>'00000000-0000-7000-8000-'+String(n).padStart(12,'0');
const tell='帮我修复导出按钮（PRIVATE-REQUEST）。',answer='已修复导出按钮的错误。请在桌面验证结果。PRIVATE-EVIDENCE';
const event=(type,payload,n=0)=>({type:'event_msg',timestamp:iso(n),payload:{type,...payload}});
const codex=(sid)=>[{type:'session_meta',payload:{id:sid,source:'cli'}},event('user_message',{message:tell}),event('task_complete',{last_agent_message:answer},10)];
const user=(text,n=0)=>({type:'user/message',time:ms+n,data:{role:'user',source:{kind:'user'},content:[{type:'text',text}]}});
const dsh=(sid)=>[{type:'session',version:4,id:'session-'+sid},user(tell),{type:'assistant/message',time:ms+2,data:{turn:1,message:{role:'assistant',source:{kind:'model'},content:[{type:'text',text:answer}]}}},{type:'turn/end',time:ms+10,data:{turn:1,reason:{kind:'completed'}}}];
const lines=rows=>rows.map(r=>JSON.stringify(r)).join('\n')+'\n';
function fixture(t){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'o-open-loop-service-test-')),desktop=join(dir,'desktop'),file=join(dir,'o.sqlite');
  mkdirSync(join(desktop,'未完成'),{recursive:true});
  let db=openWorkspace(file),service;
  const src=[],logs=[],calls={prepare:[],read:[]};let hook;
  const svc=()=>new OpenLoopService({db,desktop,sources:()=>src,prepare:async(s,a)=>{calls.prepare.push(s.provider);return prepareOpenLoopSource(s,a);},read:async(i,s,a)=>{calls.read.push([s.provider,s.nativeId]);if(hook)await hook();return readOpenLoopTurns(i,s,a);}});
  service=svc();
  t.after(()=>{service.stop();db.close();rmSync(dir,{recursive:true,force:true});});
  function source(provider){
    const root=join(dir,'source-'+provider);mkdirSync(root);const s={provider,profile:'test',root};src.push(s);
    db.prepare('INSERT INTO index_source(provider,configured_profile,active_profile,status,scope,last_scan,files,issues,enabled) VALUES(?,?,?,\'ready\',\'local-log-files\',1,\'{}\',\'[]\',1)').run(provider,'test','test');
    return s;
  }
  function index(s,n,ts=n){
    const sid=id(n);db.prepare('INSERT INTO session_directory(origin,configured_profile,profile,native_id,title,updated_at,archived,last_seen,visibility) VALUES(?,?,?, ?,?,?,0,1,\'local-log\')').run(s.provider,s.profile,s.profile,sid,'合成会话 '+n,iso(ts));
    const path=join(s.root,'sessions',s.provider==='dsh'?'repo/session-'+sid+'/session.v4.jsonl':'2026/01/02/rollout-2026-01-02T10-00-00-'+sid+'.jsonl');
    mkdirSync(dirname(path),{recursive:true});writeFileSync(path,lines(s.provider==='dsh'?dsh(sid):codex(sid)));
    const item={sid,path,n,s};logs.push(item);return item;
  }
  function add(log,r,when){
    appendFileSync(log.path,lines([r]));db.prepare('UPDATE session_directory SET updated_at=? WHERE origin=? AND native_id=?').run(iso(when),log.s.provider,log.sid);
  }
  return {get db(){return db;},get service(){return service;},logs,calls,desktop,source,index,add,setHook(fn){hook=fn;},restart(){service.stop();db.close();db=openWorkspace(file);service=svc();return service;}};
}
test('explicit grant then real logs to visible candidates and directory; metadata sources and body/private text never appear as new grants or in projection store',async t=>{
 const f=fixture(t),c=f.source('codex'),d=f.source('dsh');f.source('antigravity');f.index(c,1);f.index(d,2);const s=f.service;
 assert.equal(s.status().enabled,false);await s.tick();assert.deepEqual(f.calls.prepare,[]);assert.deepEqual(f.calls.read,[]);assert.equal(existsSync(s.status().folder),false);
 const init=s.enable();assert.equal(init.enabled,true);assert.equal(init.total,0);assert.equal(init.sources.filter(v=>v.authorized).length,2);
 await s.tick(8,true);const st=s.status();assert.equal(st.total,2);assert.ok(st.sources.filter(x=>x.authorized).every(x=>x.checked===1&&x.pending===0));
 assert.equal(st.sources.find(x=>x.provider==='antigravity').supported,false);assert.ok(!f.calls.prepare.includes('antigravity'));
 assert.deepEqual(Object.keys(st.rows[0]).sort(),['at','extent','id','kind','label','provider','title']);
 const row=st.rows.find(r=>r.provider==='dsh');assert.deepEqual(s.find(row.id),{provider:'dsh',profile:'test',nativeId:id(2)});assert.equal(s.find('missing'),null);
 const markdown=readFileSync(st.folder,'utf8');assert.match(markdown,/合成会话/);assert.doesNotMatch(markdown,/PRIVATE-|00000000-0000/);
 for(const table of ['o_loop_scan','o_loop_entry','o_loop_decision'])assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM '+table).all()),/PRIVATE-|请在桌面验证/);
 const n=f.calls.read.length;await s.tick(8,true);assert.equal(f.calls.read.length,n,'unchanged logs reuse checkpoints');
});
test('native response resolves correct item only; unrelated activity is not acceptance; manual done/dismiss persist through restart and provenance never mutated',async t=>{
 const f=fixture(t),c=f.source('codex'),one=f.index(c,1),two=f.index(c,2),three=f.index(c,3);f.service.enable();await f.service.tick();
 const rowFor=(n)=>f.service.status().rows.find(r=>r.title==='合成会话 '+n);
 const before=readFileSync(two.path,'utf8');const twoId=rowFor(2).id,threeId=rowFor(3).id;
 assert.equal(f.service.review(twoId,'dismissed').total,2);assert.equal(f.service.review(threeId,'done').total,1);
 assert.equal(f.service.find(twoId),null);assert.throws(()=>f.service.review(twoId,'done'));assert.equal(readFileSync(two.path,'utf8'),before);
 f.add(one,event('user_message',{message:'今天天气怎么样？'},12),20);
 assert.equal(f.service.status().total,0,'stale candidate hidden before refresh');
 await f.service.tick(8,true);assert.ok(rowFor(1));assert.equal(f.service.status().total,1);
 const restarted=f.restart();await restarted.tick(8,true);assert.equal(restarted.status().total,1);assert.equal(restarted.find(twoId),null);
 f.add(one,event('user_message',{message:'导出按钮实测正常'},22),24);await restarted.tick(8,true);
 assert.equal(restarted.status().total,0);assert.doesNotMatch(readFileSync(restarted.status().folder,'utf8'),/合成会话 [123]/);
});
test('batch fairness across sources, database reopen resumes, granting a later source is explicit; generation change invalidates old rows/consent',async t=>{
 const f=fixture(t),c=f.source('codex'),s=f.service;for(let n=1;n<=12;n++)f.index(c,n);s.enable();
 const d=f.source('dsh');for(let n=21;n<=25;n++)f.index(d,n);await s.tick(2);
 assert.deepEqual(f.calls.read.map(x=>x[0]),['codex','codex']);assert.equal(s.status().sources.find(x=>x.provider==='dsh').authorized,false);
 s.enable();await s.tick(2);assert.deepEqual(f.calls.read.slice(-2).map(x=>x[0]),['codex','dsh']);
 const r=f.restart();for(let i=0;i<8;i++)await r.tick(2);assert.equal(r.status().total,17);assert.equal(f.calls.read.length,17);
 const row=r.status().rows.find(x=>x.provider==='codex');f.db.prepare('INSERT OR REPLACE INTO workspace_meta VALUES(?,?)').run(sourceConsentGenerationKey('codex'),'replacement');
 const prior=f.calls.read.length;assert.equal(r.find(row.id),null);await r.tick(8,true);assert.equal(f.calls.read.length,prior);
 assert.equal(r.status().sources.find(x=>x.provider==='codex').authorized,false);assert.equal(r.status().total,5);assert.doesNotMatch(readFileSync(r.status().folder,'utf8'),/合成会话 12\s/);
 r.enable();await r.tick(1);assert.equal(r.status().total,6);
});
test('revocation in flight discards reply; forgotten source rows purge on refresh; broken logs remain partial not checked',async t=>{
 const f=fixture(t),c=f.source('codex'),one=f.index(c,1),two=f.index(c,2);
 let entered,release;const ready=new Promise(ok=>{entered=ok;}),gate=new Promise(ok=>{release=ok;});
 f.setHook(async()=>{entered();await gate;});const s=f.service;s.enable();const work=s.tick();await ready;
 assert.equal(s.status().running,true);s.pause();release();await work;f.setHook(null);
 assert.equal(s.status().total,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM o_loop_entry').get().n,0);assert.equal(s.status().running,false);
 appendFileSync(two.path,'{"half":');s.enable();await s.tick(8,true);const st=s.status();assert.equal(st.total,1);
 assert.deepEqual(st.sources.map(r=>[r.checked,r.partial,r.pending]),[[1,1,0]]);
 f.db.prepare('DELETE FROM session_directory WHERE native_id=?').run(one.sid);assert.equal(s.status().total,0);
 await s.tick();assert.equal(f.db.prepare('SELECT COUNT(*) n FROM o_loop_scan WHERE n=?').get(one.sid).n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM o_loop_entry').get().n,0);
});
test('global steward question routes pending-work intents and leaves regular conversation alone',()=>{
 for(const phrase of ['有哪些未完成的任务？','我还没有闭合的事有哪些？','帮我整理一下未完成的事情','查看未完成','检查一下全部会话还有哪些没收口的','有哪些等我验收的事情？'])assert.equal(openLoopQuestion(phrase),true,phrase);
 for(const phrase of ['帮我写一篇日记','请把未完成文件夹发送到云端','这个按钮怎么设计？'])assert.equal(openLoopQuestion(phrase),false,phrase);
});
test('trusted tail can surface new work without promoting a historical session to fully checked; older policy results trigger rescan',async t=>{
 const f=fixture(t),c=f.source('codex'); f.index(c,1);
 const loops=new OpenLoopService({db:f.db,desktop:f.desktop,sources:()=>[c],read:async()=>({coverage:'suffix',reason:'',turns:[
  {id:'new-request',role:'user',text:tell,at:ms},{id:'new-delivery',role:'assistant',text:answer,at:ms+1200}
 ]})});
 try{
  loops.enable();await loops.tick();let st=loops.status();assert.equal(st.rows[0].extent,'tail');assert.equal(st.total,1);
  assert.equal(loops.count(),1);assert.equal(st.sources[0].checked,0);assert.equal(st.sources[0].tail,1);assert.equal(st.sources[0].partial,1);assert.equal(st.sources[0].pending,0);
  f.db.prepare("UPDATE o_loop_scan SET ver='v1-old'").run();assert.equal(loops.count(),0);assert.equal(loops.status().sources[0].pending,1);
  await loops.tick();st=loops.status();assert.equal(st.total,1);assert.equal(st.sources[0].pending,0);
  loops.review(st.rows[0].id,'done');assert.equal(loops.count(),0);
 }finally{loops.stop();}
});
