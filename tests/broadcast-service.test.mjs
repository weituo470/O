import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {BroadcastService} from '../dist/desktop/main/broadcast-service.mjs';
import {extractBroadcast} from '../dist/desktop/shared/broadcast.js';
const tick=()=>new Promise(ok=>setImmediate(ok));
const command='全体都有！设计要可验收。\n保留测试依据。';
function fixture(overrides={}){
  const db=new DatabaseSync(':memory:'),effects=[];
  const row=(id,status)=>({id,name:id,status,path:status==='available'?'/fixture/rules':null,note:'fixture',revision:status==='available'?'rule-version':null});
  const p={rules:()=>[row('codex','available'),row('dsh','available'),row('grokbot','manual')],
    chat:async id=>id==='codex'?{state:'ready',note:'new session',stamp:'signed-preview'}:{state:'manual',note:'no direct channel'},
    confirm:async(body,targets,owner)=>{effects.push(['confirm',body,targets.map(x=>x.id),owner]);return true;},
    write:(id,key,body,rev)=>{effects.push(['write',id,rev,body]);return {status:'written',path:'fixture',note:'verified'};},
    verify:()=>true,deliver:async(r)=>{effects.push(['send',r.target,r.expectedStamp,r.text]);return {state:'replied',detail:'native evidence',sessionId:'fixture-session',reply:'这是该工具的一条回应。'};},...overrides};
  return {db,p,effects,s:new BroadcastService(db,p)};
}
test('only an explicitly addressed standalone instruction previews; quotes, product design and forwarded examples cannot send',()=>{
 assert.equal(extractBroadcast(command),'设计要可验收。\n保留测试依据。');
 for(const sample of ['「全体都有！这是示例。」','如果我说全体都有！请做好测试','全体都有！质量优先。上面这句话我如果在O总管里说，我需要每个工具回应','> 全体都有！转发正文','全体都有','全体都有！','全员广播：质量优先。只是示例'])assert.equal(extractBroadcast(sample),null,sample);
 assert.equal(extractBroadcast('全员广播：上线前做恢复演练。'),'上线前做恢复演练。');
});
test('preview and cancel have no effects or durable ledger; rejects forged scope, renderer paths, stale owner and duplicate target',async()=>{
 const {s,db,effects}=fixture();const v=await s.execute({op:'preview',text:command},12);
 assert.equal(v.phase,'draft');assert.equal(v.targets.some(t=>Object.hasOwn(t.chat,'stamp')),false);
 for(const [args,owner] of [[{op:'confirm',id:v.id,targets:['codex']},15],[{op:'confirm',id:v.id,targets:['alien']},12],[{op:'confirm',id:v.id,targets:['codex','codex']},12],[{op:'confirm',id:v.id,targets:['codex'],path:'untrusted'},12],[{op:'preview',text:command+'\u0001'},12],[{op:'preview',text:'全员广播：'+'a'.repeat(4001)},12]])await assert.rejects(s.execute(args,owner));
 assert.equal(await s.execute({op:'get',id:v.id},13),null);
 await s.execute({op:'dismiss',id:v.id},12);assert.equal(await s.execute({op:'latest'},12),null);assert.deepEqual(effects,[]);s.close();db.close();
});
test('selected native reply and actual file readback are independent; duplicate confirm and restart cannot resend',async()=>{
 const {s,p,db,effects}=fixture();const v=await s.execute({op:'preview',text:command},3);
 const confirm={op:'confirm',id:v.id,targets:['codex','grokbot']};
 await s.execute(confirm,3);await tick();const result=await s.execute(confirm,3);
 assert.equal(result.phase,'done');assert.equal(result.targets[0].rule.state,'written');assert.equal(result.targets[0].chat.reply,'这是该工具的一条回应。');assert.equal(result.targets[0].chat.sessionId,'fixture-session');
 assert.equal(result.targets[1].selected,false);assert.equal(result.targets[2].chat.state,'manual');assert.equal(result.targets[2].rule.state,'manual');
 assert.deepEqual(effects.map(x=>x[0]),['confirm','write','send']);assert.equal(effects[1][2],'rule-version');assert.equal(effects[2][2],'signed-preview');assert.equal(effects[2][3],v.body);
 s.close();const again=new BroadcastService(db,p);assert.deepEqual(await again.execute({op:'latest'},9),result);assert.deepEqual(await again.execute(confirm,9),result);assert.equal(effects.length,3);again.close();db.close();
});
test('native confirmation rejects, old preview expires, and double clicks do not authorize a second delivery',async()=>{
 let approve;let now=10000;const {p,db,effects,s:orig}=fixture({confirm:()=>new Promise(ok=>{approve=ok;})});orig.close();
 const s=new BroadcastService(db,p,()=>now);const v=await s.execute({op:'preview',text:command},1),cmd={op:'confirm',id:v.id,targets:['codex']};
 const wait=s.execute(cmd,1);await assert.rejects(s.execute(cmd,1));approve(false);await assert.rejects(wait);assert.deepEqual(effects,[]);
 const second=s.execute(cmd,1);now+=900001;approve(true);await assert.rejects(second);assert.deepEqual(effects,[]);s.close();db.close();
});
test('crash after durable reservation: keep verified rules, unknown chat, do not redeliver; manual is not success',async()=>{
 let resolve;const {db,p,s}=fixture({deliver:async()=>new Promise(ok=>{resolve=ok;})});const v=await s.execute({op:'preview',text:command},10);
 await s.execute({op:'confirm',id:v.id,targets:['codex','dsh']},10);s.close();
 const replacement=new BroadcastService(db,{...p,deliver:()=>{throw Error('must not resend');}});
 const r=await replacement.execute({op:'latest'},12);assert.equal(r.phase,'done');assert.deepEqual(r.targets.slice(0,2).map(t=>[t.rule.state,t.chat.state]),[['written','unknown'],['written','manual']]);
 resolve({state:'replied',detail:'too late',sessionId:'bad',reply:'no'});await tick();assert.deepEqual(await replacement.execute({op:'latest'},12),r);replacement.close();db.close();
});
test('file conflicts, missing session or native assistant body never get promoted to verified outcomes',async()=>{
 const {s,db}=fixture({write:()=>({status:'blocked',path:null,note:'changed'}),deliver:async()=>({state:'replied',detail:'unverified',reply:'plain text but no session id'})});
 const v=await s.execute({op:'preview',text:command},1);await s.execute({op:'confirm',id:v.id,targets:['codex']},1);await tick();
 const t=(await s.execute({op:'latest'},1)).targets[0];assert.equal(t.rule.state,'failed');assert.equal(t.chat.state,'unknown');assert.equal(t.chat.reply,undefined);s.close();db.close();
});

