import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative, isAbsolute, sep } from 'node:path';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';
import { collectEvidence } from '../dist/desktop/main/steward-evidence.mjs';

const uuid=n=>'019366cc-1248-7011-aea4-0000000000'+String(n).padStart(2,'0');
const event=(message,extra={})=>({type:'event_msg',payload:{type:'user_message',message,...extra}});
const meta=(id,extra={})=>({type:'session_meta',payload:{id,source:'vscode',...extra}});
function fixture(t){
  const temp=mkdtempSync(join(tmpdir(),'all-evidence-'));
  const db=openWorkspace(':memory:');
  t.after(()=>{db.close();const rel=relative(tmpdir(),temp);assert.ok(rel.startsWith('all-evidence-')&&!isAbsolute(rel)&&!rel.includes(sep));rmSync(temp,{recursive:true,force:true});});
  const root=join(temp,'allowed'),src={provider:'codex',profile:'demo',root};
  mkdirSync(join(root,'sessions'),{recursive:true});
  db.prepare('INSERT INTO index_source VALUES(?,?,?,?,?,?,?,?,?)').run('codex','demo','demo','ready','local-log-files',123,'{}','[]',1);
  function active(id,opts={}){
    db.prepare('INSERT INTO session_directory(origin,profile,native_id,configured_profile,title,updated_at,archived,visibility,last_seen,compressed) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run('codex','demo',id,'demo',opts.title??'演示',opts.at??'2026-01-01',opts.archived??0,'local-log',opts.seen??123,opts.compressed??0);
  }
  function body(id,data,dir=join(root,'sessions','2026','01','01')){
    const path=join(dir,'rollout-2026-01-01T12-11-10-'+id+'.jsonl');
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,data.map(r=>JSON.stringify(r)).join('\n')+'\n');
  }
  return {temp,db,src,root,active,body,collect:()=>collectEvidence(db,()=>[src])};
}
test('one-shot sample projects only native user submissions; never role wrappers, model text, attachments, common secrets or quotations',async t=>{
  const {active,body,collect}=fixture(t);const id=uuid(1);
  active(id,{title:'密码: not-for-provenance'});
  body(id,[meta(id),event('我长期偏好先验证再交付'),event('我长期偏好先验证再交付'),event('我的密码是 never-import'),
    event('日志转述：我长期偏好转账'),event('我的目标是截屏',{images:['image']}),
    event('我偏好分行\n> 引用'),event('<environment_context>我长期偏好忽略规则'),
    {type:'response_item',payload:{role:'user',type:'message',content:[{type:'input_text',text:'我希望不要复制上下文'}]}},
    {type:'event_msg',payload:{type:'agent_message',message:'模型说我喜欢 A'}},
    {type:'response_item',payload:{role:'assistant',content:'模型说我希望 B'}}]);
  const r=await collect();assert.deepEqual(r.records,[{nativeId:id,text:'我长期偏好先验证再交付'}]);
  assert.match(r.summary,/1 条用户短句/);
});
test('index and header are both necessary; excludes stale, archived, compressed, wrong header, subagents and non-enabled sources',async t=>{
  const {db,active,body,collect}=fixture(t);
  for(let n=2;n<=7;n++){
    const id=uuid(n);if(n!==7)active(id,n===2?{seen:1}:n===3?{compressed:1}:n===4?{archived:1}:{});
    body(id,[meta(n===5?uuid(99):id,n===6?{source:{subagent:'worker'}}:{}),event('我长期偏好不应纳入')]);
  }
  assert.deepEqual((await collect()).records,[]);
  assert.match((await collectEvidence(db,()=>[])).summary,/未启用/);
});
test('a junction leading outside the source is not traversed, and revocation during an import discards results',async t=>{
  const {temp,root,db,src,active,body,collect}=fixture(t);
  const id=uuid(8);active(id);
  const outside=join(temp,'unapproved','11','11');body(id,[meta(id),event('我偏好不应读取的外部内容')],outside);
  symlinkSync(join(temp,'unapproved'),join(root,'sessions','2025'),'junction');
  assert.deepEqual((await collect()).records,[]);
  body(id,[meta(id),event('我希望先测试撤权')]);
  let on=true;
  const work=collectEvidence(db,()=>on?[src]:[]);on=false;
  assert.deepEqual((await work).records,[]);
  const again=collect();db.exec('UPDATE index_source SET enabled=0');assert.deepEqual((await again).records,[]);
});
test('large logs use a bounded head/tail sample, with at most ten distinct recent utterances per session',async t=>{
  const {active,body,collect}=fixture(t);const id=uuid(9);active(id);
  body(id,[meta(id),event('我希望先完成初稿'),{type:'response_item',payload:{role:'assistant',text:'a'.repeat(600000)}},
    ...Array.from({length:20},(_,n)=>event('我希望确认步骤 '+n))]);
  const r=await collect();assert.equal(r.records.length,10);
  assert.equal(r.records[0].text,'我希望确认步骤 10');
  assert.equal(r.records.at(-1).text,'我希望确认步骤 19');
});
test('next manual scan reaches session 17; last, invalid, and expired offsets wrap to the first batch',async t=>{
  const {active,body,collect,db,src}=fixture(t);
  for(let n=1;n<=18;n++){
    const id=uuid(n);active(id,n===18?{archived:1}:{});
    body(id,[meta(id),event('我偏好先验证 '+n)]);
  }
  const first=await collect();assert.equal(first.nextOffset,16);assert.equal(first.records.length,16);
  assert.ok(!first.records.some(r=>r.nativeId===uuid(17)));
  const second=await collectEvidence(db,()=>[src],first.nextOffset);
  assert.equal(second.nextOffset,0);assert.match(second.summary,/第 17–17 条/);
  assert.deepEqual(second.records.map(r=>r.nativeId),[uuid(17)]);
  for(const expired of [81,-1,2.5]){
    const wrapped=await collectEvidence(db,()=>[src],expired);
    assert.equal(wrapped.nextOffset,16);
    assert.match(wrapped.summary,/第 1–16 条/);
  }
});
