import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import os from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {ClaudeSettlementConnector,deliveryRule} from '../dist/desktop/main/settlement-connector.mjs';
function rig(t,msix=false){
  const home=fs.mkdtempSync(join(os.tmpdir(),'all-connector-')),db=new DatabaseSync(':memory:');
  t.after(()=>{db.close();fs.rmSync(home,{recursive:true,force:true});});
  const dir=msix?join(home,'AppData','Local','Packages','Claude_pzs8sxrjxfjjc','LocalCache','Roaming','Claude'):join(home,'AppData','Roaming','Claude');
  fs.mkdirSync(dir,{recursive:true});return {home,dir,file:join(dir,'claude_desktop_config.json'),c:new ClaudeSettlementConnector(db,home)};
}
test('MSIX Claude: no fabricated install, one-click enrollment, reload and removed ownership',t=>{
  const {home,file,c}=rig(t,true),box=join(home,'queue','a'),other=join(home,'queue','b');
  assert.equal(c.status().state,'available');assert.equal(fs.existsSync(file),false);
  c.set(true,box);assert.equal(c.status(box).state,'installed');assert.equal(c.status(other).state,'available');
  c.set(true,other);assert.equal(c.status(other).state,'installed');assert.ok(JSON.parse(fs.readFileSync(file)).mcpServers['all-task-settlement'].args.includes(other));
  c.set(false,other);assert.deepEqual(JSON.parse(fs.readFileSync(file)),{mcpServers:{}});
});
test('surgical edits preserve unrelated raw values, duplicates or tampered entries are never overwritten',t=>{
  const {home,file,c}=rig(t),box=join(home,'drop');
  const base='\uFEFF{ "n": 12345678901234567899, "mcpServers" : { "user" :{ "flags" : ["x{}\\\""] } }, "a":null }';
  fs.writeFileSync(file,base);c.set(true,box);
  const installed=fs.readFileSync(file,'utf8');assert.ok(installed.includes('12345678901234567899'));assert.ok(installed.includes('"user" :{ "flags" : ["x{}\\\""] }'));
  fs.writeFileSync(file,installed.replace('--inbox','--edited'));assert.equal(c.status().state,'blocked');assert.throws(()=>c.set(false,box));assert.ok(fs.readFileSync(file,'utf8').includes('--edited'));
  fs.writeFileSync(file,installed);c.set(false,box);assert.equal(fs.readFileSync(file,'utf8'),base);
  for(const bad of ['{"x":1,"x":2}','{"mcpServers":[]}','{"mcpServers":{"all-task-settlement":{"command":"other"}}}','{']){
    fs.writeFileSync(file,bad);assert.equal(c.status().state,'blocked');assert.throws(()=>c.set(true,box));assert.equal(fs.readFileSync(file,'utf8'),bad);
  }
});
test('two Claude profiles are ambiguous, shared generic agents get explicit namespace and Grok defaults to its cloud computer',t=>{
  const {home,c,file}=rig(t,true);fs.mkdirSync(join(home,'AppData','Roaming','Claude'),{recursive:true});
  assert.equal(c.status().state,'blocked');assert.throws(()=>c.set(true,join(home,'drop')));assert.equal(fs.existsSync(file),false);
  assert.match(deliveryRule('other',join(home,'drop')),/myagent:session-001/);
  assert.match(deliveryRule('grokbot',join(home,'drop')),/云端电脑不是/);
});
