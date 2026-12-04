import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync,linkSync,mkdtempSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {zstdCompressSync} from 'node:zlib';
import {createDshBroadcastRelay} from '../dist/desktop/main/broadcast-dsh.mjs';

const body='灯塔交付前先校准样板。', sourceName='dsh-simulated-account';
const line=rows=>Buffer.from(rows.map(x=>JSON.stringify(x)).join('\n')+'\n');
function fixture(t,compressed=false,head={}){const h=mkdtempSync(join(tmpdir(),'o-dsh-relay-fixture-'));t.after(()=>rmSync(h,{recursive:true,force:true}));
  const cwd=join(h,'synthetic-workspace'),src={provider:'dsh',profile:sourceName,root:h};mkdirSync(cwd);
  const target={provider:'dsh',profile:sourceName,nativeId:'test-lantern',configuredProfile:sourceName,cwd,title:'合成会话',stale:false,inactive:false,canResume:false};
  const group=join(h,'sessions','--test--','session-'+target.nativeId);mkdirSync(group,{recursive:true});const file=join(group,'session.v4.jsonl'+(compressed?'.zstd':''));
  const rawId='session-'+target.nativeId,header=line([{type:'session',version:4,id:rawId,cwd,delegationDepth:0,createdAt:1,...head}]);
  const encode=b=>compressed?zstdCompressSync(b):b;writeFileSync(file,encode(header));
  // Historical bodies are outside the permitted interval; even malformed historical event text
  // cannot be parsed as evidence or keep a future clean native turn from being verified.
  appendFileSync(file,encode(Buffer.from('not JSON from before the opt-in\n')));
  const s={sources:[src],sessions:[target],gen:'grant-1',now:10000};
  const bridge=createDshBroadcastRelay({sources:()=>s.sources,sessions:()=>s.sessions,generation:()=>s.gen,now:()=>s.now});
  const prepare=async()=>bridge.prepare({id:randomUUID(),body,token:bridge.choices()[0].token});
  const write=(rows)=>appendFileSync(file,encode(line(rows)));
  return {bridge,s,target,src,prepare,file,group,write,rawId};}
function events(prompt,ticket){const model={role:'assistant',source:{kind:'model',provider:'fixture',model:'fake'},content:[{type:'reasoning',text:'not exposed'},{type:'text',text:'O_ACK:'+ticket.nonce+'\n先校准样板，再执行验收。'}]};const rows=[
  {type:'turn/start',data:{turn:3}}, {type:'step/start',data:{turn:3,step:0}},
  {type:'user/message',surfaceOp:'append',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:prompt}]}},
  {type:'assistant/message',surfaceOp:'append',data:{turn:3,step:0,message:model}},
  {type:'step/end',data:{turn:3,step:0}}, {type:'turn/end',data:{turn:3,reason:{kind:'completed'}}}];return rows.map((r,i)=>({...r,seq:i+50,time:11000+i}));}
for(const z of [false,true])test('manual DSH '+(z?'compressed':'plain')+': opaque choice, no send, EOF baseline, durable same-turn reply and restart-safe ticket',async t=>{
  const f=fixture(t,z),before=readFileSync(f.file),[choice]=f.bridge.choices();assert.match(choice.token,/^[0-9a-f]{64}$/);assert.ok(choice.label.includes(f.target.title));
  const ticket=await f.prepare(),p=f.bridge.plainText(ticket,body);assert.ok(p.includes(body));assert.deepEqual(readFileSync(f.file),before);
  const check=()=>f.bridge.check(JSON.parse(JSON.stringify(ticket)),body);assert.equal((await check()).state,'waiting');
  const rr=events(p,ticket);f.write(rr.slice(0,4));assert.equal((await check()).state,'waiting');f.write(rr.slice(4));
  const answer=await check();assert.equal(answer.state,'matched',answer.note);assert.equal(answer.sessionId,f.rawId);assert.equal(answer.reply,'先校准样板，再执行验收。');
  const obsolete=await f.prepare();assert.equal((await f.bridge.check(obsolete,body)).state,'waiting');
  f.s.sessions=[];assert.deepEqual(f.bridge.choices(),[]);assert.equal((await check()).state,'invalid');
});
test('refuses forged, partial, interrupted, ambiguous, edited, aborted, merged or unowned assistant events',async t=>{
  for(const change of [rows=>{rows[2].data.source.kind='plugin'},rows=>{rows[3].data.turn=9},rows=>{rows[3].data.message.source.kind='tool'},rows=>{rows[3].data.interrupted=true},
    rows=>{rows[3].data.message.content[1].text='未经验证的回答'},rows=>{rows[3].surfaceOp={op:'replace',startSeq:1,endSeq:2}},rows=>{rows[3].seq+=9},rows=>{rows[5].data.reason.kind='aborted'},
    rows=>{rows[5].data.turn=8},rows=>{rows[0].type='session/revert'},rows=>{rows[1]={type:'user/message',seq:51,data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'别的提问'}]}}},
    rows=>{rows[4]={...structuredClone(rows[3]),seq:54}},rows=>{rows.push(...structuredClone(rows).map(r=>({...r,seq:r.seq+6})))},rows=>{rows[2].sessionId='not-the-target'}]){
    const f=fixture(t),k=await f.prepare(),a=events(f.bridge.plainText(k,body),k);change(a);f.write(a);assert.notEqual((await f.bridge.check(k,body)).state,'matched');
  }
});
test('matching text in another indexed location is not read; stale, forked or changed files fail closed',async t=>{
  const f=fixture(t),k=await f.prepare(),a=events(f.bridge.plainText(k,body),k),elsewhere=join(f.src.root,'sessions','--other--','session-other-id');mkdirSync(elsewhere,{recursive:true});writeFileSync(join(elsewhere,'session.v4.jsonl'),line(a));assert.equal((await f.bridge.check(k,body)).state,'waiting');
  f.s.gen='reconnected';assert.equal((await f.bridge.check(k,body)).state,'invalid');f.s.gen=k.generation;f.s.now+=8*86400000;assert.equal((await f.bridge.check(k,body)).state,'invalid');f.s.now=20000;
  f.s.sessions[0].stale=true;assert.deepEqual(f.bridge.choices(),[]);f.s.sessions[0].stale=false;
  renameSync(f.file,f.file+'.old');writeFileSync(f.file,Buffer.concat([readFileSync(f.file+'.old'),line(a)]));assert.equal((await f.bridge.check(k,body)).state,'invalid');
  const g=fixture(t,false,{parentSession:'other',delegationDepth:1});await assert.rejects(g.prepare);
  const x=fixture(t);linkSync(x.file,x.file+'.alias');await assert.rejects(x.prepare);
  const restored=fixture(t);restored.s.sessions.push({...restored.target,title:'ambiguous'});assert.deepEqual(restored.bridge.choices(),[]);
});
test('same visual title and 8-char suffix expand on collision; still ambiguous after full ID is not selectable',t=>{
  const f=fixture(t);f.s.sessions=[{...f.target,title:'Ａ',nativeId:'aa-owner-samesufx'}, {...f.target,title:'a',nativeId:'bb-owner-samesufx'}];
  const choices=f.bridge.choices();assert.equal(choices.length,2);assert.ok(choices[0].label.includes('aa-owner'));assert.ok(choices[1].label.includes('bb-owner'));
  f.s.sessions[1]={...f.target,title:'a',nativeId:'AA-owner-samesufx'};assert.deepEqual(f.bridge.choices(),[]);
});
