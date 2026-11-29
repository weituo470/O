import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Delegations, dispatchArgs,dispatchEvent} from '../dist/desktop/main/delegation.mjs';
import {dispatchIntent} from '../dist/desktop/shared/delegation.js';

const thread='b2809461-ec3c-427f-a8e2-df5afb949416',dir='C:\\Fixture\\Project';
const defer=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve};};
function fixture(demo=false){
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
 const calls=[],clipboard=[],opens=[],completion=defer();let yes=true,status=null;
 const ports={pick:async()=>dir,directory:async v=>v===dir?dir:null,confirm:async()=>yes,copy:v=>clipboard.push(v),
  open:async id=>{opens.push(id);return {outcome:'requested',reason:'desktop_requested',fallback:null}},
  async run(...params){calls.push(params.slice(0,2));status=params[2];await completion.promise;}};
 const api=new Delegations(db,demo,ports);
 return {db,api,ports,calls,clipboard,opens,completion,thread:id=>status(id),allow:v=>{yes=v;}};
}
test('local invocation is an editable draft; ordinary questions never parse as instructions',()=>{
 assert.deepEqual(dispatchIntent('给 Codex 开个新会话：检查 README'),{target:'codex',text:'检查 README'});
 assert.deepEqual(dispatchIntent('/派单 Claude 桌面版：梳理议程'),{target:'claude',text:'梳理议程'});
 assert.equal(dispatchIntent('你能帮我联系 Codex 吗？'),null);
 assert.equal(dispatchIntent('给无关工具：说明'),null);
 assert.ok(!dispatchArgs.includes('--ephemeral')&&!dispatchArgs.includes('--trust')&&!dispatchArgs.some(x=>x.startsWith('--dangerously')));
 assert.equal(dispatchArgs[dispatchArgs.indexOf('--sandbox')+1],'read-only');
 assert.equal(dispatchArgs.at(-1),'-');
 assert.deepEqual(dispatchEvent(JSON.stringify({type:'thread.started',thread_id:thread})),{threadId:thread});
 assert.equal(dispatchEvent(JSON.stringify({type:'thread.started',thread_id:'invalid'})),null);
 assert.equal(dispatchEvent(JSON.stringify({type:'item.completed',item:{text:thread}})),null);
 assert.deepEqual(dispatchEvent('{"type":"turn.failed"}'),{failed:true});
});
test('writes no job on cancel; confirmation binds one folder token to one window and starts exactly one new session',async t=>{
 const f=fixture(); t.after(()=>{f.api.close();f.db.close()});
 const a=await f.api.execute({op:'choose-folder'},1);
 await assert.rejects(f.api.execute({op:'start',folderToken:a.token,text:'contents'},2),/过期/);
 f.allow(false);const declined=await f.api.execute({op:'start',folderToken:a.token,text:'contents'},1);
 assert.equal(declined.receipts.length,0);assert.equal(f.calls.length,0);
 f.allow(true);
 const started=await f.api.execute({op:'start',folderToken:a.token,text:'Report\nprivate attachment placeholder'},1);
 assert.equal(started.receipts[0].phase,'starting');assert.equal(started.receipts[0].threadId,null);
 await assert.rejects(f.api.execute({op:'start',folderToken:a.token,text:'duplicate'},1),/已有/);
 assert.deepEqual(f.calls,[[dir,'Report\nprivate attachment placeholder']]);
 f.thread(thread);f.thread('a0cc0d3a-25be-484c-8bc4-5655a1b9a4a0');
 let item=(await f.api.execute({op:'list'},1)).receipts[0];
 assert.deepEqual([item.phase,item.threadId],['running',thread]);
 await f.api.execute({op:'open',id:item.id},1);await f.api.execute({op:'copy-id',id:item.id},1);
 assert.deepEqual(f.opens,[thread]);assert.deepEqual(f.clipboard,[thread]);
 assert.doesNotMatch(f.db.prepare('SELECT value FROM workspace_meta').get().value,/private attachment placeholder/);
 f.completion.resolve();await new Promise(r=>setImmediate(r));
 item=(await f.api.execute({op:'list'},1)).receipts[0];assert.equal(item.phase,'finished');
 const recovered=new Delegations(f.db,false,f.ports);
 assert.equal((await recovered.execute({op:'list'},1)).receipts[0].threadId,thread);recovered.close();
 await assert.rejects(f.api.execute({op:'start',folderToken:a.token,text:'used'},1),/过期/);
});
test('non-Codex drafting only copies, demo never dispatches, and interrupted runs are not replayed',async t=>{
 const f=fixture();t.after(()=>{f.api.close();f.db.close()});
 const state=await f.api.execute({op:'copy-draft',target:'dsh',text:'  整理一份运行清单  '},1);
 assert.match(state.notice,/没有发送/);assert.deepEqual(f.clipboard,['整理一份运行清单']);assert.deepEqual(f.calls,[]);
 await assert.rejects(f.api.execute({op:'copy-draft',target:'custom',text:'payload'},1));
 const demo=new Delegations(f.db,true,f.ports);
 await assert.rejects(demo.execute({op:'choose-folder'},1),/示例/);demo.close();
 const a=await f.api.execute({op:'choose-folder'},1);
 await f.api.execute({op:'start',folderToken:a.token,text:'resume trace'},1);f.thread(thread);f.api.close();
 const recovered=new Delegations(f.db,false,f.ports);
 assert.deepEqual((await recovered.execute({op:'list'},1)).receipts.map(r=>[r.phase,r.threadId]),[['interrupted',thread]]);
 assert.equal(f.calls.length,1);f.completion.resolve();await new Promise(r=>setImmediate(r));recovered.close();
});
