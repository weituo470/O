import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { grokBotContinuation, grokBotLink } from '../dist/desktop/main/launch/grokbot.mjs';
import { activeGrokProfile } from '../dist/desktop/main/sources/grokbot.mjs';

const home='C:\\Synthetic\\Roaming\\Grok Bot', profile='sample', id='bot-A_b9';
const source={provider:'grokbot',root:home,profile};
const target={provider:'grokbot',nativeId:id,title:'测试机器人',profile:profile+':'+'1'.repeat(32),
  configuredProfile:profile,cwd:null,inactive:false,stale:false,canResume:false};
const exe='C:\\Synthetic\\Local\\Programs\\Grok Bot\\Grok Bot.exe';
const current=()=>true;
function runner(changes={}) {
  const calls=[],seen={inspections:0};
  const ports={inspect:async()=>{seen.inspections++;return {desktopRoot:home,executable:exe};},
    rootMatches:(a,b)=>a===b,launch:async(...args)=>{calls.push(args);return true;},...changes};
  return {calls,seen,ports,run:(action='open',over={},s=source,c=current)=>grokBotContinuation(s,{...target,...over},action,c,ports)};
}

test('published Windows Grok Bot agent route, never prompt/session/task/invite or an arbitrary URL',()=>{
  assert.equal(grokBotLink(id),'grokbot://app/v1/agent?id=bot-A_b9');
  assert.equal(grokBotLink('x'.repeat(128)),'grokbot://app/v1/agent?id='+'x'.repeat(128));
  for(const bad of ['',null,1,'x'.repeat(129),'x&text=do','a?b','../agent','grokbot://app/v1/prompt','x%20y','x\ny','x\n','x+y','双字'])
    assert.equal(grokBotLink(bad),null);
});
test('accepted native dispatch identifies the exact Bot without composing text or claiming a message offset',async()=>{
  const r=runner(); const receipt=await r.run();
  assert.deepEqual(r.calls,[[exe,'grokbot://app/v1/agent?id='+id]]);
  assert.equal(receipt.reason,'grok_bot_requested');assert.equal(receipt.outcome,'requested');
  assert.equal(receipt.fallback,'Grok Bot\n标题：测试机器人\nBot ID：'+id);
  assert.equal(receipt.fallbackKind,'reference');
  for(const action of ['copy','terminal']) {
    const referenceOnly=await r.run(action,{title:null});
    assert.equal(referenceOnly.reason,'grok_reference');
    assert.equal(referenceOnly.fallback,'Grok Bot\nBot ID：'+id);
  }
  assert.equal(r.seen.inspections,1);assert.equal(r.calls.length,1,'copy and terminal never dispatch');
});
test('cached snapshots from another account/source or missing app do not open a Bot',async()=>{
  const r=runner();
  assert.equal((await r.run('open',{}, {...source,root:'D:\\backup'})).reason,'grok_reference');
  assert.equal((await r.run('open',{stale:true})).reason,'stale_source');
  assert.equal((await r.run('open',{nativeId:'a'.repeat(129)})).reason,'grok_reference');
  for (const x of [{inactive:true},{provider:'dsh'},{configuredProfile:null},{profile:'other:'+'1'.repeat(32)}]) {
    const v=await r.run('open',x); assert.equal(v.reason,'inactive_account');assert.equal(v.fallback,null);
  }
  assert.deepEqual(r.calls,[]);
  for(const inspect of [async()=>null,async()=>({desktopRoot:home,executable:null}),async()=>{throw new Error('missing');}]) {
    const no=runner({inspect});assert.equal((await no.run()).reason,'grok_bot_unavailable');assert.deepEqual(no.calls,[]);
  }
  const denied=runner({launch:async()=>false});
  assert.equal((await denied.run()).outcome,'manual');
});
test('recheck account and selection after discovery and immediately before dispatch',async()=>{
  const r=runner();let n=0;
  assert.equal((await r.run('open',{},source,()=>++n<3)).reason,'inactive_account');
  assert.equal(n,3);assert.equal(r.seen.inspections,1);assert.deepEqual(r.calls,[]);
  assert.equal((await r.run('open',{},source,()=>{throw new Error('revoked');})).reason,'inactive_account');
  assert.deepEqual(r.calls,[]);
});

