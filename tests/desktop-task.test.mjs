import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {backgroundDesk} from '../dist/desktop/main/background-desktop.mjs';
import {createDesktopTasks} from '../dist/desktop/main/desktop-task.mjs';
const grok={op:'start',app:'Grok Bot.exe',goal:'帮我在 Grok Bot 里建一个叫 META 的私人 Bot'};
const nav={op:'start',app:'Notepad.exe',goal:'帮我在记事本里打开设置'};
function setup(){
 const w={pid:5,hwnd:9,foreground_process:false};
 const f={db:new DatabaseSync(':memory:'),w,controls:['创建 Bot','浏览团队 Bot'],reads:0,writes:[],calls:[],scope:'a',gen:'g',status:'missing',now:2000000,modelCalls:[],plan:async()=> '停止'};
 f.onAction=(label,txt)=>{
   if(label==='创建 Bot')f.controls=['Bot 名称','创建','更改可见性（当前：仅自己）'];
   if(label==='创建'){assert.equal(f.draft,'META');f.status='present';f.controls=['已创建'];}
   if(label==='Bot 名称')f.draft=txt;
 };
 const desk=backgroundDesk(async()=>({close(){},call:async(name,args)=>{
   f.calls.push({name,args});
   if(name==='list_windows')return {windows:[w]};
   if(name==='inspect_window'){f.reads++;return {...w,snapshot:''+f.reads,elements:f.controls.map((label,i)=>({role:label==='Bot 名称'?'edit':'button',label,actions:label==='Bot 名称'?['type']:['click'],element_token:f.reads+':'+i}))};}
   assert.equal(args.snapshot,''+f.reads);assert.match(args.element_token,new RegExp('^'+f.reads+':'));
   const label=f.controls[Number(args.element_token.split(':')[1])];f.writes.push([label,args.text]);f.onAction(label,args.text);
   return {status:'submitted',delivery:'background'};
 }}));
 f.spawn=()=>createDesktopTasks({desk,db:f.db,roster:()=>({scope:f.scope,generation:f.gen,state:f.status}),now:()=>f.now,plan:async arg=>{f.modelCalls.push(arg);return f.plan(arg);}});
 f.engine=f.spawn();const run=(cmd,owner=1)=>f.engine.execute(owner,cmd);
 f.run=run;f.confirm=(v,op='confirm')=>run({op,id:v.id});
 return f;
}
test('private META: explicit scoped chat approval; current controls, typed name, independent roster proof, no model/duplicate',async()=>{
 const f=setup(),v=await f.run(grok);assert.equal(v.state,'confirm');assert.equal(f.writes.length,0);
 await assert.rejects(f.run({op:'confirm',id:v.id},99),/过期/u);
 const result=await f.confirm(v);assert.equal(result.state,'done');assert.match(result.note,/名册核实/u);
 assert.deepEqual(f.writes,[['创建 Bot',undefined],['Bot 名称','META'],['创建',undefined]]);
 assert.equal((await f.confirm(v)).state,'done');assert.equal((await f.run(grok)).state,'done');assert.equal(f.writes.length,3);assert.equal(f.modelCalls.length,0);
});
test('uncertain final submission stays pending even across restart and a fresh request; owner may recheck, never replay',async()=>{
 const f=setup(),old=f.onAction;f.onAction=(label,text)=>{if(label==='创建')throw Error('transport dropped');old(label,text);};
 let v=await f.run(grok);v=await f.confirm(v);assert.equal(v.state,'waiting');assert.equal(f.writes.length,3);
 f.engine.close();f.engine=f.spawn();v=await f.run(grok);assert.equal(v.state,'waiting');
 f.status='present';v=await f.confirm(v,'recheck');assert.equal(v.state,'done');assert.equal(f.writes.length,3);
});
test('foreground, duplicate controls, different account/window/shape, stale confirmation and existing drafts fail closed',async()=>{
 for(const k of ['front','duplicate','scope','window','shape','stale','form','genericPlus','priv']){const f=setup();
   if(k==='form')f.controls=['名称','创建'];if(k==='genericPlus')f.controls=['+','添加'];if(k==='duplicate')f.controls=['创建 Bot','创建 Bot'];
   if(k==='priv'){const o=f.onAction;f.onAction=(s,t)=>{o(s,t);if(s==='创建 Bot')f.controls.push('团队可见');};}
   let v=await f.run(grok);if(k==='front')f.w.foreground_process=true;if(k==='scope')f.scope='b';if(k==='window')f.w.hwnd++;
   if(k==='shape')f.controls.push('新会话');if(k==='stale')f.now+=120001;
   if(v.state==='confirm')v=await f.confirm(v);
   assert.equal(v.state,'blocked',k);assert.equal(f.writes.length,k==='priv'?1:0,k);assert.equal(f.modelCalls.length,0,k);
 }
});
test('explicit low-risk settings from chat can navigate with zero prompts; verifying the new panel, not the old button',async()=>{
 for(const verified of [false,true]){const f=setup();f.controls=['设置','个人文件标题'];f.onAction=()=>{if(verified)f.controls=['App theme','When Notepad starts','返回'];};
   const v=await f.run(nav);assert.equal(v.state,verified?'done':'blocked');assert.match(v.note,verified?/已进入设置/u:/尚未出现/u);
   assert.deepEqual(f.writes,[['设置',undefined]]);assert.equal(f.modelCalls.length,0);assert.ok(f.calls.filter(x=>x.name==='list_windows').every(x=>x.args.app==='Notepad.exe'));
 }
});
test('no named application, risky task, unsafe target, ambiguous settings: no writes, no disclosure',async()=>{
 for(const goal of ['打开设置','在记事本里删除然后打开设置','如果我在记事本里打开设置','帮我在记事本里打开设置']){const f=setup();f.controls=['设置','Settings','搜索'];const v=await f.run({...nav,goal});assert.equal(v.state,'blocked');assert.equal(f.writes.length,0);assert.equal(f.modelCalls.length,0);}
});
test('read-only inspection does not require model, cannot click; navigational fallback shares only approved generic controls and verifies goal-specific new markers',async()=>{
 const f=setup();f.controls=['Search','私有文件标题','账号密钥','Details'];
 let v=await f.run({...nav,goal:'核对记事本里的搜索按钮'});assert.equal(v.state,'done');assert.equal(f.modelCalls.length,0);assert.equal(f.writes.length,0);
 f.onAction=label=>{assert.equal(label,'Search');f.controls=['Search','Clear search','私有聊天'];};
 f.plan=async({controls})=>{assert.deepEqual(controls,['Search','Details']);return '点击 1';};
 v=await f.run({...nav,goal:'在记事本里帮我找出怎么进入搜索面板'});assert.equal(v.state,'confirm');assert.ok(!v.note.includes('私有'));assert.equal(f.modelCalls.length,0);
 v=await f.confirm(v);assert.equal(v.state,'done');assert.equal(f.modelCalls.length,1);assert.equal(f.writes.length,1);
});
test('model cannot invent success using unrelated visible control or use an unlisted operation; repeated step stops',async()=>{
 for(const s of ['核对 1','点击 3','点击「删除」','点击 1\n核对 2','点击 1']){const f=setup();f.controls=['Details','Search','删除'];f.plan=async()=>s;f.onAction=()=>{};
   let v=await f.run({...nav,goal:'在记事本里帮我找出怎么进入搜索面板'});v=await f.confirm(v);
   assert.equal(v.state,'blocked');assert.equal(f.writes.length,s==='点击 1'?1:0);}
});
test('cancel during model read or before confirmation cannot dispatch',async()=>{
 const f=setup();f.controls=['Search'];let ready;const started=new Promise(r=>{ready=r;});let release;
 f.plan=async()=>{ready();return new Promise(r=>{release=r;});};let v=await f.run({...nav,goal:'在记事本里帮我找出怎么进入搜索面板'});
 const pending=f.confirm(v);await started;assert.equal((await f.confirm(v,'cancel')).state,'cancelled');release('点击 1');assert.equal((await pending).state,'cancelled');assert.equal(f.writes.length,0);
});
test('positive private visibility proof required both before type and before submission; selectable private is not current state',async()=>{
 for(const [when,label] of [['创建 Bot',''],['创建 Bot','私有'],['创建 Bot','可见性：仅自己'],['Bot 名称','私有']]){
   const f=setup(),prev=f.onAction;f.onAction=(s,t)=>{prev(s,t);if(s===when)f.controls=['Bot 名称','创建',label].filter(Boolean);};
   const pending=await f.run(grok);assert.equal((await f.confirm(pending)).state,'blocked');
   assert.ok(!f.writes.some(([s])=>s==='创建'));assert.equal(f.draft,when==='Bot 名称'?'META':undefined);
 }
});
test('ordinary spoken wording and no-mouse/no-model constraints: local operations do not transmit data; unsupported stays local',async()=>{
 for(const goal of ['Grok Bot 里我需要一个叫 META 的私人 Bot，帮我建好','帮我在 Grok Bot 里建一个叫 META 的 Bot，不要动我的鼠标。']){const f=setup();let v=await f.run({...grok,goal});assert.equal(v.state,'confirm',goal);assert.equal((await f.confirm(v)).state,'done');assert.equal(f.modelCalls.length,0);}
 for(const goal of ['记事本的设置帮我打开一下，别用模型','别用模型，在记事本里打开设置','记事本的设置帮我打开一下，勿抢焦点']){const f=setup();f.controls=['设置'];f.onAction=()=>{f.controls=['App theme','When Notepad starts'];};assert.equal((await f.run({...nav,goal})).state,'done',goal);assert.equal(f.modelCalls.length,0);}
 for(const boundary of ['别用模型','不要调用模型','不调用模型','仅本机']){const f=setup();f.controls=['搜索'];const v=await f.run({...nav,goal:'在记事本里帮我找出怎么进入搜索面板，'+boundary});assert.equal(v.state,'blocked',boundary);assert.match(v.note,/未向模型/u);assert.equal(f.modelCalls.length,0);}
});
