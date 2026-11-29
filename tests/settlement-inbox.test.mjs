import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {SettlementInbox} from '../dist/desktop/main/settlement-inbox.mjs';
import {TaskSettlementStore} from '../dist/desktop/main/task-settlement.mjs';

const card=(revision=0,id='task-A')=>[
  '【ALL 任务结算卡 v1 · '+id+'】','1. 时间：开工未回报；首交未回报；耗时未回报','2. 自评分：87/100｜有隔离验收',
  '3. 消耗 token：未回报','4. 结果与证据：fixture-only 单元验证通过。','5. 人类评分：待你评分','6. 状态与返工：已交付待验收｜'+revision,
].join('\n');
const envelope=(text=card(),session_id='local.session-1')=>({v:1,session_id,card:text});
function put(dir,obj= envelope(),name=randomUUID()+'.json'){const path=join(dir,name);writeFileSync(path,typeof obj==='string'?obj:JSON.stringify(obj));return path;}
function fixture(t){
  const home=mkdtempSync(join(tmpdir(),'all-inbox-test-')),base=join(home,'inbox');
  let db,store,inbox;
  function open(){db=new DatabaseSync(join(home,'receipt.sqlite'));store=new TaskSettlementStore(db);inbox=new SettlementInbox(db,store,base);}
  function close(){inbox?.close();db?.close();}
  open();t.after(()=>{close();rmSync(home,{recursive:true,force:true});});
  return {home,base,get db(){return db;},get store(){return store;},get inbox(){return inbox;},restart(){close();open();},
    enable(p='grokbot'){inbox.setEnabled(p,true);return inbox.status().find(s=>s.provider===p).path;},state(p='grokbot'){return inbox.status().find(s=>s.provider===p);}};
}
test('off by default; real file -> scoped task + pending human rating, restart and repeated deliveries are idempotent',async t=>{
  const f=fixture(t);assert.equal(existsSync(f.base),false);assert.ok(f.inbox.status().every(x=>!x.enabled));assert.throws(()=>f.enable('../elsewhere'));
  const a=f.enable(),b=f.enable('claude'),id=randomUUID()+'.json';
  put(a,envelope(card().replaceAll('\n','\r\n')+'\r\n'),id);
  put(b,envelope(card().replace('待你评分','默认同自评分')),id);
  f.restart();await f.inbox.drain();
  const rows=f.store.list();assert.equal(rows.length,2);assert.deepEqual(new Set(rows.map(r=>r.provider)),new Set(['grokbot','claude']));
  const g=rows.find(r=>r.provider==='grokbot');assert.equal(g.profile,'agent-inbox:v1');assert.equal(g.humanScore,null);assert.equal(f.state().received,1);
  f.store.rate(g.id,63,'rework',1);put(a,envelope(),id);put(a,envelope());await f.inbox.drain();assert.equal(f.state().received,1);
  assert.equal(f.store.get(g.id).humanScore,63);
  put(a,envelope(card().replace('待你评分','默认同自评分')));await f.inbox.drain();
  assert.equal(f.state().rejected,0);assert.equal(f.state().received,1);assert.equal(f.store.get(g.id).humanScore,63);
  put(a,envelope(card(1)));await f.inbox.drain();assert.equal(f.store.count(),2);
  assert.equal(f.state().received,2);assert.equal(f.store.get(g.id).humanScore,null);assert.equal(f.store.history(g.id)[1].humanScore,63);
  f.restart();await f.inbox.drain();assert.equal(f.state().received,2);assert.equal(f.state().rejected,0);
});
test('strict producer protocol; never imports chatter, a fake user rating, a foreign origin or unsafe content',async t=>{
  const f=fixture(t),dir=f.enable();
  const invalid=[envelope('私密对话\n'+card()),envelope(card().replace('待你评分','85')),envelope(card(),'../../tokens'),
    {...envelope(),provider:'codex'},{...envelope(),humanScore:100},{...envelope(),v:2},'broken','x'.repeat(16*1024+1),
    envelope(card().replace('fixture-only','sk-0123456789abcdefghijklmnop'))];
  invalid.forEach(x=>put(dir,x));put(dir,envelope(),'human-notes.json');put(dir,envelope(),'stage.tmp');
  await f.inbox.drain();assert.equal(f.store.count(),0);assert.equal(f.state().rejected,invalid.length);
  assert.match(f.state().lastError,/隔离/);assert.ok(existsSync(join(dir,'human-notes.json')));assert.ok(existsSync(join(dir,'stage.tmp')));
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM all_task_inbox_receipt').all()),/私密对话|sk-012345|humanScore| fixture-only/);
  await f.inbox.drain();assert.equal(f.state().rejected,invalid.length);
});
test('changed delivery cannot overwrite existing revision; distinct sessions get distinct tickets',async t=>{
  const f=fixture(t),dir=f.enable();put(dir);await f.inbox.drain();const first=f.store.list()[0];f.store.rate(first.id,91);
  put(dir,envelope(card().replace('87/100','100/100')));put(dir,envelope(card(),'other.session'));await f.inbox.drain();
  assert.equal(f.state().rejected,1);assert.equal(f.state().received,2);assert.equal(f.store.count(),2);assert.equal(f.store.get(first.id).selfScore,87);assert.equal(f.store.get(first.id).humanScore,91);
});
test('generic agents must use distinct tool namespaces; replayed transport ids cannot shift cards between sessions',async t=>{
  const f=fixture(t),dir=f.enable('other'),id=randomUUID()+'.json';
  put(dir,envelope(card(),'session-a'));await f.inbox.drain();assert.match(f.state('other').lastError,/工具标识/);
  put(dir,envelope(card(),'my-bot:session-a'),id);await f.inbox.drain();assert.equal(f.store.count(),1);
  for(let i=0;i<2;i++){put(dir,envelope(card(),'second-bot:session-a'),id);await f.inbox.drain();}
  assert.equal(f.state('other').rejected,2);assert.equal(f.store.count(),1);assert.equal(f.store.list()[0].nativeId,'my-bot:session-a');
  put(dir,envelope(card(),'second-bot:session-a'));await f.inbox.drain();assert.equal(f.store.count(),2);
});
test('transient sqlite failure: keep original on disk, retry after restart, only one receipt',async t=>{
  const f=fixture(t),dir=f.enable(),p=put(dir);
  f.db.exec("CREATE TRIGGER temporary_failure BEFORE INSERT ON all_task_inbox_receipt BEGIN SELECT RAISE(ABORT,'temporary'); END;");
  await f.inbox.drain();assert.ok(existsSync(p));assert.match(f.state().lastError,/重试/);assert.equal(f.store.count(),0);
  f.db.exec('DROP TRIGGER temporary_failure');f.restart();await f.inbox.drain();assert.equal(existsSync(p),false);
  assert.equal(f.state().received,1);assert.equal(f.state().lastError,null);assert.equal(f.store.count(),1);
});
test('a temporarily unavailable item does not block other healthy tasks in the same inbox',async t=>{
  const f=fixture(t),dir=f.enable(),id=randomUUID(),p=put(dir,envelope(card(0,'blocked')),id+'.json');
  f.db.exec("CREATE TRIGGER one_failure BEFORE INSERT ON all_task_inbox_receipt WHEN NEW.event='"+id+"' BEGIN SELECT RAISE(ABORT,'temporary'); END;");
  put(dir,envelope(card(0,'healthy')));await f.inbox.drain();assert.equal(f.store.count(),1);assert.equal(f.store.list()[0].taskKey,'healthy');assert.ok(existsSync(p));
  f.db.exec('DROP TRIGGER one_failure');await f.inbox.drain();assert.equal(f.store.count(),2);assert.equal(f.state().received,2);
});
test('disable revokes previous queue and path; re-enable will not read files left in the retired generation',async t=>{
  const f=fixture(t),old=f.enable();put(old);f.inbox.setEnabled('grokbot',false);
  await f.inbox.drain();assert.equal(f.store.count(),0);assert.equal(f.state().enabled,false);f.restart();
  const next=f.enable();assert.notEqual(next,old);mkdirSync(old,{recursive:true});put(old);await f.inbox.drain();assert.equal(f.store.count(),0);
  put(next);await f.inbox.drain();assert.equal(f.store.count(),1);
});
test('reject substituted enrollment directories; links do not read or remove foreign documents',async t=>{
  const f=fixture(t),dir=f.enable(),moved=dir+'.previous';renameSync(dir,moved);mkdirSync(dir);put(dir);
  await f.inbox.drain();assert.match(f.state().lastError,/替换/);assert.equal(f.store.count(),0);
  const dir2=f.enable('claude'),foreign=join(f.home,'private.txt');writeFileSync(foreign,JSON.stringify(envelope()));
  linkSync(foreign,join(dir2,randomUUID()+'.json'));const foreignDir=join(f.home,'some-other-folder');mkdirSync(foreignDir);
  symlinkSync(foreignDir,join(dir2,randomUUID()+'.json'),process.platform==='win32'?'junction':'dir');
  await f.inbox.drain();assert.equal(f.state('claude').rejected,2);assert.equal(f.store.count(),0);assert.equal(readFileSync(foreign,'utf8'),JSON.stringify(envelope()));
  assert.equal(existsSync(foreignDir),true);await f.inbox.drain();assert.equal(f.state('claude').rejected,2);
});
test('bounded incremental directory scan does not permanently hide queued cards behind other file names',async t=>{
  const f=fixture(t),dir=f.enable();
  for(let i=0;i<165;i++)writeFileSync(join(dir,'a-note-'+i),'not a task card');
  for(let i=0;i<21;i++)put(dir,envelope(card(0,'task-'+i)));
  await f.inbox.drain();assert.ok(f.store.count()<=12);
  for(let i=0;i<20;i++)await f.inbox.drain();
  assert.equal(f.state().received,21);assert.equal(f.state().rejected,0);
});
test('close interlocks with future drains and enrollment; a subsequent process can resume the queue',async t=>{
  const f=fixture(t),dir=f.enable(),p=put(dir);f.inbox.close();await f.inbox.drain();assert.ok(existsSync(p));assert.throws(()=>f.enable('claude'),/关闭/);
  f.restart();await f.inbox.drain();assert.equal(f.store.count(),1);assert.equal(existsSync(p),false);
});
test('actual offline sender process -> on-disk queue -> restarted ALL store -> blind human rating survives a resend',async t=>{
  const f=fixture(t),dir=f.enable('claude'),script=fileURLToPath(new URL('../integrations/settlement-bridge/server.cjs',import.meta.url));
  const send=()=>{
    const run=spawnSync(process.execPath,[script,'--inbox',dir,'--submit'],{
      input:JSON.stringify({session_id:'offline-chat-11',card:card()}),encoding:'utf8',timeout:10000,windowsHide:true,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},
    });
    assert.equal(run.status,0,run.stderr);const ack=JSON.parse(run.stdout);assert.equal(ack.status,'queued');return ack;
  };
  f.inbox.close();const ack=send();assert.ok(existsSync(join(dir,ack.event_id+'.json')));assert.equal(f.store.count(),0);
  f.restart();await f.inbox.drain();const row=f.store.list()[0];
  assert.equal(row.selfScore,87);assert.equal(row.humanScore,null);assert.equal(row.nativeId,'offline-chat-11');assert.equal(row.provider,'claude');
  f.store.rate(row.id,78);const another=send();assert.notEqual(another.event_id,ack.event_id);await f.inbox.drain();
  assert.equal(f.state('claude').received,1);assert.equal(f.store.get(row.id).humanScore,78);
  f.inbox.setEnabled('claude',false);
  const disabled=spawnSync(process.execPath,[script,'--inbox',dir,'--submit'],{input:'{}',encoding:'utf8',timeout:10000,windowsHide:true,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});
  assert.notEqual(disabled.status,0);assert.equal(existsSync(dir),false);
});
