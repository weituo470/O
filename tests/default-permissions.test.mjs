import test from 'node:test';
import assert from 'node:assert/strict';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';
import { SourceRegistry } from '../dist/desktop/main/sources/permissions.mjs';
import { localIO } from '../dist/desktop/main/sources/disk.mjs';

function fixture(t) {
  const temp=realpathSync(tmpdir()), base=mkdtempSync(join(temp,'all-default-roots-'));
  const dsh=join(base,'.dsh'),codex=join(base,'.codex'),grokbot=join(base,'Grok Bot');
  const paths={dsh,codex,grokbot};
  const db=openWorkspace(':memory:'),registry=new SourceRegistry(db,p=>paths[p]);
  let scans=0;
  const control={quiesce:async()=>{},replaceSources(){},refresh:async()=>{scans++;return true;}};
  const run=cmd=>registry.execute(cmd,control,()=>assert.fail('default setup must never invoke the chooser'));
  t.after(()=>{db.close();assert.equal(dirname(realpathSync(base)),temp);
    assert.match(basename(base),/^all-default-roots-[a-z0-9]+$/i);rmSync(base,{recursive:true,force:true});});
  return {base,paths,db,registry,control,run,scans:()=>scans};
}

test('discovery and prepare inspect fixed directories only, require one-shot consent; never replace an enabled source',async t=>{
  const f=fixture(t), {dsh,codex,grokbot}=f.paths;
  mkdirSync(join(dsh,'sessions'),{recursive:true});mkdirSync(join(codex,'archived_sessions'),{recursive:true});
  mkdirSync(grokbot); // unrelated lookalike, no local persistence marker
  const read=t.mock.method(localIO,'read',()=>assert.fail('read private content before consent'));
  const list=t.mock.method(localIO,'list',()=>assert.fail('enumerate private files before consent'));
  const result=await f.run({op:'discover-defaults'});
  assert.deepEqual(result,{enabled:[],draft:null,defaults:[
    {provider:'codex',directory:codex},{provider:'dsh',directory:dsh}]});
  await assert.rejects(f.run({op:'prepare-default',provider:'grokbot'}),/not found/);
  await assert.rejects(f.run({op:'discover-defaults',path:dsh}),/Unexpected/);
  await assert.rejects(f.run({op:'prepare-default',provider:'dsh',directory:codex}),/not available/);
  const {draft}=await f.run({op:'prepare-default',provider:'dsh'});
  assert.deepEqual(await f.run({op:'list'}),{enabled:[],draft:null});assert.equal(f.scans(),0);
  assert.equal(read.mock.callCount(),0);assert.equal(list.mock.callCount(),0);
  assert.equal(draft.directory,dsh);
  await assert.rejects(f.run({op:'enable',provider:'codex',token:draft.token}),/expired/);
  const enabled=await f.run({op:'enable',provider:'dsh',token:draft.token});assert.equal(f.scans(),1);
  assert.deepEqual(enabled.enabled,[{provider:'dsh',directory:dsh}]);
  assert.deepEqual((await f.run({op:'discover-defaults'})).defaults,[{provider:'codex',directory:codex}]);
  await assert.rejects(f.run({op:'prepare-default',provider:'dsh'}),/not available/);
  await assert.rejects(f.run({op:'enable',provider:'dsh',token:draft.token}),/expired/);
  await f.run({op:'disable',provider:'dsh'});
  const renewed=(await f.run({op:'prepare-default',provider:'dsh'})).draft;
  await f.run({op:'cancel',provider:'dsh'});
  await assert.rejects(f.run({op:'enable',provider:'dsh',token:renewed.token}),/expired/);
});

test('linked root/marker or disappearing marker during setup never grants read permission or starts scanning',async t=>{
  const f=fixture(t),{dsh,codex}=f.paths, target=join(f.base,'outside'), marker=join(dsh,'sessions');
  mkdirSync(join(target,'archived_sessions'),{recursive:true});mkdirSync(dsh);
  const kind=process.platform==='win32'?'junction':'dir';
  symlinkSync(target,codex,kind);symlinkSync(target,marker,kind);
  assert.deepEqual((await f.run({op:'discover-defaults'})).defaults,[]);
  await assert.rejects(f.run({op:'prepare-default',provider:'dsh'}),/not found/);
  unlinkSync(marker);mkdirSync(marker);
  const {draft}=await f.run({op:'prepare-default',provider:'dsh'});
  f.control.quiesce=async()=>rmdirSync(marker);
  await assert.rejects(f.run({op:'enable',provider:'dsh',token:draft.token}),/changed/);
  assert.deepEqual(f.registry.enabled(),[]);assert.equal(f.scans(),0);
});
