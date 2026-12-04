import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {grokSetupIntent} from '../dist/desktop/shared/grok-provision.js';
import {grokProvision} from '../dist/desktop/main/grok-provision.mjs';
function fixture(){
  const db=new DatabaseSync(':memory:'),s={scope:'scope',generation:'grant',possible:0,address:null},opened=[];
  const p={roster:()=>({...s}),confirm:async()=>true,open:async u=>{opened.push(u);}};
  return {db,s,opened,p,run:grokProvision(db,p)};
}
test('only direct creation intent enters local flow; explanatory or quoted messages stay normal',()=>{
  for(const v of ['在 Grok Bot 里创建 META','请帮我创建 Grok 的私人 META Bot','让O总管在Grok中建立一个叫META的Bot'])assert.equal(grokSetupIntent(v),true);
  for(const v of ['不要在 Grok Bot 里创建 META','怎么创建 Grok META？','如果我说“在 Grok Bot 里创建 META”','在 Grok Bot 里创建 META 然后发布'])assert.equal(grokSetupIntent(v),false);
});
test('no send: only one trusted prompt to primary; reopening rechecks, never repeats; real roster needed',async()=>{
  const {db,s,p,opened,run}=fixture();assert.equal((await run('status')).state,'missing');assert.equal(opened.length,0);
  assert.equal((await run('draft')).state,'waiting');const url=new URL(opened[0]);assert.equal(url.protocol,'grokbot:');assert.equal(url.host,'app');assert.equal(url.pathname,'/v1/prompt');
  assert.deepEqual([...url.searchParams.keys()],['text']);assert.ok(url.searchParams.get('text').length<=1000);
  const restart=grokProvision(db,p);await restart('draft');await restart('status');assert.equal(opened.length,1);
  s.possible=1;s.address='bot';assert.equal((await restart('status')).state,'present');await restart('retry');assert.equal(opened.length,1);
});
test('cancel, ambiguous name, forgotten or replaced pinned contact and account change never launch',async()=>{
  const {db,s,p,opened,run}=fixture();p.confirm=async()=>false;assert.equal((await run('draft')).state,'missing');
  p.confirm=async()=>{s.generation='changed';return true;};assert.equal((await run('draft')).state,'blocked');
  s.possible=2;assert.equal((await run('draft')).state,'blocked');s.possible=0;
  db.exec("CREATE TABLE o_meta_contact(tool,scope,address);INSERT INTO o_meta_contact VALUES('grokbot','scope','original')");
  assert.equal((await run('draft')).state,'blocked');s.address='replacement';assert.equal((await run('status')).state,'blocked');assert.equal(opened.length,0);
});
test('an uncertain native desktop submit also prevents a second attempt via the older official draft workflow',async()=>{
  const {db,s,opened,run}=fixture();
  db.exec("CREATE TABLE o_desktop_meta_submit(scope TEXT PRIMARY KEY,started INTEGER NOT NULL) STRICT; INSERT INTO o_desktop_meta_submit VALUES ('scope',1)");
  for(const op of ['draft','retry'])assert.equal((await run(op)).state,'blocked');
  s.possible=1;s.address='now-verified';assert.equal((await run('status')).state,'present');
  assert.equal(opened.length,0);db.close();
});
