import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,linkSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {applyBroadcastRule as apply,inspectBroadcastRule as inspect,listBroadcastRuleTargets as list} from '../dist/desktop/main/broadcast-rules.mjs';
import {setTaskPolicy} from '../dist/desktop/main/task-policy.mjs';

const speech='优先校准颜色，交付前核对样板。\n保留检测报告。', other='试验完成后整理台面。';
const home=t=>{const h=mkdtempSync(join(tmpdir(),'o-broadcast-rule-fixture-'));t.after(()=>rmSync(h,{recursive:true,force:true}));return h;};
const put=(file,body)=>{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,body);};
const row=(h,id)=>list(h).find(s=>s.id===id);
test('read-only plan never invents installs or ordinary-chat global files; unrecognized ID/invalid body cannot escape',t=>{
  const h=home(t);assert.equal(list(h).length,12);assert.deepEqual(readdirSync(h),[]);
  for(const id of ['codex','dsh','antigravity','claude-code','opencode','cline','hermes']){const p=row(h,id);assert.equal(p.status,'absent');assert.equal(apply(id,'A',speech,h).status,'absent');}
  for(const id of ['claude','grokbot']){assert.equal(row(h,id).status,'manual');assert.equal(inspect(id,'A',speech,h).status,'manual');assert.equal(apply(id,'A',speech,h).status,'manual');}
  for(const id of ['cursor','openclaw','trae-cn']){mkdirSync(join(h,'.'+id));assert.equal(row(h,id).status,'manual');assert.equal(apply(id,'A',speech,h).status,'manual');}
  mkdirSync(join(h,'.codex'));
  for(const [id,text] of [['../else',speech],['a',''],['a','x\u0000y'],['a','x\u202ey'],['a','<!-- O:BROADCAST:END -->'],['a','<!-- ALL:TASK-SETTLEMENT:BEGIN'],['a','X'.repeat(4001)]])assert.equal(apply('codex',id,text,h).status,'blocked');
  assert.equal(apply('../else','A',speech,h).status,'blocked');assert.deepEqual(readdirSync(join(h,'.codex')),[]);
  mkdirSync(join(h,'.claude'));assert.equal(apply('claude-code','A','参照 @../非广播材料.txt',h).status,'blocked');assert.deepEqual(readdirSync(join(h,'.claude')),[]);
});
test('seven adapters use original tool paths; exact read-back is separate from delivery; independent IDs and no duplicate writes',t=>{
  const h=home(t);
  const paths={codex:'.codex/AGENTS.md',dsh:'.dsh/AGENTS.md',antigravity:'.gemini/config/rules/o-broadcasts.md','claude-code':'.claude/rules/o-broadcasts.md',opencode:'.config/opencode/AGENTS.md',cline:'.cline/rules/o-broadcasts.md',hermes:'.hermes/SOUL.md'};
  for(const d of ['.codex','.dsh','.gemini/antigravity','.claude','.config/opencode','.cline'])mkdirSync(join(h,d),{recursive:true});put(join(h,paths.hermes),'Fixture identity\r\n');
  for(const [id,rel] of Object.entries(paths)){
    const p=row(h,id);assert.equal(p.status,'available');assert.ok(p.revision);assert.equal(p.path,join(h,rel));
    assert.equal(inspect(id,'A',speech,h).status,'missing');assert.equal(apply(id,'A',speech,h,p.revision).status,'written',id);
    assert.equal(inspect(id,'A',speech,h).status,'verified');const bytes=readFileSync(p.path);assert.equal(apply(id,'A',speech,h,p.revision).status,'already');
    assert.equal(apply(id,'A',other,h).status,'blocked');assert.deepEqual(readFileSync(p.path),bytes);
    const newer=row(h,id);assert.notEqual(newer.revision,p.revision);assert.equal(apply(id,'B',other,h,p.revision).status,'blocked');assert.equal(apply(id,'B',other,h,newer.revision).status,'written');
    assert.equal(inspect(id,'A',speech,h).status,'verified');assert.equal(inspect(id,'B',other,h).status,'verified');
  }
  assert.match(readFileSync(join(h,paths.antigravity),'utf8'),/^---\ntrigger: always_on\n---/);
  assert.match(readFileSync(join(h,paths.hermes),'utf8'),/^Fixture identity\r\n/);
});
test('preserves BOM/CRLF, existing settlement block and user rules; backups exclude dedicated rules dirs; post-send edits fail closed',t=>{
  const h=home(t),p=join(h,'.dsh','AGENTS.md');put(p,'\uFEFF本人规则\r\n\r\n');setTaskPolicy('dsh',true,h);
  const original=readFileSync(p),dir=join(h,'.dsh','.o-broadcast-backups');
  assert.equal(apply('dsh','abc',speech,h).status,'written');const result=readFileSync(p,'utf8');assert.ok(result.startsWith(original.toString()));assert.match(result,/核对样板。\r\n保留/);
  assert.deepEqual(readFileSync(join(dir,readdirSync(dir)[0])),original);assert.equal(apply('dsh','abc',speech,h).status,'already');assert.equal(readdirSync(dir).length,1);
  writeFileSync(p,result.replace('核对样板。','手改了。'));const edited=readFileSync(p);assert.equal(inspect('dsh','abc',speech,h).status,'blocked');assert.equal(apply('dsh','xyz',other,h).status,'blocked');assert.deepEqual(readFileSync(p),edited);
  writeFileSync(p,original);assert.equal(inspect('dsh','abc',speech,h).status,'missing');
  const cl=join(h,'.claude/rules/o-broadcasts.md');put(cl,'我的同名规则');assert.equal(apply('claude-code','def',speech,h).status,'blocked');assert.equal(readFileSync(cl,'utf8'),'我的同名规则');
});
test('checks current effective file, change since preview, fallback, file size, identity and shared writer lock',t=>{
  const h=home(t),p=join(h,'.codex/AGENTS.md'),ov=join(h,'.codex/AGENTS.override.md');put(p,'owner');
  const prev=row(h,'codex');put(ov,'override');assert.equal(row(h,'codex').path,ov);assert.equal(apply('codex','A',speech,h,prev.revision).status,'blocked');assert.equal(readFileSync(p,'utf8'),'owner');
  put(ov,'');assert.equal(apply('codex','A',speech,h).status,'written');put(ov,'override');assert.equal(inspect('codex','A',speech,h).status,'blocked');assert.equal(apply('codex','B',other,h).status,'blocked');assert.equal(readFileSync(ov,'utf8'),'override');
  mkdirSync(join(h,'.hermes'));assert.equal(apply('hermes','A',speech,h).status,'blocked');mkdirSync(join(h,'.config/opencode'),{recursive:true});put(join(h,'.claude/CLAUDE.md'),'fallback');assert.equal(apply('opencode','A',speech,h).status,'blocked');
  put(ov,'');put(p,'x'.repeat(32768));assert.equal(apply('codex','Z',speech,h).status,'blocked');assert.equal(readFileSync(p).length,32768);
  put(p,Buffer.from([255,0]));assert.equal(row(h,'codex').status,'blocked');
  put(p,'owner');put(p+'.all-settlement.lock','other');assert.equal(apply('codex','A',speech,h).status,'blocked');assert.equal(readFileSync(p+'.all-settlement.lock','utf8'),'other');assert.equal(readFileSync(p,'utf8'),'owner');
});
test('rejects directory junctions, hard links and ownership collisions without altering the outside file',t=>{
  const h=home(t),other=home(t),p=join(other,'AGENTS.md');put(p,'protected');mkdirSync(join(h,'.dsh'));linkSync(p,join(h,'.dsh/AGENTS.md'));
  assert.equal(apply('dsh','A',speech,h).status,'blocked');assert.equal(readFileSync(p,'utf8'),'protected');
  symlinkSync(other,join(h,'.codex'),process.platform==='win32'?'junction':'dir');assert.equal(apply('codex','A',speech,h).status,'blocked');assert.deepEqual(readdirSync(other),['AGENTS.md']);
  const a=join(h,'.claude/rules/o-broadcasts.md');mkdirSync(join(h,'.claude'));assert.equal(apply('claude-code','A',speech,h).status,'written');writeFileSync(a,readFileSync(a,'utf8')+'owner addition');assert.equal(apply('claude-code','B',other,h).status,'blocked');assert.equal(existsSync(join(h,'.claude/.o-broadcast-backups')),false);
});
