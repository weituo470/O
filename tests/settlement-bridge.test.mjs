import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync,spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {createInterface} from 'node:readline';

const script=fileURLToPath(new URL('../integrations/settlement-bridge/server.cjs',import.meta.url));
const card=['【ALL 任务结算卡 v1 · sample1】','1. 时间：未回报','2. 自评分：90/100｜已完成本地验收','3. 消耗 token：合计 85（已去重）','4. 结果与证据：两次验收均成功','5. 人类评分：待你评分','6. 状态与返工：已交付待验收｜0'].join('\n');
const event={session_id:'chat-1.A:2',card};
const make=(id,method,params)=>({jsonrpc:'2.0',...(id==null?{}:{id}),method,...(params?{params}:{})});
const init=make(1,'initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
const ready=make(null,'notifications/initialized');
const call=(id,args=event,params={})=>make(id,'tools/call',{name:'submit_task_card',arguments:args,...params});
const modern={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientInfo':{name:'fixtureModern',version:'1'},'io.modelcontextprotocol/clientCapabilities':{}};
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
function checkRule(text){
  assert.match(text,/闲聊.*不出卡/u);
  assert.match(text,/【ALL 任务结算卡 v1 · <[^\n]+>】\n1\. 时间：[^\n]+\n2\. 自评分：[^\n]+\n3\. 消耗 token：[^\n]+\n4\. 结果与证据：[^\n]+\n5\. 人类评分：默认同自评分\n6\. 状态与返工：[^\n]+/u);
  for(const word of ['0至100','未回报','已知 N（不完整）','合计 N（已去重）','已中止','首次为0','重试'])assert.ok(text.includes(word),word);
}
function fixture(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'all-bridge-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:3}));
  const dir=path.join(home,'local inbox');
  fs.mkdirSync(dir);return {home,dir};
}
function run(dir,input,options=[]){
  const r=spawnSync(process.execPath,[script,'--inbox',dir,...options],{input,encoding:'utf8',windowsHide:true,timeout:12000});
  assert.ifError(r.error);return r;
}
function mcp(dir,...messages){
  const r=run(dir,messages.map(x=>typeof x==='string'?x:JSON.stringify(x)).join('\n')+'\n');
  assert.equal(r.status,0,r.stderr);assert.equal(r.stderr,'');
  return r.stdout.trim().split('\n').map(l=>JSON.parse(l));
}
test('bridge: legacy MCP exposes only submission, queues exact card without app or credentials',t=>{
  const {dir}=fixture(t);
  const r=mcp(dir,make(0,'tools/list'),init,ready,make(2,'tools/list'),call(3,{...event,card:card.replaceAll('\n','\r\n')+'\r\n'}),make(4,'resources/list'),make(5,'tools/call',{name:'rate',arguments:{score:100}}));
  assert.equal(r[0].error.code,-32002);
  assert.equal(r[1].result.protocolVersion,'2025-11-25');
  assert.deepEqual(Object.keys(r[1].result.capabilities),['tools']);
  assert.deepEqual(r[2].result.tools.map(i=>i.name),['submit_task_card']);
  checkRule(r[1].result.instructions);checkRule(r[2].result.tools[0].description);
  const ack=JSON.parse(r[3].result.content[0].text);
  assert.equal(ack.status,'queued');assert.match(ack.event_id,ID);
  assert.deepEqual(fs.readdirSync(dir),[ack.event_id+'.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,ack.event_id+'.json'),'utf8')),{v:1,...event});
  assert.equal(r[4].error.code,-32601);assert.equal(r[5].error.code,-32602);
});
test('bridge: modern protocol discovers or calls directly; mismatched versions cannot submit',t=>{
  const {dir}=fixture(t);
  const newCard=card.replace('待你评分','默认同自评分');
  const r=mcp(dir,call(1,{...event,card:newCard},{_meta:modern}),make(2,'server/discover',{_meta:modern}),make(3,'tools/list',{_meta:modern}),
    call(4,event,{_meta:{...modern,'io.modelcontextprotocol/protocolVersion':'2099-01-01'}}),
    call(5,event,{_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}));
  assert.equal(JSON.parse(r[0].result.content[0].text).status,'queued');assert.equal(r[0].result.resultType,'complete');
  assert.ok(r[1].result.supportedVersions.includes('2026-07-28'));assert.equal(r[1].result._meta['io.modelcontextprotocol/serverInfo'].name,'all-task-settlements');
  checkRule(r[1].result.instructions);checkRule(r[2].result.tools[0].description);
  assert.equal(r[2].result.tools.length,1);assert.equal(r[3].error.code,-32022);assert.equal(r[4].error.code,-32602);
  const [name]=fs.readdirSync(dir);assert.equal(fs.readdirSync(dir).length,1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,name),'utf8')).card,newCard);
});
test('bridge: rejects role impersonation, text around card, forged human score, secrets, traversal, invalid score & token count',t=>{
  const {dir}=fixture(t);
  const cases=[{...event,provider:'claude'},{...event,human_score:100},{...event,session_id:'../my-secret'}, {...event,session_id:'sk-'+'z'.repeat(18)},
    ...['这里是之前的整段对话。\n'+card,card+'\n之前的聊天',card.replace('待你评分','93/100'),card.replace('90/100','101/100'),card.replace('两次验收均成功','sk-'+'x'.repeat(32)),
      card.replace('合计 85（已去重）','主 85；子 1；合计 85（已去重）'),card.replace('两次验收均成功','x'.repeat(2410)),card+'\n\n'].map(x=>({...event,card:x}))];
  const r=mcp(dir,init,ready,...cases.map((c,i)=>call(i+2,c)));
  for(const res of r.slice(1)){assert.equal(res.result.isError,true);assert.doesNotMatch(JSON.stringify(res),/sk-xxxxx/u);}
  assert.deepEqual(fs.readdirSync(dir),[]);
});
test('bridge: malformed and oversized NDJSON recover on the next frame; notifications cannot submit',t=>{
  const {dir}=fixture(t),out=mcp(dir,'{bad','z'.repeat(40000),init,ready,
    make(null,'tools/call',{name:'submit_task_card',arguments:event}),call(4));
  assert.equal(out.length,4);assert.equal(out[0].error.code,-32700);assert.equal(out[1].error.code,-32700);
  assert.equal(out[3].result.isError,false);assert.equal(fs.readdirSync(dir).length,1);
});
test('bridge: single-submit CLI accepts one JSON from stdin, returns opaque queued id; malformed CLI exits nonzero without leaking content',t=>{
  const {dir}=fixture(t);
  const good=run(dir,JSON.stringify(event,null,2),['--submit']);
  assert.equal(good.status,0,good.stderr);assert.equal(good.stderr,'');
  const ack=JSON.parse(good.stdout);assert.deepEqual(Object.keys(ack).sort(),['event_id','status']);assert.equal(ack.status,'queued');assert.match(ack.event_id,ID);
  for(const input of ['{secret body',JSON.stringify({...event,userScore:99}),JSON.stringify(event)+JSON.stringify(event),'z'.repeat(40000)]){
    const bad=run(dir,input,['--submit']);assert.notEqual(bad.status,0);assert.equal(bad.stdout,'');assert.doesNotMatch(bad.stderr,/secret body/u);
  }
  assert.notEqual(run(dir,JSON.stringify(event),['--submit','--arbitrary']).status,0);
  assert.deepEqual(fs.readdirSync(dir),[ack.event_id+'.json']);
});
test('bridge: missing, relative and junction/symlink inboxes do not enroll anywhere',t=>{
  const {home,dir}=fixture(t);
  const absent=path.join(home,'disabled'),link=path.join(home,'link');
  fs.symlinkSync(dir,link,process.platform==='win32'?'junction':'dir');
  for(const bad of [absent,link,'relative-inbox']){
    const res=run(bad,JSON.stringify(event),['--submit']);
    assert.notEqual(res.status,0);assert.equal(res.stdout,'');assert.ok(!res.stderr.includes(bad));
  }
  assert.equal(fs.existsSync(absent),false);assert.deepEqual(fs.readdirSync(dir),[]);
});
test('bridge: a full spool fails closed rather than acknowledging, dropping or overwriting older reports',t=>{
  const {dir}=fixture(t);
  for(let i=0;i<1024;i++)fs.writeFileSync(path.join(dir,i+'.json'),'retained');
  const res=run(dir,JSON.stringify(event),['--submit']);assert.notEqual(res.status,0);assert.match(res.stderr,/积压/u);
  assert.equal(res.stdout,'');assert.equal(fs.readdirSync(dir).length,1024);assert.equal(fs.readFileSync(path.join(dir,'0.json'),'utf8'),'retained');
});
test('bridge: enrollment revoked while a client is open cannot be silently re-created',async t=>{
  const {dir}=fixture(t),child=spawn(process.execPath,[script,'--inbox',dir],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  t.after(()=>{if(child.exitCode===null)child.kill();});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  child.stdin.write(JSON.stringify(init)+'\n');assert.ok(JSON.parse((await lines.next()).value).result);
  fs.rmdirSync(dir);
  child.stdin.write(JSON.stringify(ready)+'\n'+JSON.stringify(call(6))+'\n');
  assert.equal(JSON.parse((await lines.next()).value).result.isError,true);assert.equal(fs.existsSync(dir),false);
  const end=once(child,'exit');child.stdin.end();await end;
});