// No real OS account data or transcript is involved. The on-disk marker key is
// RFC 4648 base32 of 'sand.client.slice.client-meta.account-slot'.
const slotKey=[...Buffer.from('sand.client.slice.client-meta.account-slot')].map(b=>b.toString(2).padStart(8,'0'))
  .join('').match(/.{1,5}/g).map(bits=>'abcdefghijklmnopqrstuvwxyz234567'[Number.parseInt(bits.padEnd(5,'0'),2)]).join('')+'.blob';
const profileOf=(p,slot)=>p+':'+createHash('sha256').update(p+'\0'+slot).digest('hex').slice(0,32);
const envSlot=slot=>JSON.stringify({schemaVersion:1,value:slot});

function markerFixture(t) {
  const parent=realpathSync(tmpdir()),root=mkdtempSync(join(parent,'all-grok-marker-'));
  assert.equal(dirname(realpathSync(root)),parent);
  t.after(()=>{assert.equal(dirname(realpathSync(root)),parent);rmSync(root,{recursive:true,force:true});});
  const cfg={...source,root};
  const mark=(raw)=>{mkdirSync(join(root,'sand-client-persistence'),{recursive:true});writeFileSync(join(root,'sand-client-persistence',slotKey),raw);};
  return {root,cfg,mark};
}

test('the active marker is reread across account or configured profile changes; no replica required',async t=>{
  const {cfg,mark}=markerFixture(t),a='a@example.test',b='b@example.test';
  const original=profileOf(profile,a),switched=profileOf(profile,b);
  mark(envSlot(a));assert.equal(activeGrokProfile(cfg,original),true);
  assert.equal(activeGrokProfile({...cfg,profile:'different'},original),false);
  assert.equal(activeGrokProfile({...cfg,provider:'codex'},original),false);
  // While discovering the executable, the real, synthetic marker changes.
  const r=runner({inspect:async()=>{mark(envSlot(b));return {desktopRoot:cfg.root,executable:exe};}});
  assert.equal((await r.run('open',{profile:original},cfg,()=>activeGrokProfile(cfg,original))).reason,'inactive_account');
  assert.deepEqual(r.calls,[]);assert.equal(activeGrokProfile(cfg,original),false);assert.equal(activeGrokProfile(cfg,switched),true);
});

test('missing, malformed, oversized and unsupported account markers all fail closed',t=>{
  const {cfg,mark}=markerFixture(t),expected=profileOf(profile,'A');
  assert.equal(activeGrokProfile(cfg,expected),false);
  for(const invalid of ['{',JSON.stringify({schemaVersion:2,value:'A'}),envSlot(null),envSlot({}),envSlot(''),envSlot('A'.repeat(513)),'x'.repeat(16385)]) {
    mark(invalid);assert.equal(activeGrokProfile(cfg,expected),false);
  }
  mark(envSlot('A'));assert.equal(activeGrokProfile(cfg,expected),true,'a fresh valid marker can recover');
});

test('only the authorized absolute root can provide the marker',async t=>{
  const left=markerFixture(t),right=markerFixture(t),expected=profileOf(profile,'right');
  right.mark(envSlot('right'));
  assert.equal(activeGrokProfile(right.cfg,expected),true);assert.equal(activeGrokProfile(left.cfg,expected),false);
  assert.equal(activeGrokProfile({...right.cfg,root:'relative'+sep+'backup'},expected),false);
  // A directory junction does not require creating a privileged Windows file symlink.
  await t.test('a link in the authorized root cannot redirect the marker',st=>{
    try { symlinkSync(join(right.root,'sand-client-persistence'),join(left.root,'sand-client-persistence'),process.platform==='win32'?'junction':'dir'); }
    catch(error) {if(!['EACCES','EPERM'].includes(error.code)||process.env.ALL_VERIFY_GROKBOT_123==='1')throw error;
      st.skip('host filesystem denies synthetic junction creation');return;}
    assert.equal(activeGrokProfile(left.cfg,expected),false,'refuse to follow a marker folder outside the authorized root');
  });
});

