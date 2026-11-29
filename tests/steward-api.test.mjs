import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ApiConnectionStore,callStewardApi} from '../dist/desktop/main/steward-api.mjs';
import {StewardStore} from '../dist/desktop/main/steward.mjs';

const keyDeep='fixture-deepseek-key',keyClaude='fixture-claude-key',keyCustom='fixture-custom-key';
const base={provider:'openai-compatible',label:'我的供应商',baseUrl:'https://gateway.example.test/custom/v1/',model:'vendor/model:online',vision:false,shareContext:false,effort:null,key:keyCustom};
const draftDeep={...base,provider:'deepseek',label:'DeepSeek',model:'deepseek-flash',effort:'low',key:keyDeep};
const draftClaude={...base,provider:'anthropic',label:'Claude',model:'claude-test-vision',vision:true,key:keyClaude};
const brief={question:'测试总管的输入',projects:[],recent:[],nickname:'测试昵称'};
const vault=()=>{const tokens=new Map();return {
  async seal(value){const cipher=Buffer.from('encrypted-fixture-'+tokens.size).toString('base64');tokens.set(cipher,value);return cipher;},
  async open(value){if(!tokens.has(value))throw Error('could not decrypt');return tokens.get(value);},
};};
const temp=t=>{const dir=mkdtempSync(join(tmpdir(),'o-api-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return join(dir,'model.local.json');};
const openAi=(text,model='model-actual',finish_reason='stop')=>Response.json({model,choices:[{message:{content:text},finish_reason}]});
const anthropic=(text,model='claude-test-actual')=>Response.json({model,content:[{type:'thinking',thinking:'not user-visible'},{type:'text',text}],stop_reason:'end_turn'});
const payload=req=>JSON.parse(req.body);

test('multiple encrypted connections, explicit default, edit and restart, no fallback on deletion',async t=>{
  const file=temp(t), protection=vault();let s=new ApiConnectionStore(file,protection);
  assert.deepEqual(s.view(false),{active:null,legacy:false,connections:[]});
  await s.save(draftDeep,true);await s.save(base,false);await s.save(draftClaude,false);
  assert.doesNotMatch(readFileSync(file,'utf8'),/fixture-(?:deepseek|claude|custom)-key/);
  assert.doesNotMatch(JSON.stringify(s.view(false)),/cipher|fixture-(?:deepseek|claude|custom)-key/);
  let [deep,custom,claude]=s.view(false).connections;
  assert.equal(deep.baseUrl,'https://api.deepseek.com');
  assert.equal(claude.baseUrl,'https://api.anthropic.com/v1');
  assert.equal(custom.baseUrl,'https://gateway.example.test/custom/v1');
  assert.equal((await s.access(deep)).key,keyDeep);
  assert.equal((await s.access(claude)).key,keyClaude);
  assert.equal((await s.access(custom)).key,keyCustom);
  assert.equal(s.view(false).active,deep.id);
  s.setDefault(claude.id,claude.revision);
  s=new ApiConnectionStore(file,protection);
  assert.equal(s.view(false).active,claude.id);
  await s.save({...claude,key:'',model:'claude-next'},false);
  await assert.rejects(s.access(claude),/已更改/);
  claude=s.selected(false);
  assert.equal(claude.model,'claude-next');assert.equal((await s.access(claude)).key,keyClaude);
  s.remove(claude.id,claude.revision);
  assert.equal(s.view(true).active,null,'explicit removal does not fall back to Codex');
  assert.equal(new ApiConnectionStore(file,protection).view(false).connections.length,2);
});

test('switching compatible base URL never reuses its old key; unencrypted storage and unsafe URLs fail closed',async t=>{
  const file=temp(t),s=new ApiConnectionStore(file,vault());
  await s.save(base,true);
  const old=s.selected(false);
  for(const baseUrl of ['https://other.example.test/v1','https://gateway.example.test/other/v1'])
    await assert.rejects(s.testAccess({...old,baseUrl}),/不会沿用旧密钥/);
  await s.save({...old,baseUrl:'http://127.0.0.1:38474/v1'},false);
  assert.equal((await s.access(s.selected(false))).key,'');
  for(const baseUrl of ['http://foreign.test/v1','https://a:b@foreign.test/v1','https://foreign.test/api?key=a',
    'https://foreign.test/v1/chat/completions','https://foreign.test/v1/%2fpath','https:foreign.test','file:///C:/notes'])
    await assert.rejects(s.save({...base,baseUrl},false),/地址/);
  await assert.rejects(s.save({...base,label:keyCustom},false),/只把 API Key/);
  const blockedFile=file+'-missing',locked=new ApiConnectionStore(blockedFile,{seal:async()=>{throw Error(keyDeep);}});
  await assert.rejects(locked.save(draftDeep,true),e=>/系统密钥存储不可用/.test(e.message)&&!e.message.includes(keyDeep));
  assert.throws(()=>readFileSync(blockedFile),/ENOENT/);
});

test('DeepSeek and compatible Chat Completions use bearer headers and exact models; test excludes personal context',async t=>{
  const s=new ApiConnectionStore(temp(t),vault());
  const deep=await s.testAccess(draftDeep),custom=await s.testAccess(base);
  let seen=[];
  const fake=async(url,req)=>{seen.push([url,req]);return openAi('{"reply":"已完成","sessionKey":"S1"}');};
  assert.equal((await callStewardApi(deep,null,undefined,fake)).answer.reply,'OK');
  assert.equal(seen[0][0],'https://api.deepseek.com/chat/completions');
  assert.equal(seen[0][1].headers.authorization,'Bearer '+keyDeep);
  assert.equal(payload(seen[0][1]).thinking.type,'disabled');
  assert.deepEqual(payload(seen[0][1]).messages,[{role:'user',content:'Connectivity check with synthetic content only. Reply OK.'}]);
  const result=await callStewardApi(deep,brief,undefined,fake);
  assert.deepEqual(result,{answer:{reply:'已完成',sessionKey:'S1'},reported:'model-actual'});
  assert.equal(payload(seen[1][1]).reasoning_effort,'low');
  assert.match(payload(seen[1][1]).messages[0].content,/测试总管的输入/);
  assert.doesNotMatch(seen[1][1].body,/fixture-deepseek-key/);
  await callStewardApi(custom,null,undefined,async(_,req)=>{
    assert.equal(payload(req).max_tokens,256);
    return openAi('OK');
  });
  await callStewardApi(await s.testAccess({...base,baseUrl:'https://api.openai.com/v1'}),null,undefined,async(_,req)=>{
    assert.equal(payload(req).max_completion_tokens,256);
    return openAi('OK');
  });
  const r=await callStewardApi(custom,brief,undefined,async(url,req)=>{
    assert.equal(url,'https://gateway.example.test/custom/v1/chat/completions');
    assert.equal(req.headers.authorization,'Bearer '+keyCustom);
    assert.equal(payload(req).model,'vendor/model:online');
    assert.equal(payload(req).thinking,undefined);
    return openAi('plain reply');
  });
  assert.deepEqual(r.answer,{reply:'plain reply',sessionKey:null});
});

test('Claude Messages passes real PNG bytes; unsupported models never silently drop inputs',async t=>{
  const s=new ApiConnectionStore(temp(t),vault()),access=await s.testAccess(draftClaude);
  const png=Buffer.from('synthetic-image-payload'),withImage={...brief,media:[{view:{name:'mock.png',kind:'image'},png}]};
  const r=await callStewardApi(access,withImage,undefined,async(url,req)=>{
    assert.equal(url,'https://api.anthropic.com/v1/messages');
    assert.equal(req.headers['x-api-key'],keyClaude);assert.equal(req.headers.authorization,undefined);
    assert.equal(req.headers['anthropic-version'],'2023-06-01');assert.ok(payload(req).max_tokens>0);
    assert.equal(payload(req).messages[0].content[1].source.data,png.toString('base64'));
    return anthropic('{"reply":"可供核对的回复","sessionKey":null}');
  });
  assert.equal(r.answer.reply,'可供核对的回复');assert.equal(r.reported,'claude-test-actual');
  const custom=await s.testAccess(base);
  await assert.rejects(callStewardApi(custom,withImage,undefined,()=>assert.fail('no image request allowed')),/未启用图片/);
  await callStewardApi({...custom,profile:{...custom.profile,vision:true}},withImage,undefined,async(_,req)=>{
    assert.equal(payload(req).messages[0].content[1].image_url.url,'data:image/png;base64,'+png.toString('base64'));
    return openAi('image passed');
  });
});

test('redirects, provider errors, oversized/invalid replies and cancellation never echo secrets, retry or switch routes',async t=>{
  const s=new ApiConnectionStore(temp(t),vault()),access=await s.testAccess(base);let counts=0;
  for(const [response,re] of [
    [new Response(keyCustom,{status:401}),/拒绝/],
    [new Response(keyCustom,{status:429}),/限流/],
    [new Response(keyCustom,{status:302,headers:{location:'https://untrusted.example.test'}}),/重定向/],
    [new Response('<html>'+keyCustom),/有效 JSON/],
    [new Response('x'.repeat(1024*1024+1)),/上限/],
    [openAi(keyCustom),/允许范围/],
    [openAi('truncated','actual','length'),/输出不完整/],
    [openAi('{"reply":'),/完整的回答格式/],
  ])await assert.rejects(callStewardApi(access,brief,undefined,async(_,req)=>{
    assert.equal(req.redirect,'manual');assert.equal(req.credentials,'omit');counts++;return response;
  }),e=>re.test(e.message)&&!e.message.includes(keyCustom));
  assert.equal(counts,8);
  const abort=new AbortController();
  const p=callStewardApi(access,brief,abort.signal,(_,req)=>new Promise((_,reject)=>req.signal.addEventListener('abort',()=>reject(Error(keyCustom)),{once:true})));
  abort.abort();await assert.rejects(p,/已停止等待/);
});

test('API provenance coexists with older SQLite chat and is available without leaking configuration',()=>{
  const s=new StewardStore(':memory:');try{
    s.append('a',{reply:'legacy',sessionKey:null},brief,0,{kind:'codex',requested:'old-model'});
    s.append('b',{reply:'custom answer',sessionKey:null},brief,0,{kind:'api',provider:'openai-compatible',requested:'vendor/model:free',reported:'model-actual'});
    assert.deepEqual(s.messages().filter(m=>m.role==='assistant').map(m=>m.origin),[
      {kind:'codex',requested:'old-model'},
      {kind:'api',provider:'openai-compatible',requested:'vendor/model:free',reported:'model-actual'},
    ]);
  }finally{s.db.close();}
});
