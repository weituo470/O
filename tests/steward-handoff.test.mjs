import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {FlowStore} from '../dist/desktop/main/items/flow.mjs';
import {sessionFingerprinter} from '../dist/desktop/main/items/tombstones.mjs';
import {handoffBrief,handoffQuery} from '../dist/desktop/main/steward-handoff.mjs';
import {StewardStore} from '../dist/desktop/main/steward.mjs';

const now=Date.parse('2026-11-28T15:00Z');
function fixture(t,path=':memory:'){
  const db=openWorkspace(path);t.after(()=>{if(db.isOpen)db.close();});
  const allowed=['codex','dsh'].map(provider=>({provider,profile:'test',root:'C:/test/'+provider}));
  const flow=new FlowStore(db,()=>allowed);
  for(const s of allowed)db.prepare('INSERT OR IGNORE INTO index_source VALUES(?,?,?,?,?,?,?,?,1)').run(s.provider,'test','test','ready','local-log',5,'{}','[]');
  const item=(id,name,progress='',pinned=0,closed=0,n=5)=>db.prepare('INSERT INTO work_item(id,name,search_name,intent,confirmed_progress,updated_at,at_hand,closed) VALUES(?,?,?,?,?,?,?,?)').run(id,name,name,'准备给朋友试用',progress,n,pinned,closed);
  const add=(provider,nativeId,stamp,bind,take=false)=>{
    const r={provider,profile:'test',nativeId};
    db.prepare('INSERT INTO session_directory(origin,profile,native_id,configured_profile,title,updated_at,visibility,cwd,last_seen) VALUES(?,?,?,?,?,?,?,?,5)')
      .run(provider,r.profile,nativeId,'test','溪谷的开发','2026-11-'+stamp+'T10:00Z','local-log','C:/test/溪谷');
    if(bind){const args=[bind,provider,r.profile,nativeId];db.prepare('INSERT INTO work_item_session VALUES(?,?,?,?)').run(...args);
      if(take)db.prepare('INSERT INTO work_item_takeover VALUES(?,?,?,?)').run(...args);}
    return r;
  };
  return {db,allowed,item,add,brief:(name)=>handoffBrief(db,flow,name?{name}:{},now)};
}
test('recognizes only explicit local handoff questions and exact named lookup',()=>{
  for(const q of ['工作交接简报','看看我的交接简报','我上次做到哪了？','接下来该接着做什么','/handoff'])assert.deepEqual(handoffQuery(q),{},q);
  assert.deepEqual(handoffQuery('交接简报：溪谷'),{name:'溪谷'});
  for(const q of ['帮我给他写一份交接简报','交接简报：溪谷\n发送给同事','昨天的短信里有「工作交接简报」','介绍电脑如何工作'])assert.equal(handoffQuery(q),null,q);
});
test('work item is the source of progress; newer explicit activity is not the designated takeover or a completion',t=>{
  const f=fixture(t);f.item('a','溪谷','通过了离线校验');const primary=f.add('codex','a','20','a',true);
  f.db.prepare('UPDATE work_item SET next_step=?,blocker=? WHERE id=?').run('邀请两位试用','等待对方确认','a');
  f.add('dsh','b','26','a');f.add('codex','c','28',null);
  const {reply,links}=f.brief();assert.match(reply,/已确认进展（事项档案）：通过了离线校验/);
  assert.match(reply,/下一步（事项档案）：邀请两位试用/);assert.match(reply,/阻碍（事项档案）：等待对方确认/);
  assert.match(reply,/最近活动（已关联会话）：DSH.*仅表示有活动/);assert.match(reply,/你指定的 Codex 接手会话/);
  assert.deepEqual(links.map(l=>l.ref),[primary]);assert.doesNotMatch(reply,/溪谷的开发/);
});
test('revocation, stale/archived sessions, account changes, forgotten and future activity fail closed',t=>{
  const f=fixture(t);f.item('a','溪谷');
  const a=f.add('codex','a','25','a',true),b=f.add('dsh','b','26','a');
  assert.deepEqual(f.brief().links.map(l=>l.ref),[a]);f.allowed.shift();
  assert.deepEqual(f.brief().links.map(l=>l.ref),[b]);
  for(const [sql,restore] of [
    ["UPDATE index_source SET active_profile='other' WHERE provider='dsh'","UPDATE index_source SET active_profile='test' WHERE provider='dsh'"],
    ["UPDATE session_directory SET archived=1","UPDATE session_directory SET archived=0"],
    ["UPDATE session_directory SET last_seen=0","UPDATE session_directory SET last_seen=5"],
    ["UPDATE session_directory SET updated_at='2027-01-01'","UPDATE session_directory SET updated_at='2026-11-26T10:00Z'"]
  ]){f.db.exec(sql);assert.deepEqual(f.brief().links,[]);f.db.exec(restore);}
  f.db.prepare('INSERT INTO forgotten_session VALUES(?)').run(sessionFingerprinter(f.db)(b.provider,b.profile,b.nativeId));
  const res=f.brief();assert.deepEqual(res.links,[]);assert.match(res.reply,/不能从会话时间推断/);assert.match(res.reply,/暂无可核实时间/);
  assert.match(res.reply,/不代表没有阻碍/);
});
test('empty, pinned order, bounded result, closed and ambiguous names are explicit',t=>{
  const f=fixture(t);assert.match(f.brief().reply,/没有未关闭/);
  f.item('done','已关闭事项','禁止复述',1,1);assert.doesNotMatch(f.brief().reply,/禁止复述/);assert.match(f.brief('已关闭事项').reply,/不列为待办/);
  for(const [id,name,pin] of [['1','第一项',0],['2','同名项',0],['3','同名项',0],['4','置顶项',1]])f.item(id,name,'',pin);
  const brief=f.brief();assert.ok(brief.reply.indexOf('置顶项')<brief.reply.indexOf('第一项'));assert.match(brief.reply,/还有其他未关闭事项/);
  assert.match(f.brief('同名项').reply,/没有合并/);assert.match(f.brief('不匹配').reply,/没有找到/);
});
test('reopening workspace returns the corrected progress and suppresses closed work; snapshots are excluded from provider history',t=>{
  const dir=mkdtempSync(join(tmpdir(),'o-handoff-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'w.sqlite');let f=fixture(t,path);f.item('a','溪谷','初稿');f.item('b','第二项');
  const assistant=new StewardStore(':memory:');try{const r=f.brief();assistant.localReply('工作交接简报',r.reply,r.links);
    assert.equal(assistant.messages().at(-1).origin.kind,'local');assert.deepEqual(assistant.messages(0),[]);
  }finally{assistant.db.close();}
  f.db.exec("UPDATE work_item SET confirmed_progress='修订完成' WHERE id='a'; UPDATE work_item SET closed=1 WHERE id='b'");f.db.close();
  f=fixture(t,path);try{const r=f.brief();assert.match(r.reply,/修订完成/);assert.doesNotMatch(r.reply,/初稿|第二项/);}
  finally{f.db.close();}
});
