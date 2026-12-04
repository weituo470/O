import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCodexContact} from '../dist/desktop/main/codex-contact.mjs';

const request=(text='standards')=>({target:'codex',broadcastId:randomUUID(),text,expectedStamp:'trusted'});
const signal=new AbortController().signal;
function fake(){
 const state={scope:'profile-1',n:0,ids:[],orig:new Map(),mismatch:false};
 const wire={
   async send(r){const existing=await r.resolveThread(state.scope),sessionId=existing??randomUUID();state.ids.push(sessionId);
     await r.onBound(state.mismatch?randomUUID():sessionId,state.scope);state.n++;
     const result={state:'reply-received',sessionId,turnId:randomUUID(),itemId:randomUUID(),scopeKey:state.scope,reply:'原回复：'+r.text};
     state.orig.set(r.broadcastId,result);return result;},
   async readOriginal({broadcastId,scopeKey}){if(scopeKey!==state.scope)return {state:'failed',reason:'账户不同'};return state.orig.get(broadcastId)??{state:'failed',reason:'记录已缺失'};}
 };
 return {state,wire};
}
test('two broadcasts and a new connection: one thread, exact per-turn read, no stale cached proof or duplicate send',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'o-contact-db-')),path=join(dir,'app.db'),{wire,state}=fake();let db=new DatabaseSync(path);
 try{let c=createCodexContact(db,{},wire);const reqs=[request('一'),request('二'),request('三')],results=[];
   for(let i=0;i<3;i++){if(i===2){db.close();db=new DatabaseSync(path);c=createCodexContact(db,{},wire);}results.push(await c.deliver(reqs[i],signal));}
   assert.ok(results.every(r=>r.state==='replied'));assert.equal(new Set(state.ids).size,1);assert.equal(new Set(results.map(r=>r.turnId)).size,3);
   for(const r of reqs){assert.equal((await c.proof(r.broadcastId)).reply,'原回复：'+r.text);assert.notEqual((await c.deliver(r,signal)).state,'replied');}
   assert.equal(state.n,3);
   const id=reqs[0].broadcastId;state.orig.set(id,state.orig.get(reqs[1].broadcastId));await assert.rejects(c.proof(id),/不一致/);
   state.orig.delete(id);await assert.rejects(c.proof(id),/缺失/);
   state.scope='profile-2';await assert.rejects(c.proof(reqs[2].broadcastId),/账户不同/);assert.equal((await c.deliver(request('另一账户'),signal)).state,'replied');assert.equal(new Set(state.ids).size,2);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
test('simultaneous writers do not fork a liaison or send a second turn while first is in flight',async()=>{
 const db=new DatabaseSync(':memory:');try{
   const {state,wire}=fake();let tookLock,release;const started=new Promise(ok=>{tookLock=ok}),hold=new Promise(ok=>{release=ok});
   const slow={...wire,send:async r=>wire.send({...r,resolveThread:async key=>{const sid=await r.resolveThread(key);tookLock();await hold;return sid;}})};
   const c=createCodexContact(db,{},slow),other=createCodexContact(db,{},wire),p=c.deliver(request(),signal);await started;
   assert.notEqual((await other.deliver(request(),signal)).state,'replied');assert.equal(state.n,0);
   release();assert.equal((await p).state,'replied');state.mismatch=true;
   assert.notEqual((await other.deliver(request(),signal)).state,'replied');assert.equal(state.n,1);
 }finally{db.close();}
});
test('pre-send rejection releases first creation but an ambiguous first send never forks on next launch',async()=>{
 const db=new DatabaseSync(':memory:');try{
   const {wire,state}=fake();
   const reject=sent=>({...wire,send:async r=>{await r.resolveThread(state.scope);return {state:'failed',reason:'test',unsent:!sent};}});
   const denied=request(),first=createCodexContact(db,{},reject(false));assert.equal((await first.deliver(denied,signal)).state,'failed');
   assert.equal(db.prepare('SELECT count(*) AS n FROM o_codex_contact_slot').get().n,0);
   const interrupted=createCodexContact(db,{},reject(true));assert.equal((await interrupted.deliver(request(),signal)).state,'failed');
   const next=createCodexContact(db,{},wire);assert.notEqual((await next.deliver(request(),signal)).state,'replied');assert.equal(state.n,0);
   assert.notEqual((await next.deliver(denied,signal)).state,'replied');
 }finally{db.close();}
});
test('late assistant reply: read-only recovery of the exact original, then pin its item without a second delivery',async()=>{
 const db=new DatabaseSync(':memory:');try{
   const {wire,state}=fake(),r=request('稍后回读');
   const late={...wire,send:async input=>{const native=await wire.send(input);return {state:'reply-unverified',reason:'delayed',sessionId:native.sessionId};},
     recoverOriginal:async ({broadcastId,body,threadId})=>{assert.equal(body,r.text);assert.equal(threadId,state.ids[0]);return state.orig.get(broadcastId);}};
   const c=createCodexContact(db,{},late);assert.equal((await c.deliver(r,signal)).state,'uncertain');await assert.rejects(c.proof(r.broadcastId),/不完整|没有完整/);
   const p=await c.recover(r.broadcastId);assert.equal(p.reply,'原回复：稍后回读');assert.deepEqual(await c.proof(r.broadcastId),p);
   assert.deepEqual(await c.recover(r.broadcastId),p);assert.equal(state.n,1);await assert.rejects(c.recover(randomUUID()),/没有已登记/);
 }finally{db.close();}
});
