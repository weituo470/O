import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync,writeFileSync, rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createGrokBroadcastRelay} from '../dist/desktop/main/broadcast-grok.mjs';
import {grokCacheFileName} from '../dist/desktop/main/sources/grokbot.mjs';
const id='11111111-1111-4111-8111-111111111111',body='合成样例：每项交付需有审阅记录。',now=1775000000000;
const selected='private-a',sid='session-aaa';
const own=(bot=selected,session=sid,extra={})=>({id:bot,name:'合成工作室',viewerSessionId:session,visibility:'owner',viewerIsOwner:true,origin:'user',isGroup:false,memberIds:[],...extra});
const msg=(n,role,content,extra={})=>({kind:'message',id:'n-'+n,seq:n,timestampMs:now+n,role,content,isStreaming:false,...extra});
function sandbox(t){
  const root=mkdtempSync(join(tmpdir(),'o-private-bot-proof-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'sand-client-persistence');mkdirSync(dir);
  const file=(slot,key)=>join(dir,grokCacheFileName('sand.client.slice.'+(slot?'account.'+slot+'.':'')+key));
  const put=(slot,key,version,value)=>writeFileSync(file(slot,key),JSON.stringify({schemaVersion:version,value}));
  let current='qa-owner',enabled=true,gen='grant-1',time=now,allowed=()=>true;
  const roster=(rows=[own()])=>put(current,'roster.last-roster',4,{rows});
  const account=slot=>{current=slot;put('','client-meta.account-slot',1,slot);};
  const write=(entries,over={})=>put(current,'transcript.replicas.'+selected,1,{sessionId:sid,acceptedSequenceHint:100,persistedAt:now+100,entries,...over});
  const relay=createGrokBroadcastRelay({generation:()=>gen,sources:()=>enabled?[{provider:'grokbot',root,profile:'test'}]:[],allowed:(...args)=>allowed(...args),now:()=>time});
  account(current);roster();
  return {root,relay,roster,write,account,file,put,newGrant:()=>gen='grant-2',block:()=>{enabled=false;},permission:f=>{allowed=f;},time:x=>{time=x;},
    begin:()=>relay.prepare({id,body,token:relay.choices()[0].token})};
}
test('only explicitly selected owner-only Bot; no scanning another transcript, exact current account/session, new native ACK and no mutations',t=>{
  const f=sandbox(t);f.roster([own(),own('another','s1'),own('group','s2',{isGroup:true}),own('pub','s3',{published:true}),own('absent','')]);
  const choices=f.relay.choices();assert.equal(choices.length,2);assert.match(choices[0].token,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(choices),/qa-owner|private-a|session-aaa/);
  f.put('qa-owner','transcript.replicas.another',99,{garbage:'do-not-read'}); // a broken unrelated transcript is irrelevant
  const tix=f.begin(),prompt=f.relay.plainText(tix,body);assert.equal(tix.label,choices[0].label);assert.notEqual(choices[0].label,choices[1].label);f.time(now+200);
  const u=msg(3,'user',prompt),a=msg(4,'assistant','O_ACK:'+tix.nonce+'\n我会给每次交付附审阅记录。');f.write([msg(1,'user','unrelated'),u,a]);
  const path=f.file('qa-owner','transcript.replicas.'+selected),raw=readFileSync(path);
  const good=f.relay.check(tix,body);assert.equal(good.state,'matched');assert.equal(good.sessionId,sid);assert.equal(good.reply,'我会给每次交付附审阅记录。');
  assert.deepEqual(readFileSync(path),raw);assert.doesNotMatch(JSON.stringify(good),/unrelated|O_ACK|qa-owner/);
  f.write([u,{...a,kind:'send-message',message:{type:'text',content:a.content}}]);assert.equal(f.relay.check(tix,body).state,'matched');
});
test('META provisioning treats a hidden, shared or look-alike name as occupied, not a private contact',t=>{
  const f=sandbox(t);f.roster([own('b1','s1',{name:'META',isRemovedFromSidebar:true}),own('b2','s2',{name:'ＭＥＴＡ',visibility:'team'})]);
  let r=f.relay.setupRoster();assert.equal(r.possible,2);assert.equal(r.address,null);
  f.roster([own('b1','s1',{name:'META'})]);r=f.relay.setupRoster();assert.equal(r.address,f.relay.meta().address);
  f.permission(()=>false);assert.equal(f.relay.setupRoster().address,null);
});
test('same-name Bot choices and consent tickets use the same unique native suffix, never guess ambiguous names',t=>{
  const f=sandbox(t);f.roster([own('qa-01a','s1'),own('qa-02a','s2'),own('x','s3',{name:'合成工作室 · ID …1a'})]);
  const opts=f.relay.choices();assert.equal(opts.length,3);assert.deepEqual(opts.map(x=>x.label),['合成工作室 · ID …01a','合成工作室 · ID …2a','合成工作室 · ID …1a']);
  for(const o of opts)assert.equal(f.relay.prepare({id,body,token:o.token}).label,o.label);
  f.roster([own('BOT-A','s1'),own('bot-a','s2')]);assert.deepEqual(f.relay.choices(),[]);
  f.roster([own('qa-01a','s1')]);assert.throws(()=>f.relay.prepare({id,body,token:opts[0].token}),/变化/);
});
test('manual copy, wrong author/challenge, stale/truncated/ambiguous/optimistic/branched replies, gaps and remote peers are never evidence',t=>{
  const f=sandbox(t),b=f.begin();f.time(now+200);const relay=f.relay.plainText(b,body),u=msg(2,'user',relay),a=msg(3,'assistant','O_ACK:'+b.nonce+'\n收到。');
  f.write([]);assert.equal(f.relay.check(b,body).state,'waiting');f.write([u]);assert.equal(f.relay.check(b,body).state,'waiting');
  const cases=[
    [[{...u,timestampMs:now-1},a]], [[{...u,content:body},a]],[[{...u,role:'assistant'},a]],[[u,{...a,role:'user'}]],
    [[u,{...a,seq:4}]],[[u,{...a,content:'收到。'}]],[[u,{...a,content:'O_ACK:other\n收到。'}]],
    [[u,{...a,branched:true}]],[[u,{...a,replyQuote:'quote'}]],[[u,{...a,isStreaming:true}]],[[u,{...a,id:'optimistic:a'}]],
    [[u,{...a,channelSender:'other'}]],[[u,{...a,fromAgent:'foreign'}]],[[u,{...a,fromUser:'foreign'}]],[[u,{...a,attachments:['stub']}]],
    [[u,{...a,kind:'send-message',message:{type:'text',content:a.content,fromUser:'foreign'}}]],
    [[u,a,{...u,id:'n-4',seq:4,timestampMs:now+4}]],[[u,a],{acceptedSequenceHint:2}],[[u,a],{precedingTimestampMs:now+1}],
    [[u,a],{cloudAgentPeerIds:['unexpected']}],[[u,a],{sessionId:'other'}],[[u,{kind:'event',event:{type:'thread-rolled-back'}},a]],
    [[u,{...u,id:'n-3',seq:3,timestampMs:now+3,content:'separate turn'}, {...a,seq:4,id:'n-4',timestampMs:now+4}]]
  ];
  for(const [rows,extra] of cases){f.write(rows,extra);const r=f.relay.check(b,body);assert.notEqual(r.state,'matched',JSON.stringify([rows,extra]));assert.equal(r.reply,undefined);}
  f.write([u,a]);assert.equal(f.relay.check(b,body+'X').state,'invalid');assert.throws(()=>f.relay.plainText(b,body+'X'));
  f.time(now+8*86400000);assert.equal(f.relay.check(b,body).state,'invalid');
});
test('an account switch, duplicate/group roster, renamed selection, grant rotation or removal invalidates proof even after native reply appears',t=>{
  for(const change of ['account','generation','source','forgotten','revoked-after','group','dupe-id','dupe-sid','rename']){
    const f=sandbox(t),b=f.begin(),prompt=f.relay.plainText(b,body);f.time(now+200);
    f.write([msg(2,'user',prompt),msg(3,'assistant','O_ACK:'+b.nonce+'\n检查。')]);
    if(change==='account'){f.account('other');f.roster();}
    if(change==='generation')f.newGrant();if(change==='source')f.block();
    if(change==='forgotten')f.permission(()=>false);if(change==='revoked-after'){let n=0;f.permission(()=>++n===1);}
    if(change==='group')f.roster([own(selected,sid,{memberIds:['b']})]);
    if(change==='dupe-id')f.roster([own(),own(selected,'foreign',{isGroup:true})]);
    if(change==='dupe-sid')f.roster([own(),own('foreign',sid,{isGroup:true})]);
    if(change==='rename')f.roster([own(selected,sid,{name:'changed'})]);
    const result=f.relay.check(b,body);assert.equal(result.state,'invalid',change);assert.equal(result.reply,undefined);
    assert.throws(()=>f.relay.prepare({id,body,token:b.scope}),/授权|账户|来源|选择/);
  }
});

test('META discovery never chooses another Bot, duplicate or group; explicit relay retains original question',t=>{
 const f=sandbox(t);assert.throws(()=>f.relay.meta());
 f.roster([own(selected,sid,{name:'META'}),own('group','group-session',{name:'META',isGroup:true})]);
 const m=f.relay.meta();assert.equal(m.label,'META');const ticket=f.relay.prepare({id,body,token:m.token,meta:true});
 assert.match(f.relay.plainText(ticket,body),/自我管理总管/);
 f.roster([own(selected,sid,{name:'META'}),own('different','another-session',{name:'META'})]);assert.throws(()=>f.relay.meta());
});
