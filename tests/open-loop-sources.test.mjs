import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,rmSync,linkSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {zstdCompressSync} from 'node:zlib';
import {prepareOpenLoopSource,readOpenLoopTurns} from '../dist/desktop/main/open-loop-sources.mjs';

const id='00000000-0000-7000-8000-000000000001',t0=Date.parse('2026-01-02T10:00:00Z');
const session=(provider)=>({provider,profile:'fixture',nativeId:id,archived:false});
const json=(rows)=>rows.map(x=>JSON.stringify(x)).join('\n')+'\n';
const hdr=(extra={})=>({type:'session_meta',payload:{id,source:'vscode',thread_source:'user',...extra}});
const ce=(type,p,ms=0)=>({type:'event_msg',payload:{type,...p},timestamp:new Date(t0+ms).toISOString()});
const msg=(role,parts,meta,extra)=>({type:'response_item',timestamp:new Date(t0+1).toISOString(),payload:{type:'message',role,content:parts,internal_chat_message_metadata_passthrough:meta,...extra}});
const start=(tid,trigger='composer')=>ce('task_started',{turn_id:tid,root_turn_id:tid,turn_attribution:{turn_id:tid,root_turn_id:tid,turn_trigger:trigger}});
const user=(tid,text,prov='user')=>msg('user',[{type:'input_text',text}],{turn_id:tid,content_item_metadata:[{provenance:{type:prov}}]});
const final=(tid,text,phase='final_answer')=>msg('assistant',[{type:'output_text',text}],{turn_id:tid},{phase,status:'completed'});
const end=(tid,text)=>ce('task_complete',{turn_id:tid,root_turn_id:tid,last_agent_message:text},3);
const h={type:'session',version:4,id:'session-'+id};
const du=(text,src='user')=>({type:'user/message',time:t0,data:{source:{kind:src},role:'user',content:[{type:'text',text}]}});
const da=(turn,text,src='model')=>({type:'assistant/message',time:t0+1,data:{turn,message:{role:'assistant',source:{kind:src},content:[{type:'reasoning',text:'PRIVATE-REASONING'},{type:'text',text}]}}});
const de=(turn,kind='completed')=>({type:'turn/end',time:t0+2,data:{turn,reason:{kind}}});
function fixture(t,provider,rows,options={}){
  const root=mkdtempSync(join(tmpdir(),'o-synth-open-loops-'));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  const src={provider,profile:'fixture',root},ref=session(provider);
  const path=join(root,'sessions',provider==='dsh'?'work/session-'+id+'/session.v4.jsonl':
    '2026/01/02/rollout-2026-01-02T10-00-00-'+id+(options.page?'_'+id:'')+'.jsonl')+(options.z?'.zstd':'');
  mkdirSync(dirname(path),{recursive:true});
  const data=typeof rows==='string'?rows:json(rows);
  writeFileSync(path,options.z?zstdCompressSync(Buffer.from(data)):data);
  const inventory=(check=()=>true)=>prepareOpenLoopSource(src,check);
  const read=async()=>readOpenLoopTurns(await inventory(),ref,()=>true);
  return {src,ref,inventory,read,path,root};
}
test('Codex reads real-shaped root producer messages once, preserves reply after delivery and excludes harness, subagents, commentary and tools',async t=>{
  const answer='脚本已修改。请在桌面运行测试。';
  const f=fixture(t,'codex',[hdr(),start('a'),user('a','模板不应返回','harness'),user('a','请帮我修复导出。'),ce('user_message',{message:'请帮我修复导出。'}),
    final('a','过程尚未完成','commentary'),{type:'response_item',payload:{type:'function_call_output',output:'PRIVATE-TOOL'}},final('a',answer),end('a',answer),
    start('bot','subagent'),user('bot','PRIVATE-FAKE'),final('bot','PRIVATE-DELIVERY'),end('bot','PRIVATE-DELIVERY'),
    start('b'),user('b','已验证可以运行。')],{z:true});
  const result=await f.read();
  assert.equal(result.coverage,'complete');assert.deepEqual(result.turns.map(x=>[x.role,x.text]),[['user','请帮我修复导出。'],['assistant',answer],['user','已验证可以运行。']]);
  assert.equal(result.turns[1].at,t0+3);assert.ok(result.turns.every(x=>x.id));assert.doesNotMatch(JSON.stringify(result),/PRIVATE|模板/);
});
test('Codex legacy user_event corroboration, no text from attachments/quotes/fences/secrets; unsupported input is a gap, not a missing response',async t=>{
  const req='# Files mentioned by the user:\n\n## private-doc\nprivate attachment\n## My request:\n帮我部署演示。';
  const out='我已部署演示。\n> PRIVATE-QUOTE\n```\nPRIVATE-CODE\n```\nAPI_KEY=PRIVATE-KEY\n请验证。';
  const f=fixture(t,'codex',[hdr(),msg('user',[{type:'input_text',text:req}],undefined),ce('user_message',{message:req}),end('legacy',out)]);
  assert.deepEqual((await f.read()).turns.map(x=>x.text),['帮我部署演示。','我已部署演示。\n请验证。']);
  appendFileSync(f.path,json([msg('user',[{type:'input_text',text:'没有本地用户来源证据'}],undefined)]));
  assert.equal((await f.read()).coverage,'partial');assert.deepEqual((await f.read()).turns,[]);
});
test('DSH compressed: only latest committed model output eligible and later human response retained (no tool, reasoning, abort or plugin output)',async t=>{
  const f=fixture(t,'dsh',[h,du('请修改导出脚本。'),da(1,'过程'),da(1,'脚本已修改，请确认结果。'),de(1),
    du('插件不是真人','plugin'),da(2,'PRIVATE-PLUGIN'),de(2),du('好的，我明天验证。'),da(3,'PRIVATE-ABORT'),de(3,'aborted')],{z:true});
  const r=await f.read();assert.equal(r.coverage,'complete');
  assert.deepEqual(r.turns.map(x=>x.text),['请修改导出脚本。','脚本已修改，请确认结果。','好的，我明天验证。']);
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE|过程|插件/);
});
test('known revocations, profile mismatch and non-reading providers are rejected without opening transcripts',async t=>{
  const f=fixture(t,'dsh',[h,du('我发起任务')]);assert.equal(await f.inventory(()=>false),null);
  for(const provider of ['grokbot','antigravity','claude'])assert.equal(await prepareOpenLoopSource({...f.src,provider},()=>{throw Error('must not enumerate');}),null);
  const inv=await f.inventory();assert.equal((await readOpenLoopTurns(inv,{...f.ref,profile:'wrong'},()=>true)).coverage,'unavailable');
  assert.equal((await readOpenLoopTurns(inv,f.ref,()=>false)).coverage,'unavailable');
  let n=0;assert.deepEqual((await readOpenLoopTurns(inv,f.ref,()=>++n<5)).turns,[]);
  appendFileSync(f.path,json([du('new')]));assert.equal((await readOpenLoopTurns(inv,f.ref,()=>true)).coverage,'unavailable');
  linkSync(f.path,join(f.root,'other'));assert.equal((await f.read()).coverage,'unavailable');
});
test('known incomplete changes never yield old evidence (pagination, truncation, rollback, foreign header, or final still in flight)',async t=>{
  const tasks=[
    ['codex',[hdr({parent_thread_id:'parent'})],{},'excluded'],['codex',[hdr({id:'foreign'})],{},'excluded'],
    ['dsh',[{...h,isSeeded:true},du('copied')],{},'excluded'],['dsh',[h,{type:'subagent/descriptor'},du('fake')],{},'excluded'],
    ['codex',[hdr(),ce('thread_rolled_back',{})],{},'partial'],['codex',[hdr()],{page:true},'partial'],
    ['codex',json([hdr()])+'{invalid',{},'partial'],['dsh',[h,du('请处理。'),da(1,'完成，尚未提交。')],{},'partial'],
    ['codex',[hdr(),start('z'),user('z','请开发。'),final('z','已修改。')],{},'partial'],
    ['codex',[hdr(),start('z'),user('z','请开发。','harness'),ce('user_message',{message:'请开发。'}),end('z','已完成。')],{},'partial'],
    ['dsh',[h,du('我发起了任务。'),da(1,'已完成。'),de(1),{type:'user/message',data:{content:[{type:'image',url:'private'}]}}],{},'partial']
  ];
  for(const [p,rows,opt,coverage] of tasks){const r=await fixture(t,p,rows,opt).read();assert.equal(r.coverage,coverage);assert.deepEqual(r.turns,[]);}
});
test('opaque real replies cause a coverage gap, never a missing response; ordinary model tool calls are not a user or a delivery',async t=>{
 const c=[hdr(),start('a'),user('a','帮我修复导出。'),final('a','已修复，请验证。'),end('a','已修复，请验证。'),start('b')];
 const d=[h,du('帮我修复导出。'),da(1,'已修复，请验证。'),de(1)];
 for(const rows of [
   [ce('user_message',{message:'看这张截图',local_images:['private.png']})],
   [ce('user_message',{message:'[图片]'})],[ce('user_message',{message:'[语音] 失败了'})],
   [user('b','<send_user_message_question_reply>\n答案在这里\n</send_user_message_question_reply>')],
   [msg('user',[{type:'input_image',image_url:'private'}],{turn_id:'b',content_item_metadata:[{provenance:{type:'user'}}]})],
   [msg('user',[{type:'input_audio',data:'private'}],{turn_id:'b',content_item_metadata:[{provenance:{type:'unknown'}}]})],
   [ce('exec_command_begin',{source:'user_shell',command:'private command'})],[ce('user_input_response',{value:'private'})],
   [{type:'response_item',payload:{type:'function_call',name:'request_user_input',call_id:'x'}},{type:'response_item',payload:{type:'function_call_output',call_id:'x',output:'private'}}]
 ]){
   const r=await fixture(t,'codex',[...c,...rows]).read();assert.equal(r.coverage,'partial',JSON.stringify(rows));assert.deepEqual(r.turns,[]);
 }
 for(const item of [
   du('[语音] 语音内容在这里'),du('[渠道：微信] [语音]'),'voice','image','audio'
 ].map(x=>typeof x==='string'?{type:'user/message',data:{role:'user',source:{kind:'mobile'},content:[{type:x,url:'private'}]}}:x)){
   const r=await fixture(t,'dsh',[...d,item]).read();assert.equal(r.coverage,'partial');assert.deepEqual(r.turns,[]);
 }
 const input=[hdr(),start('b'),user('b','请修复错误。'),{type:'response_item',payload:{type:'function_call',name:'exec_command',call_id:'x'}},{type:'response_item',payload:{type:'function_call_output',call_id:'x',output:'已修复；验收通过。'}}];
 const r=await fixture(t,'codex',input).read();assert.equal(r.coverage,'complete');assert.deepEqual(r.turns.map(x=>x.role),['user']);
});
test('Codex: opaque prefix cannot cross into a new attributable root task; release only its fresh, matching, completed two native messages',async t=>{
 const first='已提交过时的脚本。',req='帮我修复导出按钮',last='已修复导出按钮，等待你验证。';
 const lost=[hdr(),start('old'),user('old','请修改旧报告。'),final('old',first),end('old',first),
   start('opaque'),ce('user_message',{message:'见图',images:['not-read']}),end('opaque','opaque reply')];
 const clean=[start('new'),user('new',req),ce('user_message',{message:req}),final('new',last),end('new',last)];
 const f=fixture(t,'codex',[...lost,...clean],{z:true});const r=await f.read();
 assert.equal(r.coverage,'suffix');assert.deepEqual(r.turns.map(x=>x.text),[req,last]);
 assert.deepEqual(r.turns.map(x=>x.line),[10,13]);assert.deepEqual(r.turns.map(x=>x.id),['user:9','final:12']);
 assert.doesNotMatch(JSON.stringify(r),/旧报告|过时|not-read/);
 for(const tail of [
   [start('new'),user('new','继续刚才的任务'),final('new',last),end('new',last)],
   [start('new','hook'),user('new',req),final('new',last),end('new',last)],
   [start('new'),user('new',req),final('new',last)],[start('new'),user('new',req),end('new',last)],
   [start('new'),user('new',req),final('new',last),end('new','不同')],
   [start('new'),ce('user_message',{message:req}),final('new',last),end('new',last)],
   [start('new'),user('new',req),ce('user_message',{message:'另一条输入'}),final('new',last),end('new',last)],
   [...clean,start('next')],[...clean,ce('user_message',{message:'[语音]'})],
   [...clean,ce('exec_command_begin',{source:'user_shell'})],
   [...clean,ce('thread_rolled_back',{})],[...clean,{type:'compacted',payload:{}}],
   [...clean,hdr()],[...clean,{type:'session',version:4,id:'session-other'}],
   [...clean,start('new')],[...clean,{type:'response_item',payload:{type:'function_call',name:'exec_command'}}]
 ]){
   const bad=await fixture(t,'codex',[...lost,...tail]).read();assert.ok(['partial','excluded'].includes(bad.coverage),JSON.stringify(tail));assert.deepEqual(bad.turns,[]);
 }
 const rollback=await fixture(t,'codex',[...lost,ce('turn_rolled_back',{}),...clean]).read();assert.equal(rollback.coverage,'partial');assert.deepEqual(rollback.turns,[]);
 const fragment=await fixture(t,'codex',json([...lost,...clean])+'{').read();assert.equal(fragment.coverage,'partial');assert.deepEqual(fragment.turns,[]);
});
test('DSH: preserve only fresh, attributable, committed post-gap turns in native sequence; never invent validation or recover around structural failures',async t=>{
 const old=[h,du('请修复旧文档。'),da(1,'旧文档已修复。'),de(1),du('[语音]')];
 const freshUser={...du('帮我修复导出按钮。'),data:{...du('').data,turn:3,content:[{type:'text',text:'帮我修复导出按钮。'}]}};
 const good=[de(2),freshUser,da(3,'导出按钮已修复，请验证。'),de(3)];
 const r=await fixture(t,'dsh',[...old,...good],{z:true}).read();assert.equal(r.coverage,'suffix');assert.deepEqual(r.turns.map(x=>x.line),[7,9]);assert.equal(r.turns[0].text,'帮我修复导出按钮。');assert.doesNotMatch(JSON.stringify(r),/旧文档|语音/);
 for(const tail of [
  [freshUser,da(3,'已修复。'),de(3)], [de(2),du('继续。'),da(3,'已修复。'),de(3)],
  [de(2),freshUser,da(3,'已修复。')],[de(2),freshUser,da(4,'已修复。'),de(4)],
  [...good,du('看这次结果')],[...good,du('[语音]')],[...good,{type:'turn/start',data:{turn:4}}],
  [...good,{type:'history/rollback'}],[...good,{type:'session',version:4,id:'session-different'}],
  [...good,da(4,'没有可证作者的后续输出。'),de(4)], [...good,{type:'user/approval'}],
  [{type:'history/reset'},...good]
 ]){
  const bad=await fixture(t,'dsh',[...old,...tail]).read();assert.ok(['partial','excluded'].includes(bad.coverage),JSON.stringify(tail));assert.deepEqual(bad.turns,[]);
 }
});
