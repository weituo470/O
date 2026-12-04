import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {dirname,join,relative} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,writeFileSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {sessionFingerprinter} from '../dist/desktop/main/items/tombstones.mjs';
import {searchStewardSessionTopicExtended as search,topicLinksVisible} from '../dist/desktop/main/steward-topic-search.mjs';
import {parseSessionTopicQuery} from '../dist/desktop/shared/session-topic.js';

const q=parseSessionTopicQuery('查找反重力里关于名片设计的会话'),profile='synthetic-profile',provider='antigravity';
function fixture(t){
  const base=realpathSync(tmpdir()),root=mkdtempSync(join(base,'o-topic-lookup-')),source={provider,profile,root};
  const db=openWorkspace(':memory:'),native=new DatabaseSync(join(root,'conversation_summaries.db'));
  native.exec('CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,title TEXT,preview TEXT,nesting_depth INTEGER,killed INTEGER)');
  db.prepare('INSERT INTO index_source VALUES(?,?,?,?,?,?,?,?,1)').run(provider,profile,profile,'ready','desktop-index',123,'{}','[]');
  const put=db.prepare('INSERT INTO session_directory(origin,configured_profile,profile,native_id,title,updated_at,last_seen,archived) VALUES(?,?,?,?,?,?,?,?)');
  function row(title,{preview='例行开发',last=123,archived=0,forgot=false}={}){
    const id=randomUUID();native.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,0,0)').run(id,title,preview);
    put.run(provider,profile,profile,id,title,'2026-01-01',last,archived);
    if(forgot)db.prepare('INSERT INTO forgotten_session VALUES(?)').run(sessionFingerprinter(db)(provider,profile,id));
    return id;
  }
  function file(id,name){const p=join(root,'brain',id,...name.split('/'));mkdirSync(dirname(p),{recursive:true});writeFileSync(p,'只在正文内有：名片设计。应当保密。');}
  t.after(()=>{db.close();native.close();assert.match(relative(base,realpathSync(root)),/^o-topic-lookup-[a-z0-9]+$/i);
    rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});});
  return {db,row,file,source,ask:(permit=()=>true)=>search(db,[source],q,permit)};
}
test('original natural-language query returns the design work and distinct scratch/test original, not noisy generic files',async t=>{
  const f=fixture(t),primary=f.row('Cloud benchmark'),other=f.row('Report optimization'),miss=f.row('Meeting');
  assert.deepEqual(q,{provider,topic:'名片设计'});
  for(const name of ['business_card.html','executive_business_card_front.jpg','executive_business_card_back_final.jpg'])f.file(primary,name);
  for(const name of ['scratch/card_test/测试-电子名片-正面.png','scratch/card_test/测试-电子名片-背面.png'])f.file(other,name);
  for(const name of ['ui_card.svg','design.png','poker_cards.png','business_cardinal.html','notes.md'])f.file(miss,name);
  const result=await f.ask();
  assert.deepEqual(result.links,[{title:'Cloud benchmark',ref:{provider,profile,nativeId:primary}},{title:'Report optimization',ref:{provider,profile,nativeId:other}}]);
  assert.ok([primary,other,'business_card.html','executive_business_card_front.jpg','executive_business_card_back_final.jpg','测试或草稿目录中的文件名','scratch/card_test/','未读聊天正文'].every(text=>result.reply.includes(text)));
  assert.doesNotMatch(result.reply,/Meeting|应当保密|poker|business_cardinal|notes\.md/u);
});
test('separate consent is required; mixed title and filename evidence is one session; titles still work on their own',async t=>{
  const f=fixture(t),id=f.row('Business Card Design');f.file(id,'business_card_front.png');
  const ordinary=await f.ask(()=>false);
  assert.equal(ordinary.links[0].ref.nativeId,id);assert.doesNotMatch(ordinary.reply,/business_card_front/u);
  const merged=await f.ask();
  assert.equal(merged.links.length,1);assert.ok(merged.reply.includes('标题命中')&&merged.reply.includes('business_card_front.png'));
});
test('preview-only evidence names the term not the whole preview, with local visible reference even for an untitled native conversation',async t=>{
  const f=fixture(t),hit=f.row(null,{preview:'Business card prototype with unshared identity'});f.file(hit,'unrelated.md');
  const result=await f.ask();
  assert.deepEqual(result.links.map(l=>l.ref.nativeId),[hit]);assert.match(result.reply,/会话预览提到：「business card」/u);
  assert.doesNotMatch(result.reply,/unshared|unrelated\.md/u);assert.equal(topicLinksVisible(f.db,[f.source],result.links),true);
});
test('fail closed on archive/forget/stale/disabled/permission change; do not return a hit from another scope',async t=>{
  const f=fixture(t);
  for(const options of [{archived:1},{last:122},{forgot:true}])f.file(f.row('Do not show',options),'business_card_front.png');
  assert.match((await f.ask()).reply,/没有找到/u);
  const live=f.row('Original');f.file(live,'business_card_front.png');
  let count=0;const interrupted=await f.ask(()=>++count<4);
  assert.deepEqual(interrupted.links,[]);assert.doesNotMatch(interrupted.reply,/business_card_front|Original/u);
  count=0;
  const reindexed=await f.ask(()=>{if(++count===4)f.db.prepare('UPDATE session_directory SET archived=1 WHERE native_id=?').run(live);return true;});
  assert.deepEqual(reindexed.links,[]);
  f.db.exec('UPDATE index_source SET enabled=0');const disabled=await f.ask();
  assert.equal(disabled.links.length,0);assert.doesNotMatch(disabled.reply,/Do not show|business_card_front/u);
});
