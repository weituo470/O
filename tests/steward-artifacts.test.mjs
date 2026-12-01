import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {link,mkdir,mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {artifactIntent,formatArtifactReply,lookupArtifacts} from '../dist/desktop/main/steward-artifacts.mjs';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {ArtifactAccess} from '../dist/desktop/main/steward-artifact-access.mjs';
import {sourceConsentGenerationKey} from '../dist/desktop/main/sources/permissions.mjs';

const question='上次反重力会话里有关于orion 12倍订阅权益的，麻烦你查找相关文档';
test('filename grants cannot follow a reconnected or replaced source; listing state reads no file or session index',()=>{
  const db=openWorkspace(':memory:');let sources=[{provider:'antigravity',profile:'main',root:'test-only'}];
  try{
    const a=new ArtifactAccess(db,()=>sources,()=>assert.fail('must not enumerate'));
    assert.equal(a.view(question).enabled,false);a.grant(a.stamp());assert.equal(a.view(question).enabled,true);
    const first=a.stamp();
    db.prepare('INSERT OR REPLACE INTO workspace_meta(key,value) VALUES(?,?)').run(sourceConsentGenerationKey('antigravity'),randomUUID());
    assert.equal(a.view(question).enabled,false);assert.throws(()=>a.grant(first));
    a.grant(a.stamp());sources=[{...sources[0],root:'another-test-root'}];assert.equal(a.allows(),false);
    sources=[];assert.equal(a.view(question).available,false);a.revoke();assert.equal(a.allows(),false);
  }finally{db.close();}
});
test('many long paths fit in one answer without truncating a path into a fake location',()=>{
  const path='C:/'+('folder/'.repeat(120))+'file.md';
  const reply=formatArtifactReply({status:'found',topic:'Orion',scanned:8,partial:false,hits:Array.from({length:8},(_,i)=>({
    name:'研究'+i+'a'.repeat(176)+'.md',path,title:'长'.repeat(150),basis:'filename',updatedAt:'2026-11-30',nativeId:randomUUID(),profile:'a'}))});
  assert.ok(reply.length<2900);assert.ok(reply.includes('在文件夹中显示'));assert.ok(!reply.includes('folder/'));
});
async function fixture(t){
  const temp=await realpath(tmpdir()),p=await mkdtemp(join(temp,'o-artifact-'));
  t.after(async()=>{const v=await realpath(p);assert.equal(dirname(v),temp);assert.match(basename(v),/^o-artifact-[a-z\d]+$/iu);await rm(v,{force:true,recursive:true});});
  const root=join(p,'approved'),brain=join(root,'brain'),s={provider:'antigravity',profile:'primary',root};
  await mkdir(brain,{recursive:true});const sessions=[];
  async function session(title,opts={}){
    const id=randomUUID(),dir=join(brain,id);await mkdir(dir);
    sessions.push({provider:'antigravity',profile:'primary',nativeId:id,stale:false,archived:false,compressed:false,visibility:'local-visible',title,
      updatedAt:'2026-11-25T00:00:00.000Z',...opts});
    return {dir,id};
  }
  return {p,root,brain,s,sessions,session,opts:{sources:[s],sessions,granted:()=>true}};
}
test('artifact intent extracts the mixed-language fixture topic without routing unrelated locate or writing requests',()=>{
  assert.deepEqual(artifactIntent(question),{topic:'orion 12倍订阅权益',provider:'antigravity'});
  assert.deepEqual(artifactIntent('帮我找纸工坊的输出文件'),{topic:'纸工坊',provider:'any'});
  for(const s of ['找找最新会话在哪','雾灯集市最新开发进度是谁负责','请写一份如何找文件的报告'])assert.equal(artifactIntent(s),null);
});
test('real fixture: return existing files and exact owner; distinguish title candidates from filename evidence',async t=>{
  const f=await fixture(t), relevant=await f.session('Orion 12× 订阅权益对照'), untitled=await f.session('临时研究');
  const p=join(relevant.dir,'orion-12x-subscription-benefits.pdf'),generic=join(relevant.dir,'walkthrough.md');
  await writeFile(p,'synthetic-private-bytes');await writeFile(generic,'synthetic-private-bytes');
  await writeFile(join(untitled.dir,'Orion_12x_subscription_benefits.docx'),'');
  for(const file of ['Orion 2倍订阅权益.md','Orion 112x subscription benefits.txt','transcript.txt','orion_12x_credentials.md','.env','data.json'])
    await writeFile(join(relevant.dir,file),'');
  const r=await lookupArtifacts(question,f.opts);assert.equal(r.status,'found');assert.equal(r.scanned,2);
  assert.deepEqual(r.hits.map(x=>[x.basis,x.nativeId]),[['both',relevant.id],['filename',untitled.id],['session',relevant.id]]);
  assert.equal(r.hits[0].path,p);assert.equal(r.hits[2].path,generic);
  assert.match(formatArtifactReply(r),/仅会话标题匹配/);assert.doesNotMatch(JSON.stringify(r),/synthetic-private-bytes/);
});
test('matching body text, unindexed or revoked sessions, nested paths, inappropriate file types and external links are not file evidence',async t=>{
  const f=await fixture(t),v=await f.session('无关会话'),a=await f.session('Orion 12倍订阅权益',{stale:true}),wrong=await f.session('Orion 12倍订阅权益',{profile:'other'});
  const unindexed=join(f.brain,randomUUID()),inner=join(v.dir,'.system_generated'),outside=join(f.p,'outside');
  for(const d of [unindexed,inner,outside])await mkdir(d);
  const name='Orion 12倍订阅权益.md';for(const d of [a.dir,wrong.dir,unindexed,inner,outside])await writeFile(join(d,name),'');
  await writeFile(join(v.dir,'notes.md'),'Orion 12倍订阅权益');
  await link(join(outside,name),join(v.dir,name));
  f.sessions.push({...f.sessions[0],nativeId:'../outside'});
  const r=await lookupArtifacts(question,{...f.opts,terms:['notes','outside','../outside']});
  assert.equal(r.status,'no-match');assert.equal(r.scanned,1);assert.deepEqual(r.hits,[]);
});
test('a junction posing as the indexed session directory cannot expose a matching external file',async t=>{
  const f=await fixture(t),outside=join(f.p,'outside'),id=randomUUID();
  await mkdir(outside);await writeFile(join(outside,'Orion 12倍订阅权益.md'),'');
  try{await symlink(outside,join(f.brain,id),process.platform==='win32'?'junction':'dir');}
  catch(e){if(e.code==='EPERM'||e.code==='EACCES'){t.skip('Sandbox does not allow creating a synthetic directory link');return;}throw e;}
  f.sessions.push({provider:'antigravity',profile:'primary',nativeId:id,stale:false,archived:false,compressed:false,visibility:'local-visible',
    title:'Orion 12倍订阅权益',updatedAt:'2026-11-25T00:00:00.000Z'});
  const r=await lookupArtifacts(question,f.opts);assert.equal(r.status,'unavailable');assert.deepEqual(r.hits,[]);assert.equal(r.scanned,0);
});
test('requires fresh separate permission and never falls back to a different provider or root',async t=>{
  const f=await fixture(t),v=await f.session('Orion 12倍订阅权益');
  await writeFile(join(v.dir,'walkthrough.md'),'');
  assert.equal((await lookupArtifacts(question,{...f.opts,granted:()=>false})).status,'unauthorized');
  assert.equal((await lookupArtifacts(question,{...f.opts,sources:[]})).status,'unavailable');
  assert.equal((await lookupArtifacts('帮我找 Claude 里关于 Orion 订阅的报告',f.opts)).status,'unsupported');
  assert.equal((await lookupArtifacts('帮我找到相关输出文件',f.opts)).status,'clarify');
  let reads=0;const r=await lookupArtifacts(question,{...f.opts,granted:()=>++reads<=4});
  assert.equal(r.status,'unauthorized');assert.equal(r.scanned,0);assert.deepEqual(r.hits,[]);
});
