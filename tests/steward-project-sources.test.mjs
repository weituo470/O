import test from 'node:test';import assert from 'node:assert/strict';import{mkdtempSync,mkdirSync,writeFileSync,symlinkSync,realpathSync}from'node:fs';
import{tmpdir}from'node:os';import{join}from'node:path';import{registeredSources,addRegistered}from'../dist/desktop/main/steward-project-sources.mjs';import{buildPortfolio,portfolioReply}from'../dist/desktop/main/steward-portfolio.mjs';
test('registered archives: known fields and top-level docs, not private paths, links, commands or nested source files',()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'all-project-sources-'))),proj=join(root,'desk','alpha'),outside=join(root,'personal');
 mkdirSync(proj,{recursive:true});mkdirSync(outside);
 writeFileSync(join(proj,'README.md'),'# Sample\nA useful local overview of a synthetic notebook.');
 writeFileSync(join(outside,'STATUS.md'),'An outside confidential description excluded.');
 const registry=join(root,'projects.json');writeFileSync(registry,JSON.stringify({projects:[{name:'Alpha',path:proj,lastTask:'已完成本地展示',resumeCommand:'never-visible',note:'not-allowed'},
 {name:'Other',path:outside}]}));
 const r=registeredSources(registry,[join(root,'desk')]);assert.equal(r.entries.length,2);assert.equal(r.readFiles,1);
 assert.doesNotMatch(JSON.stringify(r),/never-visible|not-allowed|outside confidential/);
 const p=buildPortfolio({lanes:[]},[{project:'Alpha',facet:'longGoal',text:'长期维护并公开展示'}],m=>addRegistered(m,r));
 const dossier=portfolioReply('我为什么做 Alpha？',p);assert.match(dossier,/文件记录/);assert.match(dossier,/长期维护/);assert.equal(p.projects.filter(p=>p.name==='Alpha').length,1);
});
test('two distinct registered projects sharing a directory retain their own names and notes, never inherit ambiguous conversations',()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'all-registry-ambiguity-'))),shared=join(root,'shared'),solo=join(root,'solo');
 mkdirSync(shared);mkdirSync(solo);writeFileSync(join(shared,'README.md'),'# Shared directory\nThis note describes the complete workspace.');
 const registry=join(root,'projects.json');writeFileSync(registry,JSON.stringify({projects:[
  {name:'Tide',path:shared,lastTask:'Prepare the tide exhibit'},{name:'Cloud',path:shared,lastTask:'Write the cloud tutorial'},{name:'Stone',path:solo}]}));
 const r=registeredSources(registry,[root]),[a,,c]=r.entries;
 const session=n=>({provider:'codex',profile:'fixture',nativeId:'native-'+n,archived:false,stale:false});
 const observed=(id,name,n)=>({id,name,itemId:null,sessions:[session(n)],intent:'',progress:''});
 const map=buildPortfolio({lanes:[{id:'software',projects:[observed(a.folderKey,'shared',1),observed(c.folderKey,'solo',2)]}]},[],m=>addRegistered(m,r));
 const registered=map.projects.filter(x=>x.kind==='registered');
 assert.equal(registered.length,3);assert.equal(map.totalSessions,2);
 for(const [name,task,other] of [['Tide','tide exhibit','cloud tutorial'],['Cloud','cloud tutorial','tide exhibit']]){
   const p=registered.find(x=>x.name===name);
   assert.ok(p.id.startsWith('registry:'));assert.equal(p.sessions,0);assert.deepEqual(p.providers,[]);
   assert.ok(p.localEvidence.some(h=>h.text.includes(task)));assert.ok(!p.localEvidence.some(h=>h.text.includes(other)));
   assert.ok(p.localEvidence.some(h=>h.source.includes('共享目录')&&h.source.includes('README.md')));
 }
 assert.equal(registered.find(x=>x.name==='Stone').sessions,1);
 assert.equal(map.projects.find(x=>x.id===a.folderKey).kind,'observed');assert.equal(map.projects.find(x=>x.id===a.folderKey).sessions,1);
 assert.equal(addRegistered(map,r).projects.length,4); // repeat includes neither lost nor duplicate projects
});

test('a lookup uses the same unambiguous registry identity as the displayed project map; similar names are suggestions only',async()=>{
 const {lookupScope}=await import('../dist/desktop/main/steward-locate-context.mjs');
 const unique='workspace:abcd',shared='workspace:shared';
 const snapshot={lanes:[{id:'software',projects:[
  {id:unique+':view:software',canonicalId:unique,name:'desk-12'},
  {id:shared,canonicalId:shared,name:'shared-folder'}]}]};
 const projects=[{id:unique,name:'星图工坊',kind:'registered',sessions:2},
  {id:'registry:list-only',name:'杉木展厅',kind:'registered',sessions:0,facts:[{facet:'progress',text:'展厅首稿已交付'}]},
  {id:shared,name:'shared-folder',kind:'observed',sessions:1}];
 const map={projects},found=lookupScope('星图工坊',snapshot,map);
 assert.equal(found.snapshot.lanes[0].projects[0].name,'星图工坊');
 assert.equal(snapshot.lanes[0].projects[0].name,'desk-12');assert.ok(found.registered);
 const registryOnly=lookupScope('杉木展厅',snapshot,map);
 assert.ok(registryOnly.registered);assert.ok(!registryOnly.snapshot.lanes[0].projects.some(p=>p.name==='杉木展厅'));
 assert.equal(registryOnly.confirmedNote,'展厅首稿已交付');assert.equal(found.confirmedNote,undefined);
 for(const term of ['星图坊','星途工坊','星图工场坊']){
  const typo=lookupScope(term,snapshot,map);
  assert.deepEqual(typo.alternatives,['星图工坊']);assert.ok(!typo.snapshot.lanes[0].projects.some(p=>p.name===term));assert.equal(typo.registered,false);
 }
 assert.deepEqual(lookupScope('松针气球',snapshot,map).alternatives,[]);
});

test('a unique registry record exposes bounded and attributed progress leads, never a shared STATUS or a namesake fact',async()=>{
 const {lookupScope}=await import('../dist/desktop/main/steward-locate-context.mjs');
 const snap={lanes:[]}, hints=[
   {source:'README.md',text:'与进展无关的愿景'},{source:'项目登记 · 角色',text:'不能作为接手人'},
   {source:'项目登记 · 上次任务',text:'界面测试待做'},{source:'STATUS.md',text:'交互原型完成，待验收'},
   {source:'共享目录 STATUS.md · 归属未确认',text:'另一个项目的验收事实'}];
 const p={id:'registry:1',name:'雾灯集市',kind:'registered',sessions:0,localEvidence:hints};
 for(const [term,projects,want] of [['雾灯集市',[p],[hints[3],hints[2]]],
   ['雾灯集站',[p],[]],['雾灯集市',[p,{...p,id:'registry:2'}],[]],
   ['雾灯集市',[{...p,kind:'observed'}],[]]]){
   assert.deepEqual(lookupScope(term,snap,{projects}).sourceNotes,want);
 }
});
