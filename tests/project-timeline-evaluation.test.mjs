// Blind expectations against product entry points, not a snapshot of today's live machine.
// Count each scenario once: positive readings, abstention and corrective lifecycle all matter.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {historicClaims} from '../dist/desktop/main/project-history-rebuild.mjs';
import {ProjectTimeline} from '../dist/desktop/main/project-timeline.mjs';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {projectTimelineScope,StewardTimeline} from '../dist/desktop/main/project-timeline-service.mjs';
import {locateProjectQuery} from '../dist/desktop/main/steward-locate.mjs';
import {parseTimelineCommand} from '../dist/desktop/shared/project-timeline.js';

const P='雾灯集市',N=[P,'纸工坊','雾灯集市 | 联机'],snap={lanes:[]};
const ref={provider:'codex',profile:'test-only',nativeId:'evaluation'};
const job={key:'test-job',version:'test-v1',ref,generation:'history:test',label:'合成原会话',strong:false,truncated:false};
const extract=(text,change={},at=50)=>historicClaims(P,N,{...job,...change},{text,ord:2,at});
const short=claims=>claims.map(c=>[c.facet,c.relation,c.value]);
const cases=[
  ['01 从 Grok Bot 移交 Codex 是两条分别有出处的时态事实','雾灯集市从 Grok Bot 移交给 Codex 接手',
    [['owner','previous','Grok Bot'],['owner','current','Codex']]],
  ['02 有当前负责人陈述','雾灯集市现在由陈月负责',[['owner','current','陈月']]],
  ['03 只有上一任，不冒充现任','雾灯集市之前由小周负责',[['owner','previous','小周']]],
  ['04 交付原话只形成待认进展','雾灯集市已经完成存档联测',[['progress','unspecified','雾灯集市已经完成存档联测']]],
  ['05 正在联调不升级成完工','雾灯集市正在联调房间列表',[['progress','unspecified','雾灯集市正在联调房间列表']]],
  ['06 无绑定的“本项目”不强加给当前项目','本项目现在由小周负责',[]],
  ['07 强绑定里的显式“本项目”可以回溯','本项目现在由小周负责',[['owner','current','小周']],{strong:true}],
  ['08 计划接手不是交接','雾灯集市打算由Claude负责',[]],
  ['09 用户问句不是自述','雾灯集市现在由张明负责吗？',[]],
  ['10 否定不是肯定','雾灯集市不是由李明负责',[]],
  ['11 使用工具不等于指定负责人','雾灯集市最早在Codex里进行开发',[]],
  ['12 后发 DSH 评审不等于接手','雾灯集市的流程评审由DSH负责',[],{ref:{...ref,provider:'dsh'}}],
  ['13 功能模块的负责人不是项目负责人','雾灯集市的登录模块由Codex负责',[]],
  ['14 子项目证据不归给父项目','雾灯集市 | 联机现在由陈月负责',[]],
  ['15 双项目混杂且无从确定，不提取','雾灯集市和纸工坊现在由陈月负责',[]]
];
for(const [name,text,want,over] of cases)test(name,()=>{
  const got=extract(text,over);
  assert.deepEqual(short(got),want);
  for(const e of got){assert.equal(e.mode,'candidate');assert.ok(e.evidence.anchor);assert.ok(text.includes(e.evidence.quote));}
});
function ledger(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());let grant='history:test';
  const l=new ProjectTimeline(db,e=>e.generation===grant,()=>100);
  const add=(value,at,facet='owner',anchor=value)=>l.ingest({project:P,value,facet,effectiveAt:at,
    evidence:{kind:'session',ref,generation:'history:test',label:'合成原会话',quote:value,anchor}});
  const accept=(value,at,facet,anchor)=>{const id=add(value,at,facet,anchor);l.review({id,action:'confirm'});return id;};
  return {l,db,grant:v=>grant=v,add,accept};
}
test('16 缺日期的已确认负责人不冒充现任',t=>{
  const {l,accept}=ledger(t);accept('小周',null);assert.equal(l.view(P).owner,null);assert.equal(l.view(P).history[0].effectiveAt,null);
});
test('17 后导入的旧消息不会覆盖新进度',t=>{
  const {l,accept}=ledger(t);accept('联测完成',85,'progress');accept('等待联测',20,'progress');
  assert.equal(l.view(P).progress.value,'联测完成');assert.equal(l.view(P,45).progress.value,'等待联测');
});
test('18 改正误归属不是制造一次交接',t=>{
  const {l,accept,add}=ledger(t),bad=accept('DSH',40);l.review({id:bad,action:'correct',value:'Codex'});
  assert.equal(add('DSH',40),null);assert.deepEqual(l.view(P).previousOwners,[]);assert.equal(l.view(P).owner.value,'Codex');
});
test('19 人工纠正进展后，另一条相同时间的镜像不起死回生',t=>{
  const {l,accept,add}=ledger(t),bad=accept('已上线',31,'progress','a');l.review({id:bad,action:'correct',value:'待发布'});
  assert.equal(add('已上线',31,'progress','b'),null);assert.equal(l.view(P).progress.value,'待发布');
});
test('20 真交接保留原负责人供回看',t=>{
  const {l,accept}=ledger(t),first=accept('Grok Bot',22);l.review({id:first,action:'transition',value:'Codex',effectiveAt:40});
  const v=l.view(P);assert.equal(v.owner.value,'Codex');assert.equal(v.previousOwners[0].value,'Grok Bot');assert.ok(l.evidence(first));
});
test('21 撤回最新进展后不拿上个里程碑冒充当前',t=>{
  const {l,accept}=ledger(t);accept('启动',1,'progress');const last=accept('已验收',70,'progress');
  l.review({id:last,action:'reject'});assert.equal(l.view(P).progress,null);assert.equal(l.view(P,69).progress.value,'启动');
});
test('22 重新连接产生新授权世代，旧引文在复核和读取时失效',t=>{
  const {l,accept,grant}=ledger(t),id=accept('小周',42);grant('new-generation');
  assert.equal(l.evidence(id),null);assert.equal(l.view(P).owner,null);assert.throws(()=>l.review({id,action:'correct',value:'小陈'}));
});
test('23 独立同时证据矛盾，不以导入顺序判定负责人',t=>{
  const {l,accept}=ledger(t);accept('A',21);accept('B',21);assert.equal(l.view(P).owner,null);assert.equal(l.view(P).conflicts.length,2);
});
test('24 同名不同身份项目，拒绝猜测或合并',()=>{
  assert.equal(projectTimelineScope(P,snap,{projects:[{id:'item:1',name:P},{id:'item:2',name:P}]}),null);
});
test('25 即使猜中另一项目的有效 claimId，也不能在本卡越权更正',t=>{
  const d=openWorkspace(':memory:'),store=new StewardStore(':memory:');t.after(()=>{store.db.close();d.close();});
  const service=new StewardTimeline(store.db,d,()=>[],()=>({status:()=>({permitted:[],enabled:false})}));
  const id=service.ledger.declare({project:'one',facet:'progress',value:'项目一的成果'});
  assert.throws(()=>service.change({op:'timeline-edit',claimId:id,messageId:1,action:'correct',value:'写到别处'},
    {key:'two',name:'项目二',sessions:[],itemId:null}));assert.equal(service.ledger.view('one').progress.id,id);
});
test('26 不同问法定位同一权威记录，更正后均不能答老负责人',t=>{
  const {l}=ledger(t),map={projects:[{id:'item:1',name:P}]},scope=projectTimelineScope(P,snap,map);
  const bad=l.declare({project:scope.key,facet:'owner',value:'Grok Bot'});l.review({id:bad,action:'correct',value:'Codex'});
  for(const question of ['雾灯集市现在是谁在负责','雾灯集市负责人是谁','谁在维护雾灯集市','雾灯集市现在交给谁了','雾灯集市的负责人换成谁了']){
    const q=locateProjectQuery(question,[P]);assert.deepEqual(q,{term:P,intent:'owner'},question);
    assert.equal(l.view(projectTimelineScope(q.term,snap,map).key).owner.value,'Codex',question);
  }
});
test('27 已确认负责人不被后来另一个工具的候选覆盖',t=>{
  const {l,accept}=ledger(t);accept('Codex',5);
  l.ingest({project:P,facet:'owner',value:'DSH',effectiveAt:90,evidence:{kind:'session',ref:{...ref,provider:'dsh'},
    generation:'history:test',label:'新会话的陈述',anchor:'new',quote:'本项目由DSH负责'}});
  const v=l.view(P);assert.equal(v.owner.value,'Codex');assert.equal(v.candidates[0].value,'DSH');
});
test('28 用户自己写的更正可独立保留，不拷贝已撤权原话',t=>{
  const {l,accept,grant}=ledger(t),id=accept('秘密的旧线索',35);l.review({id,action:'correct',value:'我本人'});
  grant('disabled');const v=l.view(P);assert.equal(v.owner.value,'我本人');assert.equal(v.owner.evidence.kind,'user');assert.ok(!JSON.stringify(v).includes('秘密'));
});
test('29 客户端不得通过命令自行指定项目或伪造证据',()=>{
  assert.equal(parseTimelineCommand({op:'timeline-edit',messageId:4,claimId:1,action:'confirm',project:'B'}),null);
  assert.equal(parseTimelineCommand({op:'timeline-declare',messageId:4,facet:'progress',value:'成功',evidence:{kind:'workspace'}}),null);
});
test('30 回望过去或未来，严格按有效时间，不用记录时间补齐历史',t=>{
  const {l}=ledger(t);
  l.declare({project:P,facet:'owner',value:'第一任',effectiveAt:50});l.declare({project:P,facet:'owner',value:'下一任',effectiveAt:120});
  assert.equal(l.view(P,49).owner,null);assert.equal(l.view(P).owner.value,'第一任');assert.equal(l.view(P,120).owner.value,'下一任');
});
