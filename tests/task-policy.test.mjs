import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,readdirSync,rmSync,symlinkSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {listTaskPolicies,setTaskPolicy} from '../dist/desktop/main/task-policy.mjs';
import {SETTLEMENT_RULE} from '../dist/desktop/main/task-settlement.mjs';

function home(t){const path=mkdtempSync(join(tmpdir(),'all-policy-test-'));t.after(()=>rmSync(path,{recursive:true,force:true}));return path;}
const put=(f,b)=>{mkdirSync(dirname(f),{recursive:true});writeFileSync(f,b);};
const target=(h,id)=>listTaskPolicies(h).find(s=>s.id===id);
test('listing is read-only, fixed scope; account and per-bot instructions never pretend to be managed',t=>{
  const h=home(t); const rows=listTaskPolicies(h);
  assert.deepEqual(rows.map(r=>r.id),['codex','dsh','antigravity','claude-code','opencode','hermes','cline','cursor','openclaw','trae-cn','claude','grokbot']);
  assert.equal(target(h,'codex').status,'absent');assert.equal(target(h,'grokbot').status,'manual');assert.equal(target(h,'claude').path,null);
  assert.throws(()=>setTaskPolicy('grokbot',true,h));assert.throws(()=>setTaskPolicy('../foo',true,h));assert.throws(()=>setTaskPolicy('codex',true,h));assert.deepEqual(readdirSync(h),[]);
});
test('OpenCode global file never shadows Claude fallback; Cline dedicated rule, existing Hermes identity, native-only tools',t=>{
  const h=home(t);for(const folder of ['.config/opencode','.hermes','.cline','.cursor','.openclaw','.trae-cn'])mkdirSync(join(h,folder),{recursive:true});
  const oc=join(h,'.config','opencode','AGENTS.md'),hc=join(h,'.hermes','SOUL.md');
  assert.equal(setTaskPolicy('opencode',true,h).status,'installed');assert.equal(setTaskPolicy('opencode',false,h).status,'available');
  put(join(h,'.claude','CLAUDE.md'),'原有全局指令');assert.equal(target(h,'opencode').status,'blocked');assert.throws(()=>setTaskPolicy('opencode',true,h));assert.equal(existsSync(oc),false);
  assert.equal(target(h,'hermes').status,'blocked');put(hc,'身份保留');assert.equal(setTaskPolicy('hermes',true,h).status,'installed');setTaskPolicy('hermes',false,h);assert.equal(readFileSync(hc,'utf8'),'身份保留');
  const cl=setTaskPolicy('cline',true,h);assert.equal(cl.status,'installed');assert.equal(cl.path,join(h,'.cline','rules','all-task-settlement.md'));setTaskPolicy('cline',false,h);
  for(const id of ['cursor','openclaw','trae-cn']){assert.equal(target(h,id).status,'manual');assert.throws(()=>setTaskPolicy(id,true,h));}
});
test('all native entries: configure once, read-back and remove only ALL rules; no duplicate backups for noop',t=>{
  const h=home(t); for(const folder of ['.dsh','.codex','.gemini/antigravity','.claude'])mkdirSync(join(h,folder),{recursive:true});
  for(const id of ['codex','dsh','antigravity','claude-code']){
    const initial=target(h,id);assert.equal(initial.status,'available'); const f=initial.path;
    assert.equal(setTaskPolicy(id,true,h).status,'installed');const bytes=readFileSync(f,'utf8');
    assert.ok(bytes.includes(SETTLEMENT_RULE.trimEnd()));if(id==='antigravity')assert.match(bytes,/^---\ntrigger: always_on\n---/);
    assert.equal(setTaskPolicy(id,true,h).status,'installed');assert.equal(readFileSync(f,'utf8'),bytes);
    assert.equal(setTaskPolicy(id,false,h).status,'available');assert.equal(existsSync(f),false);
    assert.equal(setTaskPolicy(id,false,h).status,'available');
  }
});
test('shared rules preserve BOM, CRLF, blank lines, and user additions outside the managed block; backup original',t=>{
  const h=home(t),root=join(h,'.dsh'),f=join(root,'AGENTS.md'),original=Buffer.from('\uFEFF个人约定\r\n\r\n原文没有换行');
  put(f,original);setTaskPolicy('dsh',true,h);
  const installed=readFileSync(f,'utf8');
  assert.ok(installed.includes('\r\n<!-- ALL:'));assert.ok(!installed.startsWith('<!--'));
  const backups=join(root,'.all-task-settlement-backups');assert.deepEqual(readFileSync(join(backups,readdirSync(backups)[0])),original);
  writeFileSync(f,installed+'\r\n后来加的指令');setTaskPolicy('dsh',false,h);
  assert.equal(readFileSync(f,'utf8'),original.toString()+'\r\n后来加的指令');
});
test('codex writes effective nonempty override, never creates a shadow; disabling restores empty existing file',t=>{
  const h=home(t),root=join(h,'.codex'),override=join(root,'AGENTS.override.md'),base=join(root,'AGENTS.md');
  put(override,'');put(base,'');
  assert.equal(target(h,'codex').path,base);setTaskPolicy('codex',true,h);setTaskPolicy('codex',false,h);
  assert.equal(readFileSync(base,'utf8'),'');assert.equal(readFileSync(override,'utf8'),'');
  put(override,'重要规则');assert.equal(setTaskPolicy('codex',true,h).path,override);
  assert.equal(readFileSync(base,'utf8'),'');setTaskPolicy('codex',false,h);assert.equal(readFileSync(override,'utf8'),'重要规则');
  put(override,'');setTaskPolicy('codex',true,h);put(override,'另一个进程添加的覆盖');assert.equal(target(h,'codex').status,'blocked');
});
test('edited bodies, partial markers, conflicting dedicated name, binary / over-budget / locked files are preserved',t=>{
  const h=home(t),dsh=join(h,'.dsh','AGENTS.md'); put(dsh,'个人');setTaskPolicy('dsh',true,h);
  const original=readFileSync(dsh,'utf8'),a=original.replace('BEGIN v1','BEGIN v2');
  for(const b of [a,original.replace('END -->','END ??'),original.replace(SETTLEMENT_RULE.trimEnd(),'用户手改的结算'),Buffer.from([255,0])]){
    put(dsh,b);assert.equal(target(h,'dsh').status,'blocked');assert.throws(()=>setTaskPolicy('dsh',false,h));assert.deepEqual(readFileSync(dsh),Buffer.from(b));
  }
  const claude=join(h,'.claude','rules','all-task-settlement.md');put(claude,'用户规则');assert.throws(()=>setTaskPolicy('claude-code',true,h));assert.equal(readFileSync(claude,'utf8'),'用户规则');
  const codex=join(h,'.codex','AGENTS.md');put(codex,'a'.repeat(32768));assert.throws(()=>setTaskPolicy('codex',true,h));assert.equal(readFileSync(codex,'utf8').length,32768);
  put(dsh,'text');put(dsh+'.all-settlement.lock','other');assert.throws(()=>setTaskPolicy('dsh',true,h));assert.equal(readFileSync(dsh,'utf8'),'text');assert.equal(readFileSync(dsh+'.all-settlement.lock','utf8'),'other');
});
test('directory junctions and hardlinked instructions are never followed',t=>{
  const h=home(t),other=home(t),outside=join(other,'AGENTS.md');put(outside,'protected');
  symlinkSync(other,join(h,'.codex'),process.platform==='win32'?'junction':'dir');
  assert.equal(target(h,'codex').status,'blocked');assert.throws(()=>setTaskPolicy('codex',true,h));assert.equal(readFileSync(outside,'utf8'),'protected');
  mkdirSync(join(h,'.dsh'));linkSync(outside,join(h,'.dsh','AGENTS.md'));assert.equal(target(h,'dsh').status,'blocked');assert.throws(()=>setTaskPolicy('dsh',true,h));
});
