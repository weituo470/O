import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {dirname,join,relative} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,writeFileSync,mkdtempSync,realpathSync,rmSync,linkSync,symlinkSync} from 'node:fs';
import {scanAntigravityTopicMetadata as scan} from '../dist/desktop/main/antigravity-topic-metadata.mjs';

const match=s=>/(?:名片|business[ _-]*cards?)/iu.test(s)?{score:65,term:'名片',partial:true}:null;
const yes=()=>true;
function fixture(t){
  const parent=realpathSync(tmpdir()),root=mkdtempSync(join(parent,'o-agy-topic-'));
  const db=new DatabaseSync(join(root,'conversation_summaries.db'));
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,title TEXT,nesting_depth INTEGER,killed INTEGER,preview TEXT,raw_summary TEXT)');
  const source={provider:'antigravity',profile:'fixture',root};
  function row(title,preview='无关预览',depth=0,killed=0) {
    const nativeId=randomUUID();
    db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?)').run(nativeId,title,depth,killed,preview,'只在正文有：名片');
    return {nativeId,title:title??'',profile:'fixture',at:'2026-01-02'};
  }
  function file(session,name,body='body-only business card'){
    const p=join(root,'brain',session.nativeId,...name.split('/'));mkdirSync(dirname(p),{recursive:true});writeFileSync(p,body);return p;
  }
  t.after(()=>{db.close();assert.match(relative(parent,realpathSync(root)),/^o-agy-topic-[0-9a-z]+$/i);rmSync(root,{recursive:true,force:true,maxRetries:6,retryDelay:150});});
  return {source,row,file,db};
}
test('scoped evidence groups unrelated titles by native ID, roots before nested tests, never bodies or raw_summary',async t=>{
  const {source,row,file}=fixture(t);
  const a=row('海外服务'),b=row('报告调整'),c=row(null,'名片：机密预览的其他部分不应返回'),d=row('其它'),k=row('停用',null,0,1),n=row('嵌套',null,1),notVisible=row('不在索引');
  for(const f of ['business_card.html','business_card_front.png','business_card_back_final.jpg','business_card_back_v2.jpg','business_card_showcase.md','business_card.txt'])file(a,f);
  for(const f of ['scratch/card_test/测试-电子名片-正面.png','scratch/card_test/测试-电子名片-背面.png'])file(b,f);
  for(const f of ['card_layout.png','design.png','notes.md','.hidden/business_card.png','scratch/chats/business_card.png','workspaces/business_card.png'])file(d,f);
  for(const s of [k,n,notVisible])file(s,'business_card.html');
  const r=await scan(source,[d,b,a,c,n,k,{...notVisible,profile:'wrong'}],match,yes);
  assert.deepEqual(r.matches.map(x=>x.nativeId),[a.nativeId,b.nativeId,c.nativeId]);
  assert.deepEqual(new Set(r.matches[0].nameHits),new Set(['business_card.html','business_card_front.png','business_card_back_final.jpg']));
  assert.equal(r.matches[1].nameHits.length,2);assert.ok(r.matches[1].nameHits.every(n=>n.startsWith('scratch/card_test/')));
  assert.equal(r.matches[2].previewTerm,'名片');assert.deepEqual(r.matches[2].nameHits,[]);
  assert.equal(r.previews,4);assert.doesNotMatch(JSON.stringify(r),/机密预览|body-only|只在正文/);
});
test('a scratch pair cannot displace three real deliverables; similarly named shapes are not paired',async t=>{
  const {source,row,file}=fixture(t),a=row('旧标题'),b=row('另一条');
  for(const name of ['business_card.html','business_card.pdf','business_card.md','scratch/card_test/business_card_front.png','scratch/card_test/business_card_back.png'])file(a,name);
  for(const name of ['business_card.html','business_card.md','business_card_background_long_name.png','business_card_front_long_name.png'])file(b,name);
  const {matches}=await scan(source,[a,b],match,yes);
  assert.deepEqual(new Set(matches.find(h=>h.nativeId===a.nativeId).nameHits),new Set(['business_card.html','business_card.pdf','business_card.md']));
  assert.ok(matches.find(h=>h.nativeId===b.nativeId).nameHits.includes('business_card.md'),'background is not the back of a card');
});
test('revocation mid-scan discards already found hits and counts; missing or another-provider roots fail closed',async t=>{
  const {source,row,file}=fixture(t),a=row('第一条'),b=row('第二条');file(a,'business_card.html');
  let calls=0;const r=await scan(source,[a,b],match,()=>++calls<=3);
  assert.equal(r.partial,true);assert.deepEqual([r.matches,r.names,r.previews],[[],0,0]);
  for(const s of [{...source,root:join(source.root,'no-source')},{...source,provider:'codex'}]){
    assert.deepEqual(await scan(s,[a],match,yes),{matches:[],names:0,previews:0,partial:true});
  }
});
test('linked artifacts, stale titles, malformed IDs and view-backed preview stores cannot supply evidence',async t=>{
  const {source,row,file,db}=fixture(t),a=row('当前标题','名片'),b=row('正常');
  const filePath=file(b,'safe.txt');linkSync(filePath,join(dirname(filePath),'business_card.html'));
  const r=await scan(source,[{...a,title:'旧标题'},b,{...a,nativeId:'../evil'}],match,yes);
  assert.deepEqual(r.matches,[]);assert.equal(r.partial,true);
  db.exec('ALTER TABLE conversation_summaries RENAME TO original; CREATE VIEW conversation_summaries AS SELECT * FROM original');
  assert.deepEqual(await scan(source,[a],match,yes),{matches:[],names:0,previews:0,partial:true});
});
test('directory junctions cannot borrow a different session\'s products; losing a title invalidates old labels',async t=>{
  const {source,row,file,db}=fixture(t),a=row('一'),b=row('二');
  file(a,'scratch/anchor.png');const elsewhere=dirname(file(b,'business_card.png'));
  try{symlinkSync(elsewhere,join(source.root,'brain',a.nativeId,'scratch','exports'),process.platform==='win32'?'junction':'dir');}
  catch(e){if(e.code!=='EPERM'&&e.code!=='EACCES')throw e;return t.skip('sandbox does not permit making the synthetic junction');}
  db.prepare('UPDATE conversation_summaries SET title=NULL,preview=? WHERE conversation_id=?').run('名片',b.nativeId);
  const r=await scan(source,[a,b],match,yes);
  assert.deepEqual(r.matches,[]);assert.equal(r.partial,true);
});
