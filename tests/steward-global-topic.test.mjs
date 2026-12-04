import assert from 'node:assert/strict';
import test from 'node:test';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {searchStewardGlobalTopic} from '../dist/desktop/main/steward-global-topic.mjs';
import {sessionFingerprinter} from '../dist/desktop/main/items/tombstones.mjs';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {randomUUID} from 'node:crypto';

const query='灯塔慢慢';
function fixture(t){
  const db=openWorkspace(':memory:');t.after(()=>db.close());
  const sources=['codex','dsh'].map(provider=>({provider,profile:'p',root:'/fixture/'+provider}));
  for(const {provider} of sources)db.prepare('INSERT INTO index_source(provider,configured_profile,active_profile,status,scope,last_scan,files,issues,enabled) VALUES(?,?,?,?,?,100,?,?,1)').run(provider,'p','p','ready','index','{}','[]');
  const insert=db.prepare('INSERT INTO session_directory(origin,configured_profile,profile,native_id,title,cwd,updated_at,last_seen,archived) VALUES(?,?,?,?,?,?,?,?,?)');
  function add(id,title,p='codex',cwd=null,last=100,archived=0){
    insert.run(p,'p','p',id,title,cwd,'2026-10-01T08:00:00Z',last,archived);
    return {provider:p,profile:'p',nativeId:id};
  }
  const ask=(options={})=>searchStewardGlobalTopic(db,sources,query,options);
  return {db,add,ask};
}
test('scope is all tools: same native ID in two providers is not merged; high confidence precedes near names and search requests',async t=>{
  const f=fixture(t),a=f.add('id-1',query),b=f.add('id-1',query,'dsh'),c=f.add('id-2','灯塔进度汇总');
  f.add('id-3','帮我找灯塔慢慢的会话');f.add('id-4','慢慢地走');f.db.exec('PRAGMA query_only=ON');
  const result=await f.ask();assert.deepEqual(result.links.map(l=>l.ref),[a,b,c]);assert.ok(result.proof.strong);
  assert.match(result.reply,/标题只匹配主题中的「灯塔」，未命中全名/u);
  assert.doesNotMatch(result.reply,/慢慢地走|帮我找灯塔慢慢/u);
});
test('one distinctive whole word offers a candidate from title, directory leaf or existing posting without claiming the complete name',async t=>{
  const f=fixture(t),body=f.add('s','视觉工作室','dsh'),title=f.add('t','灯塔平台'),dir=f.add('d','台架验证','codex','/fixture/灯塔测试工作区');
  f.add('not-a-leaf','未匹配','codex','/灯塔慢慢/无关路径');f.add('weak','慢慢');f.add('ad','慢慢的壁纸');
  const r=await f.ask({bodyRefs:[],bodySources:['dsh'],bodyAnchorRefs:[{ref:body,term:'灯塔'}]});
  assert.deepEqual(r.links.map(l=>l.ref),[title,dir,body]);assert.equal(r.proof.strong,false);
  assert.match(r.reply,/没有足够依据确认/u);assert.match(r.reply,/本人发言词索引只命中「灯塔」/u);
  assert.doesNotMatch(r.reply,/分别提到|本人发言词索引命中「灯塔慢慢」|未匹配|慢慢的壁纸/u);
  assert.deepEqual(r.proof.body,[body]);assert.deepEqual(r.proof.anchorBody,[{ref:body,term:'灯塔'}]);assert.deepEqual(r.proof.weakBody,[]);
});
test('weak posting stays weak in the proof when an independent exact title makes the session itself strong',async t=>{
  const f=fixture(t),one=f.add('1',query),two=f.add('2','每周进展','dsh');
  const r=await f.ask({bodySources:['codex','dsh'],bodyRefs:[two],bodyWeakRefs:[one]});
  assert.equal(r.proof.strong,true);assert.deepEqual(r.proof.body,[one,two]);assert.deepEqual(r.proof.weakBody,[one]);
  assert.match(r.reply,/未证实完整名称/u);assert.match(r.reply,/本人发言词索引命中「灯塔慢慢」/u);
});
test('all forms of posting evidence require a current source and explicit body grant; stamps, archive and tombstones guard metadata too',async t=>{
  const f=fixture(t),a=f.add('a','第一'),b=f.add('b','第二'),c=f.add('c','第三'),
    old=f.add('o','灯塔旧资料','codex',null,99),arch=f.add('x','灯塔慢慢','codex',null,100,1),gone=f.add('g',query,'dsh');
  f.db.prepare('INSERT INTO forgotten_session VALUES(?)').run(sessionFingerprinter(f.db)(gone.provider,gone.profile,gone.nativeId));
  for(const bodySources of [[],['dsh']]){
    const result=await f.ask({bodySources,bodyRefs:[a,old,arch,gone],bodyWeakRefs:[b],bodyAnchorRefs:[{ref:c,term:'灯塔'}]});
    assert.deepEqual(result.links,[]);assert.deepEqual(result.proof.body,[]);assert.equal(result.proof.strong,false);
  }
  assert.deepEqual((await f.ask({bodyRefs:[],bodySources:['codex'],bodyAnchorRefs:[{ref:c,term:'慢慢'},{ref:c,term:'未授权内容'}]})).links,[]);
  const stale=await f.ask({bodyRefs:[a],bodySources:['codex'],isCurrent:()=>false});assert.match(stale.reply,/变化/u);assert.deepEqual(stale.links,[]);
});
test('authorized metadata anchors from previews and artifact filenames remain weak and do not leak neighboring preview or file content',async t=>{
  const f=fixture(t),base=realpathSync(tmpdir()),root=mkdtempSync(join(base,'o-global-evidence-')),provider='antigravity';
  const native=new DatabaseSync(join(root,'conversation_summaries.db'));
  t.after(()=>{native.close();assert.match(relative(base,realpathSync(root)),/^o-global-evidence-[a-z0-9]+$/iu);rmSync(root,{force:true,recursive:true});});
  native.exec('CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,title TEXT,preview TEXT,nesting_depth INTEGER,killed INTEGER)');
  f.db.prepare('INSERT INTO index_source VALUES(?,?,?,?,?,?,?,?,1)').run(provider,'p','p','ready','desktop-index',100,'{}','[]');
  const source={provider,profile:'p',root};
  const add=(title,sample,filename)=>{
    const id=randomUUID();native.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,0,0)').run(id,title,sample);
    f.add(id,title,provider);const dir=join(root,'brain',id);mkdirSync(dir,{recursive:true});
    if(filename)writeFileSync(join(dir,filename),'FULL_BODY_PRIVATE');return id;
  };
  const p=add('早期讨论','关于灯塔透镜的 PRIVATE-SAMPLE-XYZ 记录'),c=add('周末记录','','灯塔交付图.png');add('无关讨论','我慢慢核对了','慢慢.png');
  const ask=(allow)=>searchStewardGlobalTopic(f.db,[source],query,{canReadMetadata:()=>allow});
  assert.deepEqual((await ask(false)).links,[]);
  const r=await ask(true);assert.equal(r.proof.strong,false);assert.ok(r.proof.metadata);
  assert.deepEqual(r.links.map(l=>l.ref.nativeId).sort(),[p,c].sort());assert.match(r.reply,/产物文件名部分匹配：灯塔交付图.png/u);
  assert.match(r.reply,/预览部分匹配「灯塔」/u);assert.doesNotMatch(r.reply,/PRIVATE|无关讨论/u);
});