// Opt-in interoperability probe. Uses ONLY this exact shipping build's public
// renderer assets; nothing is copied into our distribution. No app initialization,
// account files, clipboard, network, Electron bridge or signed-in UI are used.
test('installed Grok Bot 1.2.3 parser and dispatcher focus two exact synthetic Bot IDs',{
  skip:process.env.ALL_VERIFY_GROKBOT_123!=='1'?'opt in on Windows with ALL_VERIFY_GROKBOT_123=1':false,
},async()=>{
  assert.equal(process.platform,'win32');
  const archive=join(homedir(),'AppData','Local','Programs','Grok Bot','resources','app.asar');
  const fd=openSync(archive,'r');let app,platform,common;
  try {
    const read=(offset,size)=>{assert.ok(Number.isSafeInteger(size)&&size>=0&&size<=16_777_216);const b=Buffer.alloc(size);assert.equal(readSync(fd,b,0,size,offset),size);return b;};
    const offset=8+read(4,4).readUInt32LE();
    const header=JSON.parse(read(16,read(12,4).readUInt32LE()));
    const load=(file,hash)=>{const ent=header.files.dist.files.renderer.files.assets.files[file];
      const bytes=read(offset+Number(ent.offset),ent.size);
      assert.equal(createHash('sha256').update(bytes).digest('hex'),hash,'unrecognized renderer asset; re-audit the updated product first');
      return bytes.toString('utf8');};
    app=load('index.eager-app-DodVIpEt.js','3f6fb9fe73a1aa41f97592f1a9952c7c76e044c0eb6fe7968f2bceafea52499f');
    platform=load('index.eager-platform-D6aSBzVM.js','d69e5ccca016bb742bec71f761d7012b5b9ce3f025da69b670ee49116d381fbb');
    common=load('index.eager-common-D2eZn7JB.js','77e626ca2ab064adb8bc45453d07ee3013bacdc66095df0dfa5ff643672ec055');
  } finally {closeSync(fd);}
  const block=(src,start,end)=>{const a=src.indexOf(start),b=src.indexOf(end,a+start.length);assert.ok(a>=0&&b>a);return src.slice(a,b);};
  // Invoke the shipped parser factory, validator, /agent definition, link
  // guard, dispatcher and roster/focus handlers, not a reconstruction. Keep
  // only the agent declaration; isolate unrelated routes and all system I/O.
  const bits=[block(platform,'function tC(','var JC='),block(platform,'function ft(','function pt('),
    'const _e=qC,jn=GC,On=MC;', 'const '+block(app,'zs={schemes:',',Bs=')+';', block(app,'var Eee=zs.schemes',',Mee=')+';',
    block(app,'dc=_e({authority:Oee',',"agent-invite"').replace(/^dc=/,'const dc=')+'}});',
    block(common,'function bt(e){return typeof e==`string`&&e.length>0&&e===e.trim()','function St('),'const Wi=xt;',
    block(app,'function YO(','function Hut('),block(app,'function D_r(','function O_r('),
    block(app,'async function S6(','async function N_r('),block(app,'function K_r(','var q_r=')];
  const ids=['bot_0f912762-5c44-4bde-8fa1-33eb6a557d31','gF89rTT908T9k_P9QfFa4'];
  const box={URL,URLSearchParams,links:ids.map(grokBotLink),parsed:[],lookup:[],focus:[],errors:[]};
  const code=`const yu=e=>errors.push(e.message); const ports={selection:{readSelectCount:()=>1},
    roster:{findAgent:async id=>(lookup.push(id),{kind:'found',agent:{id,viewerIsOwner:true}})},
    desktopWindow:{ingestFocusAgent:({id})=>focus.push(id)}};
    for(const uri of links){const result=dc.parse(uri);if(!result.ok)throw Error(result.reason);
      parsed.push(JSON.stringify(result.parsed));K_r(result.parsed.link,ports);}`;
  vm.runInNewContext([...bits,code].join('\n'),box,{timeout:500,contextCodeGeneration:{strings:false,wasm:false}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(box.parsed.map(s=>JSON.parse(s)),ids.map(id=>({link:{version:1,route:'agent',id},canonicalUrl:grokBotLink(id)})));
  assert.deepEqual(box.errors,[]);assert.deepEqual(box.lookup,ids);assert.deepEqual(box.focus,ids);
});
