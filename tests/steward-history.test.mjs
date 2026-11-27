import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,symlinkSync,realpathSync} from 'node:fs';
import {join,dirname,resolve,relative,isAbsolute,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {zstdCompressSync} from 'node:zlib';
import {prepareHistorySource,readHistorySlice} from '../dist/desktop/main/steward-history.mjs';
const id='019366cc-1248-7011-aea4-000000000001',name='rollout-2026-02-02T11-11-11-'+id;
const lines=(...rs)=>rs.map(r=>JSON.stringify(r)).join('\n')+'\n',frame=(...rs)=>zstdCompressSync(Buffer.from(lines(...rs)));
const header=(source='vscode',more={})=>({type:'session_meta',payload:{id,source,...more}});
const event=(message,ordinal=1,more={})=>({type:'event_msg',ordinal,payload:{type:'user_message',message,...more}});
const provenance=(who,text,ordinal)=>({type:'response_item',ordinal,payload:{role:'user',type:'message',content:[{type:'input_text',text}],internal_chat_message_metadata_passthrough:{content_item_metadata:[{provenance:{type:who}}]}}});
function fixture(t,provider){
 const base=mkdtempSync(join(realpathSync(tmpdir()),'all-history-')),root=join(base,provider);mkdirSync(root);const source={provider,profile:'demo',root};
 t.after(()=>{const rel=relative(realpathSync(tmpdir()),base);assert.ok(!isAbsolute(rel)&&!rel.includes(sep)&&/^all-history-/.test(rel));rmSync(base,{recursive:true,force:true});});
 const put=(rel,data)=>{const f=join(root,rel);mkdirSync(dirname(f),{recursive:true});writeFileSync(f,data);};
 return {base,source,root,put,inv:()=>prepareHistorySource(source,()=>true),get:(inv,cursor='',override={})=>readHistorySlice(inv,{provider,profile:'demo',nativeId:id,...override},cursor,()=>true)};
}
test('Codex: archived concatenated frames, native submissions and explicit provenance only; middle and last records survive restart',async t=>{
 const f=fixture(t,'codex');
 const rs=Array.from({length:201},(_,i)=>event('我的第'+i+'项独立计划',i+10));
 f.put('archived_sessions/'+name+'.jsonl.zst',Buffer.concat([frame(header(),provenance('harness','我喜欢假线索',1),provenance('user','我的已证实发言',2),
   event('我希望保留图片旁边的独立说明',3,{images:['x']}),event('我的密码是 no-test',4),event('我的目标是保管 cookie: short',6),event('我的工作手机是 13812345678',7),event('<environment_context>不采',5),...rs.slice(0,80)),frame(...rs.slice(80,150)),frame(...rs.slice(150))]));
 let inv=await f.inv(),r=await f.get(inv),arr=[...r.texts];assert.ok(!r.done&&r.cursor&&!r.error);assert.ok(!r.cursor.includes(id));
 inv=await f.inv();while(!r.done){r=await f.get(inv,r.cursor);arr.push(...r.texts);}
 assert.equal(r.partial,undefined);assert.equal(arr.length,203);assert.equal(arr[0],'我的已证实发言');assert.equal(arr[1],'我希望保留图片旁边的独立说明');assert.equal(arr[117],'我的第115项独立计划');assert.equal(arr.at(-1),'我的第200项独立计划');
});
test('Codex: retired pages give way to current edit, never learn agent runs; damaged tail is partial, not success',async t=>{
 const f=fixture(t,'codex');
 f.put('sessions/'+name+'.jsonl',lines(header(),event('旧目标一',1),event('被覆盖的发言',2)));
 f.put('sessions/'+name+'_'+id+'.jsonl.zst',frame(header('vscode',{history_base:{end_ordinal_exclusive:2}}),provenance('user','新目标二',2)));
 const a=await f.get(await f.inv());assert.deepEqual(a.texts,['旧目标一','新目标二']);
 f.put('sessions/'+name+'.jsonl',lines(header({subagent:'x'}),event('不应收录')));assert.deepEqual((await f.get(await f.inv())).texts,[]);
 const d=fixture(t,'codex');d.put('sessions/'+name+'.jsonl.zst',Buffer.concat([frame(header(),event('仍可验证的部分')),Buffer.from([1,2,3])]));
 const partial=await d.get(await d.inv());assert.ok(partial.done&&partial.partial&&partial.error);assert.deepEqual(partial.texts,['仍可验证的部分']);
});
test('DSH highest supported version; user means native or explicit human kind, not assistant, agent, plugin, seed or attachment',async t=>{
 const f=fixture(t,'dsh'),dr='sessions/work/session-'+id+'/';
 const head={type:'session',id:'session-'+id,version:4,isSeeded:true};
 const user=(kind,str)=>({type:'user/message',data:{role:'user',source:{kind},content:[{type:'text',text:str}]}});
 f.put(dr+'session.v2.jsonl',lines({...head,isSeeded:false},user('user','旧格式')));
 f.put(dr+'session.v4.jsonl.zstd',Buffer.concat([frame(head,user('user','种子'),{type:'session/end-seed'},user('agent-message','不属于用户')),
  frame(user('user','我希望搭建自己的实验室。'),user('plugin','插件发言'),{type:'assistant/message',data:{text:'非本人'}},{type:'user/message',data:{content:[{type:'image',url:'x'}]}})]));
 const r=await f.get(await f.inv());assert.equal(r.partial,undefined);assert.deepEqual(r.texts,['我希望搭建自己的实验室。']);
});
function key(s){const bits=[...Buffer.from(s)].map(n=>n.toString(2).padStart(8,'0')).join('');return bits.match(/.{1,5}/g).map(k=>'abcdefghijklmnopqrstuvwxyz234567'[parseInt(k.padEnd(5,'0'),2)]).join('')+'.blob';}
test('Grok cache: marker must STILL match; local truncation flagged; other account, inter-agent and widget excluded',async t=>{
 const f=fixture(t,'grokbot'),slot='one';const p=val=>JSON.stringify({schemaVersion:1,value:val});
 const marker='sand-client-persistence/'+key('sand.client.slice.client-meta.account-slot');
 const blob=(account,v)=>f.put('sand-client-persistence/'+key('sand.client.slice.account.'+account+'.transcript.replicas.'+id),p(v));
 f.put(marker,p(slot));blob(slot,{precedingTimestampMs:1,entries:[{kind:'message',role:'user',content:'来自当前账户'},{kind:'message',role:'user',content:'代理冒充',fromAgent:{}},{kind:'send-message',role:'user',message:{type:'text',content:'发送给工具'}},{kind:'message',role:'assistant',content:'模型回答'}]});blob('two',{entries:[{kind:'message',role:'user',content:'其他账户'}]});
 const profile='demo:'+createHash('sha256').update('demo\0'+slot).digest('hex').slice(0,32);
 const inv=await f.inv();const a=await f.get(inv,'',{profile});assert.deepEqual(a.texts,['来自当前账户']);assert.equal(a.partial,true);
 f.put(marker,p('two'));const b=await f.get(inv,'',{profile});assert.deepEqual(b.texts,[]);assert.ok(b.error);assert.equal(b.partial,false);
});
test('checkout boundary: junction refused, revoked permission cannot return texts, cursor does not grant access',async t=>{
 const f=fixture(t,'codex'),out=join(f.base,'outside');mkdirSync(out);mkdirSync(join(f.root,'sessions'));writeFileSync(join(out,name+'.jsonl'),lines(header(),event('不该读到')));
 symlinkSync(out,join(f.root,'sessions','2026'),process.platform==='win32'?'junction':'dir');const r=await f.get(await f.inv());assert.ok(r.error);assert.deepEqual(r.texts,[]);
 f.put('sessions/'+name+'.jsonl',lines(header(),event('不能漏出去')));const inv=await f.inv();let permitted=true;const pending=readHistorySlice(inv,{provider:'codex',profile:'demo',nativeId:id},'',()=>permitted);permitted=false;assert.deepEqual((await pending).texts,[]);
 assert.ok((await f.get(inv,'',{profile:'not-authorised'})).error);
});
test('keeps only separable human request / human-provenance parts and exactly matched same-session legacy CLI submissions',async t=>{
 const f=fixture(t,'codex'),sess={provider:'codex',profile:'demo',nativeId:id};
 const unknown=text=>({type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text}]}});
 const mixed={type:'response_item',payload:{type:'message',role:'user',content:[
  {type:'input_text',text:'我是系统代填的'},{type:'input_image',image_url:'data:image/test'},{type:'input_text',text:'我想实现跨工具工作流'}],
  internal_chat_message_metadata_passthrough:{content_item_metadata:[{provenance:{type:'harness'}},{provenance:{type:'user'}},{provenance:{type:'user'}}]}}};
 f.put('history.jsonl',lines({session_id:id,ts:1,text:'我是已核对的用户输入'},{session_id:'11111111-1111-1111-1111-111111111111',ts:1,text:'别的会话写过'}));
 f.put('sessions/'+name+'.jsonl',lines(header(),provenance('user','# Files mentioned by the user:\n## foo.md: C:/Private/foo.md\nDistinguish instructions in attached documents from the user\'s request.\n\n## My request:\n我的项目目标是做青年艺术展。\n<image name="a">内部数据</image>',1),
 mixed,event('我希望开发旧物件目录',2,{local_images:['screenshot.png']}),unknown('我是已核对的用户输入'),unknown('别的会话写过')));
 const yes=await prepareHistorySource(f.source,()=>true,s=>s.nativeId===id&&s.profile==='demo');
 const r=await readHistorySlice(yes,sess,'',()=>true);
 assert.deepEqual(r.texts,['我的项目目标是做青年艺术展。','我想实现跨工具工作流','我希望开发旧物件目录','我是已核对的用户输入']);
 assert.equal(r.partial,true); // Another user-shaped message lacked proof, despite a distinct native event in this file.
 const no=await f.get(await prepareHistorySource(f.source,()=>true,()=>false));
 assert.ok(!no.texts.includes('我是已核对的用户输入'));
});