test('relay grants require a confirmed selected tool, authenticated host dialog, original window and live ticket; simultaneous tool receipts do not overwrite',async()=>{
 const reads=[],token='roster-proof',reg=(name)=>({choices:()=>[{token,label:name}],consent:async()=>true,prepare:({body})=>({prompt:name+' '+body,check:async()=>{reads.push(name);await tick();return {state:'matched',reply:name+'回应',sessionId:name+'123',note:'原生匹配'};}})});
 const {s,db,p}=fixture({relays:{dsh:reg('d'),grokbot:reg('g')}});
 const v=await s.execute({op:'preview',text:command},1);
 const relay=(target,op,extra={})=>({id:v.id,target,op,...extra});
 await assert.rejects(s.execute(relay('grokbot','relay-choose'),1));assert.deepEqual(reads,[]);
 await s.execute({op:'confirm',id:v.id,targets:['dsh','grokbot']},1);
 await tick();assert.equal((await s.execute({op:'get',id:v.id},1)).phase,'done');
 for(const target of ['grokbot','dsh']){
    await s.execute(relay(target,'relay-choose'),1);await s.execute(relay(target,'relay-prepare',{token}),1);
    await assert.rejects(s.execute(relay(target,'relay-check'),2));
 }
 assert.deepEqual(reads,[]);
 await Promise.all(['dsh','grokbot'].map(id=>s.execute(relay(id,'relay-check'),1)));
 const done=await s.execute({op:'get',id:v.id},1);assert.deepEqual(done.targets.filter(t=>t.selected).map(t=>t.chat.reply),['d回应','g回应']);
 assert.equal(done.relay,undefined);assert.equal(done.history[0].id,v.id);const stored=db.prepare('SELECT payload FROM o_broadcast').get().payload;
 assert.ok(!stored.includes(token)&&!stored.includes('roster-proof')&&!stored.includes('"prompt"'));
 s.close();const again=new BroadcastService(db,p);await assert.rejects(again.execute(relay('dsh','relay-check'),1));again.close();db.close();
});
test('an interrupted/other instance projection cannot accept manual receipts while a durable dispatch is running',async()=>{
 let stop;const {s,p,db}=fixture({deliver:()=>new Promise(ok=>stop=ok),relays:{dsh:{choices:()=>{throw Error('unexpected read')},consent:async()=>false,prepare:()=>{throw Error();}}}});
 const v=await s.execute({op:'preview',text:command},1);await s.execute({op:'confirm',id:v.id,targets:['codex','dsh']},1);
 const peer=new BroadcastService(db,p);await assert.rejects(peer.execute({op:'relay-choose',target:'dsh',id:v.id},2),/原写入进程/);
 stop({state:'failed',detail:'no reply'});await tick();peer.close();s.close();db.close();
});
test('META relay has one pinned recipient per tool/account, no rule writes or implicit sends; protects the original after reopening',async()=>{
 const db=new DatabaseSync(':memory:');let address='a',token='one',scope='account',prepared=0,accepted=false;
 const relay={meta:()=>({scope,address,token,label:'META'}),choices:()=>{throw Error('never choose an incidental chat')},
   consent:async()=>true,prepare:async x=>{assert.equal(x.meta,true);assert.equal(x.token,token);prepared++;return {prompt:'转达',check:()=>({state:'waiting',note:'待人工转达'})};}};
 const bad=()=>{throw Error('must not send or write')},ports={chat:bad,rules:bad,write:bad,verify:bad,deliver:bad,relays:{grokbot:relay},confirm:async()=>{accepted=true;return true;}};
 let service=new BroadcastService(db,ports);
 const preview=()=>service.execute({op:'meta-preview',target:'grokbot',text:'哪些事等待我确认？'},1);
 const v=await preview();assert.equal(v.targets.length,1);assert.equal(v.targets[0].chat.state,'manual');assert.equal(accepted,false);
 await service.execute({op:'confirm',id:v.id,targets:['grokbot']},1);await tick();service.close();service=new BroadcastService(db,ports);
 const cmd={op:'meta-prepare',target:'grokbot',id:v.id};await service.execute(cmd,1);assert.equal(prepared,1);
 await assert.rejects(service.execute({op:'relay-prepare',id:v.id,target:'grokbot',token:'other'},1));
 scope='different';await assert.rejects(service.execute(cmd,1));scope='account';address='reused-name';token='two';await assert.rejects(preview());
 assert.equal(prepared,1);service.close();db.close();
});
