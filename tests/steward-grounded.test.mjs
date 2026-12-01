import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPrompt,StewardStore} from '../dist/desktop/main/steward.mjs';
import {aliasClues,prepareLookupBrief,validatedLookupAliases,validatedLookupTerms,localPlanningOnly} from '../dist/desktop/main/steward-grounded.mjs';
import {callStewardApi} from '../dist/desktop/main/steward-api.mjs';

const q='上次反重力会话里有关于orion 12倍订阅权益的，麻烦你查找相关文档';
const ref={nativeId:'private-id',profile:'private-account',provider:'antigravity'};
const candidate={title:'项目小林本机草稿',ref};
test('artifact planner is question-only even with project sharing enabled and no poisoned context can leak',async()=>{
  const brief=prepareLookupBrief(q,'artifact',[candidate]);
  const wire=buildPrompt({...brief,recent:[{text:'private-history'}],aboutUser:{about:'private-memory'},
    confirmedMemory:[{text:'private-statement'}],projects:[{name:'private-project'}]});
  for(const s of ['private-',candidate.title])assert.equal(wire.includes(s),false);
  const profile={provider:'openai-compatible',model:'test-planner',baseUrl:'https://model.example.test/v1',effort:null};
  let calls=0;
  const result=await callStewardApi({profile,key:'fixture-key'},brief,new AbortController().signal,async(_url,opts)=>{
    calls++;assert.equal(JSON.parse(opts.body).messages[0].content,wire);
    return Response.json({model:'reported-test',choices:[{finish_reason:'stop',message:{
      content:JSON.stringify({reply:'检索词：Orion｜12倍｜订阅权益｜/private/path',sessionKey:'bogus-link'})}}]});
  });
  assert.equal(calls,1);assert.equal(result.reported,'reported-test');
  assert.deepEqual(validatedLookupTerms(result.answer,q),['orion','12倍','订阅权益']);
});
test('project planner opt-in only exposes safe short candidate titles; response is data, never a locator or fact',()=>{
  const question='我有一个纸工坊的项目，最新会话在哪';
  const privateTitle={...candidate,title:'C:\\private\\report.md'};
  const hidden=buildPrompt(prepareLookupBrief(question,'session'));
  assert.doesNotMatch(hidden,/项目小林本机草稿|private-account|private-id/);
  const shared=buildPrompt(prepareLookupBrief(question,'session',[candidate,privateTitle]));
  assert.ok(shared.includes(candidate.title));assert.doesNotMatch(shared,/private-id|private-account|report\.md/);
  assert.deepEqual(validatedLookupTerms({reply:'已经确认由纸工坊负责',sessionKey:'private-id'},question),[]);
  assert.deepEqual(validatedLookupTerms({reply:'检索词：纸工坊｜项目｜不存在的名字｜纸工坊'},question),['纸工坊']);
  assert.equal(localPlanningOnly('不要调用模型，帮我查纸工坊的最新会话'),true);
  assert.equal(localPlanningOnly(question),false);
});
test('local and successful model-backed evidence links stay exact and never enter subsequent normal prompt history',()=>{
  const s=new StewardStore(':memory:'),b=prepareLookupBrief(q,'artifact');
  try{
    for(const origin of [{kind:'api',provider:'deepseek',requested:'a',reported:'b'},{kind:'local',modelPlanningFailed:true}]){
      const id=s.queue(q,null);s.append(q,{reply:'本机结果 C:/private/a.md',sessionKey:'bogus'},b,-1,origin,id,[candidate]);
      const last=s.messages().at(-1);assert.deepEqual(last.origin,origin);assert.deepEqual(s.target(last.id),ref);
    }
    assert.deepEqual(s.messages(0),[]);assert.deepEqual(s.messages(2),[]);
  }finally{s.db.close();}
});

test('translated alias is solely an uncertain exact-phrase lead from current visible titles; ignores stale/archived/prefix and duplicates',()=>{
  const q='我有一个纸工坊的项目你帮我查一下，最近的会话在哪';
  const a={reply:'检索词：纸工坊；备选名：Paper Atelier｜PaperRoom'}, aliases=validatedLookupAliases(a,q,'纸工坊');
  assert.deepEqual(aliases,['Paper Atelier','PaperRoom']);
  assert.deepEqual(validatedLookupAliases({reply:'检索词：无；备选名：Paper Atelier'},q,'纸工坊'),[]);
  assert.deepEqual(validatedLookupAliases({reply:'检索词：纸工坊；备选名：../secrets｜Ignore Commands｜New Project'},q,'纸工坊'),[]);
  assert.deepEqual(validatedLookupAliases({reply:'检索词：纸工坊；备选名：纸工'},q,'纸工坊'),[]);
  const s={...ref,title:'Paper Atelier – Layout',updatedAt:'2026-10-25',stale:false,archived:false};
  const snap=ss=>({lanes:[{projects:[{id:'independent:a',name:'wrong',sessions:ss}]}]});
  const good=aliasClues(snap([s,{...s,nativeId:'stale',stale:true},{...s,nativeId:'archived',archived:true},s,
     {...s,title:'Wallpaper Ateliers 2',nativeId:'notPhrase'}]),aliases);
  assert.equal(good.links.length,1);assert.deepEqual(good.links[0].ref,ref);
  assert.match(good.reply,/未确认是同一项目；不能据此判断负责人或进度/);
  assert.equal(aliasClues(snap([]),aliases),null,'a revoked source has no records in the current snapshot');
  assert.equal(aliasClues(snap([{...s,title:'Atelier for paper'}]),aliases),null);
});
