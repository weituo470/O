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
