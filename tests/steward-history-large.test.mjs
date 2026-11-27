import test from 'node:test';
import assert from 'node:assert/strict';
import {openSync,writeSync,closeSync,statSync,realpathSync,mkdtempSync,mkdirSync,rmSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {relative,isAbsolute,join,sep} from 'node:path';
import {randomBytes} from 'node:crypto';
import {zstdCompressSync} from 'node:zlib';
import {prepareHistorySource,readHistorySlice} from '../dist/desktop/main/steward-history.mjs';
const MiB=1024**2,id='019366cc-1248-7011-aea4-999999999999', file='rollout-2026-02-02T11-11-11-'+id+'.jsonl';
const row=(r,newline=true)=>Buffer.from(JSON.stringify(r)+(newline?'\n':''));
const ev=(s,newline=true)=>row({type:'event_msg',payload:{type:'user_message',message:s}},newline);
const head=(more={})=>row({type:'session_meta',payload:{id,source:'vscode',...more}});
const first='我想保存海岸采访资料。',middle='这是跨帧山鹧鸪的原始调查。',last='我的最后目标是把记忆还给社区。';
const pad=row({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:randomBytes(412*1024).toString('base64')}]}});
const impostor=row({type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'这段是系统上下文，不是我的目标'}],internal_chat_message_metadata_passthrough:{content_item_metadata:[{provenance:{type:'harness'}}]}}});
const probe={provider:'codex',nativeId:id,profile:'fixture'};
function fixture(t,{zip=false,mb=65,tail,meta,damage,giant=false,validGiant=false}={}){
 const tmp=realpathSync(tmpdir()),root=mkdtempSync(join(tmp,'all-large-and-zst-'));
 t.after(()=>{const check=relative(tmp,realpathSync(root));assert.ok(!isAbsolute(check)&&!check.includes(sep)&&check.startsWith('all-large-and-zst-'));rmSync(root,{recursive:true,force:true});});
 const dir=join(root,'sessions');mkdirSync(dir);const path=join(dir,file+(zip?'.zst':'')),fd=openSync(path,'wx');
 const encode=b=>zip?zstdCompressSync(b):b;
 try{
  let written=0;
  const send=b=>{let at=0;while(at<b.length)at+=writeSync(fd,b,at,b.length-at);written+=b.length;};
  const noise=encode(pad);
  assert.ok(noise.length>256*1024,'noise must be large enough even compressed');
  send(encode(Buffer.concat([head(meta),ev(first),impostor])));
  while(written<mb*MiB/2)send(noise);
  const message=ev(middle);const cut=message.indexOf(Buffer.from('鹧'))+1;
  send(encode(Buffer.concat([pad,message.subarray(0,cut)])));  // split midway through a multibyte character and a JSON line
  send(encode(Buffer.concat([message.subarray(cut),pad])));
  while(written<mb*MiB)send(noise);
  if(giant)send(zstdCompressSync(Buffer.alloc(33*MiB,0x61))); // huge unparseable line, not a valid JSON record
  if(validGiant)send(zstdCompressSync(Buffer.concat([ev('合法巨大帧中的发言。'),...Array(64).fill(pad)])));
  send(encode(tail??ev(last,false))); // final UTF-8 line without LF
  if(damage)send(Buffer.from([0x28,0xb5,0x2f,0xfd,0x60]));
 }finally{closeSync(fd);}
 const source={root,provider:'codex',profile:'fixture'};
 return {path,size:statSync(path).size,setup:()=>prepareHistorySource(source,()=>true), get:(inv,cursor='',ok=()=>true)=>readHistorySlice(inv,probe,cursor,ok)};
}
async function read(t,f,{restart=false,success=true}={}){
 let inv=await f.setup(),cursor=''; const collected=[],marks=new Set();
 let resumed=false;const start=Date.now();
 for(let i=0;i<900;i++){
  const r=await f.get(inv,cursor);
  assert.ok(Array.isArray(r.texts)&&r.texts.length<=80);
  collected.push(...r.texts);
  if(success){assert.ok(!r.error,'unexpected coverage gap (slice '+i+', phase '+(cursor.split(':')[2]??'initial')+'): '+r.error);assert.ok(!r.partial);}
  if(r.done){t.diagnostic(Math.round(f.size/MiB)+' MiB / '+(i+1)+' slices / '+(Date.now()-start)+' ms, resumed='+resumed);return {collected,r};}
  assert.ok(r.cursor&&r.cursor.length<512&&!r.cursor.includes(id)&&!r.cursor.includes('原始调查'));
  assert.ok(!marks.has(r.cursor),'repeated checkpoint (no progress): '+r.cursor);marks.add(r.cursor);
  cursor=r.cursor;
  if(restart&&!resumed&&collected.length){inv=await f.setup();resumed=true;}
 }
 assert.fail('reader did not finish in the expected number of bounded steps');
}
test('65 MiB physical plain JSONL: fresh inventory + persisted cursor; header, first, middle and EOF, no assistant/harness',async t=>{
 const f=fixture(t);assert.ok(f.size>64*MiB);
 assert.deepEqual((await read(t,f,{restart:true})).collected,[first,middle,last]);
});
test('65 MiB physical concatenated Zstd: read every frame; a Chinese code point straddles frames; no missing or duplicate user turns on restart',async t=>{
 const f=fixture(t,{zip:true,validGiant:true});assert.ok(f.size>64*MiB);
 assert.deepEqual((await read(t,f,{restart:true})).collected,[first,middle,'合法巨大帧中的发言。',last]);
});
test('large Zstd two-pass preflight rejects late rollback, truncated frame and over-budget single frame before releasing any text',async t=>{
 for(const [opts,reason] of [
  [{tail:row({type:'event_msg',payload:{type:'thread_rolled_back',num_turns:1}})},/回滚/],
  [{damage:true},/帧|损坏/],
  [{giant:true},/内存|上限|过长|超限|回滚/]
 ]){
  const f=fixture(t,{zip:true,mb:65,...opts});
  const {collected,r}=await read(t,f,{success:false});
  assert.deepEqual(collected,[]);assert.match(r.error??'',reason,'specific coverage gap required');
 }
});
test('large file: derived header, permission revocation and a changed file identity cancel before release',async t=>{
 const agent=fixture(t,{zip:true,mb:65,meta:{forked_from_id:id}});const excl=await agent.get(await agent.setup());
 assert.ok(excl.done&&excl.excluded&&excl.partial);assert.deepEqual(excl.texts,[]);
 const f=fixture(t,{zip:true,mb:65});const inv=await f.setup(),first=await f.get(inv);assert.ok(!first.done&&first.cursor);
 let allowed=true;const running=f.get(inv,first.cursor,()=>allowed);allowed=false;const revoked=await running;
 assert.ok(revoked.error);assert.deepEqual(revoked.texts,[]);appendFileSync(f.path,zstdCompressSync(ev('追加的会话必须重新盘点。')));
 const changed=await f.get(inv,first.cursor);assert.ok(changed.error);assert.deepEqual(changed.texts,[]);
});
test('an overlong plain record could contain a rollback; do not learn even earlier utterances if preflight must drop part of that line',async t=>{
 const f=fixture(t,{mb:65,tail:row({type:'event_msg',padding:'q'.repeat(9*MiB),payload:{type:'thread_rolled_back',num_turns:2}})});
 const {collected,r}=await read(t,f,{success:false});
 assert.deepEqual(collected,[]);assert.match(r.error??'',/回滚|超限|过长/);
});
