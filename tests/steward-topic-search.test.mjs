import assert from 'node:assert/strict';
import test from 'node:test';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {searchStewardSessionTopic,topicLinksVisible} from '../dist/desktop/main/steward-topic-search.mjs';
import {sessionFingerprinter} from '../dist/desktop/main/items/tombstones.mjs';

const ag='antigravity',id=(n)=>'cafecafe-0000-4000-8000-'+String(n).padStart(12,'0');
function fixture(t){
  const db=openWorkspace(':memory:');t.after(()=>db.close());
  const src=(provider,profile)=>({provider,profile,root:'/unused-fixture-root/'+profile});
  const sources=[src(ag,'ag-1'),src('codex','cx-1')];
  function setup(provider,profile,active=profile,status='ready',enabled=1){
    db.prepare('INSERT OR REPLACE INTO index_source(provider,configured_profile,active_profile,status,scope,last_scan,files,issues,enabled) VALUES(?,?,?,?,?,100,?,?,?)')
      .run(provider,profile,active,status,'desktop-index','{}','[]',enabled);
  }
  setup(ag,'ag-1');setup('codex','cx-1');
  const put=db.prepare('INSERT INTO session_directory(origin,configured_profile,profile,native_id,title,updated_at,last_seen,archived) VALUES(?,?,?,?,?,?,?,?)');
  function add(n,title,{provider=ag,configured='ag-1',profile=configured,date='2026-10-01T08:00:00Z',last=100,archived=0}={}){
    return put.run(provider,configured,profile,id(n),title,date,last,archived);
  }
  const ask=(topic='名片设计',provider=ag,approved=sources)=>searchStewardSessionTopic(db,approved,{topic,provider});
  return {db,src,sources,setup,add,ask};
}
test('provider-scoped title search reaches older titles beyond the first 2,501 sessions; Chinese and English evidence has exact independent refs',t=>{
  const f=fixture(t);
  f.db.exec('BEGIN');
  for(let n=100;n<2700;n++)f.add(n,'迭代任务 '+n);
  f.add(1,'名片设计');f.add(2,'Studio Business-Card Design',{date:'2025-06-01T00:00:00Z'});
  f.add(3,'BusinessCard Layout',{date:'2024-01-01T00:00:00Z'});
  f.add(4,'Card UI design');f.add(5,'The Business Cardinal Design');
  f.add(6,'名片设计 不同工具',{provider:'codex',configured:'cx-1'});
  f.db.exec('COMMIT');
  const hit=f.ask();
  assert.deepEqual(hit.links.map(l=>l.ref),[1,2,3].map(n=>({provider:ag,profile:'ag-1',nativeId:id(n)})));
  assert.deepEqual(hit.links.map(l=>l.title),['名片设计','Studio Business-Card Design','BusinessCard Layout']);
  assert.match(hit.reply,/3 条/u);assert.match(hit.reply,/标题依据：「business card」/u);assert.match(hit.reply,/2605 个有效会话标题/u);
  assert.match(hit.reply,/③ BusinessCard Layout\n主题线索（仅部分匹配）/u);
  assert.match(hit.reply,/未搜索正文/u);assert.doesNotMatch(hit.reply,/不同工具|Cardinal|Card UI|截图/u);
});
test('do not discard distinguishing topic modifiers or turn generic design/card into an identity; other topics work too',t=>{
  const f=fixture(t);
  f.add(1,'Business Cards');f.add(2,'Coffee Logo Design');f.add(3,'咖啡店 · LOGO');f.add(4,'游戏海报');f.add(5,'Another poster');
  assert.deepEqual(f.ask('咖啡店标志设计').links.map(x=>x.ref.nativeId),[id(3)]);
  assert.equal(f.ask('金融名片设计').links.length,0);assert.equal(f.ask('Not Found').links.length,0);
  assert.deepEqual(f.ask('海报').links.map(l=>l.ref.nativeId),[id(4),id(5)]);
});
test('never project archived, stale, tombstoned, wrong active profile, old grant, untitled or unavailable rows',t=>{
  const f=fixture(t);f.add(1,'可核对名片');f.add(2,'存档名片',{archived:1});f.add(3,'过期名片',{last:99});
  f.add(4,'忘记名片');f.db.prepare('INSERT INTO forgotten_session VALUES(?)').run(sessionFingerprinter(f.db)(ag,'ag-1',id(4)));
  f.add(5,'另一账户名片',{profile:'other'});f.add(6,'旧授权名片',{configured:'ag-old'});
  f.setup(ag,'ag-old');f.add(7,null);f.add(8,'假\u202e名片');
  const hit=f.ask();assert.deepEqual(hit.links.map(l=>l.ref.nativeId),[id(1)]);
  assert.doesNotMatch(hit.reply,/另一账户|忘记名片|存档名片|过期名片|旧授权名片/u);assert.match(hit.reply,/1 个有效/u);
  f.setup(ag,'ag-1','ag-1','unavailable');assert.match(f.ask().reply,/不可用/u);assert.equal(f.ask().links.length,0);
  f.setup(ag,'ag-1','other');assert.equal(f.ask().links.length,0);
  assert.match(f.ask('名片设计',ag,[]).reply,/未接入或已停用/u);
  f.setup(ag,'ag-1','ag-1','ready',0);assert.equal(f.ask().links.length,0);
});
test('no hit distinguishes partial coverage, unavailable grant and never-indexed sources; no claims about unsearched chat bodies',t=>{
  const f=fixture(t);f.setup(ag,'ag-1','ag-1','partial');f.add(1,'第三轮迭代');
  const miss=f.ask();assert.deepEqual(miss.links,[]);assert.match(miss.reply,/仅在正文中提到/u);assert.match(miss.reply,/索引不完整/u);
  const pending=f.ask('名片',ag,[f.src(ag,'new-index')]);assert.deepEqual(pending.links,[]);assert.match(pending.reply,/还没有可用的本机索引/u);
});
test('ranking and cap are stable across the entire scope; matching titles never become another session ID',t=>{
  const f=fixture(t);
  f.add(1,'名片设计',{date:'2026-09-01'});f.add(2,'名片设计',{date:'2026-09-02'});
  f.add(3,'团队名片设计');f.add(4,'名片 · 初版');f.add(5,'名片设计资料');
  const hit=f.ask();assert.equal(hit.links.length,3);assert.deepEqual(hit.links.map(l=>l.ref.nativeId),[id(2),id(1),id(3)]);
  assert.match(hit.reply,/5 条.*3 条/u);
});
test('history ref revalidation is read-only and requires original provider, account, native ID, title, grant, current scan, archive and forget state',t=>{
  const f=fixture(t);f.add(1,'Business Cards');f.add(2,'Business Cards');
  f.db.exec('PRAGMA query_only=ON');
  const links=f.ask().links,check=()=>topicLinksVisible(f.db,f.sources,links);
  assert.equal(check(),true);assert.equal(topicLinksVisible(f.db,[],links),false);
  assert.equal(topicLinksVisible(f.db,f.sources,[{title:'Renamed',ref:links[0].ref}]),false);
  assert.equal(topicLinksVisible(f.db,f.sources,[{title:links[0].title,ref:{...links[0].ref,nativeId:id(3)}}]),false);
  f.db.exec('PRAGMA query_only=OFF');
  for(const mutation of ['archived=1','last_seen=99',"title='Renamed'"]){
    f.db.exec('SAVEPOINT stale');try{f.db.prepare('UPDATE session_directory SET '+mutation+' WHERE native_id=?').run(id(1));assert.equal(check(),false);}
    finally{f.db.exec('ROLLBACK TO stale; RELEASE stale');}
  }
  f.db.prepare('INSERT INTO forgotten_session VALUES(?)').run(sessionFingerprinter(f.db)(ag,'ag-1',id(2)));assert.equal(check(),false);
  f.db.exec('DELETE FROM forgotten_session');f.setup(ag,'ag-1','other');assert.equal(check(),false);
  f.setup(ag,'ag-1','ag-1','ready',0);assert.equal(check(),false);
});
