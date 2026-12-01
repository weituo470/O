import assert from 'node:assert/strict';
import test from 'node:test';
import {locateProjectReply,locateAsksDevelopmentProgress} from '../dist/desktop/main/steward-locate.mjs';

const title='工作台';
const session=(id,provider,updatedAt,extra={})=>({profile:'qa',provider,nativeId:id,title:id,updatedAt,archived:false,stale:false,...extra});
const group=(id,name,sessions,extra={})=>({id,name,sessions,progress:'',takeover:null,...extra});
const snap=(...projects)=>({lanes:[{id:'software',projects}]});
const call=(intent,s,proof=[],note)=>locateProjectReply(title,s,[],proof,['codex','dsh'],intent,note);
const old=session('方案稿','codex','2026-01-01T10:00Z'),active=session('运行记录','dsh','2026-01-03T10:00Z'),attested=session('验收稿','claude','2026-01-02T10:00Z');
const base=()=>group('item:A',title,[old,active,attested],{itemId:'A',takeover:old,progress:'档案中的里程碑'});
const ids=r=>r.links.map(l=>l.ref.nativeId);

test('explicit handoff, latest activity and confirmed result stay independently attributed and locatable',()=>{
  const s=snap(base()),proof=[{...attested,text:'回归完成'}];
  const r=call('owner',s,proof);
  assert.match(r.reply,/已指定接手：Codex · 方案稿/);
  assert.match(r.reply,/最近活动：DSH · 运行记录/);
  assert.match(r.reply,/已确认的进展：回归完成（出处：Claude 桌面版 · 验收稿）/);
  assert.deepEqual(ids(r),[old.nativeId,active.nativeId,attested.nativeId]);
  const which=call('session',s,proof);
  assert.deepEqual(ids(which),[active.nativeId,attested.nativeId,old.nativeId]);
  assert.doesNotMatch(which.reply,/回归完成|已指定接手/);
  // Query returns most recently confirmed facts first, not the last active source.
  assert.match(call('progress',s,[...proof,{...active,text:'较早确认的事实'}]).reply,/已确认的进展：回归完成/);
});

test('archived, revoked and foreign-profile receipts cannot attest ownership, progress, or original chat links',()=>{
  const bad=session('不要显示这条','dsh','2026-02-01T10:00Z',{archived:true});
  const p=group('item:A',title,[active,bad],{itemId:'A',takeover:{...active,profile:'old'},progress:'档案中确认的阶段'});
  const r=call('owner',snap(p),[{...bad,text:'旧的私密内容'},{...active,profile:'other',text:'其它账号'}]);
  assert.match(r.reply,/没有已确认的接手会话/);
  assert.match(r.reply,/项目档案中已确认的进展：档案中确认的阶段/);assert.match(r.reply,/最近活动：DSH/);
  assert.doesNotMatch(r.reply,/旧的私密内容|不要显示这条|其它账号/);assert.deepEqual(ids(r),[active.nativeId]);
  assert.match(call('owner',snap({...p,sessions:[]})).reply,/档案中确认的阶段/);
});

test('prefer a precise canonical project over a child; with only children, offer labeled related links but not their owners',()=>{
  const child=group('workspace:child',title+' ｜ 支线',[active],{takeover:active,progress:'不要报告为主项目进展'});
  const main=group('workspace:base',title,[old],{takeover:old});
  const found=call('owner',snap(main,child));assert.deepEqual(ids(found),[old.nativeId]);assert.match(found.reply,/已指定接手：Codex/);
  const hint=call('owner',snap(child),[{...active,text:'子项目的私有进度'}]);
  assert.match(hint.reply,/子项目/);assert.match(hint.reply,/没有已确认的接手会话/);
  assert.doesNotMatch(hint.reply,/已指定接手：|不要报告为主项目进展|子项目的私有进度/);
  assert.deepEqual(ids(hint),[active.nativeId]);
});

test('same title is not same identity; one canonical project across lane views is not ambiguous',()=>{
  const a=base(),other=group('workspace:other',title,[session('同名另项目','grokbot','2026-01-04T10:00Z')],{progress:'另一档案'});
  const ambiguous=call('owner',snap(a,other));assert.match(ambiguous.reply,/2 个不同项目/);
  assert.doesNotMatch(ambiguous.reply,/已指定接手：|另一档案|档案中的里程碑/);assert.equal(ids(ambiguous).length,2);
  const exact=call('owner',snap(a,{...a,id:'item:A:view:life',canonicalId:a.id}));
  assert.doesNotMatch(exact.reply,/不同项目/);assert.equal(new Set(ids(exact)).size,ids(exact).length);
});

test('independent progress retains its original chat; newer mentions are separate from project activity and ownership',()=>{
  const main=group('item:A',title,[{...old,reason:'bound'}],{itemId:'A',takeover:old});
  const later=session('新提及','antigravity','2026-02-04T10:00Z',{title:title+'交流'});
  const laterChild=session('子项提及','dsh','2026-02-05T10:00Z',{title:title+'｜支线任务'});
  const conflict=session('冲突项','dsh','2026-02-06T10:00Z',{reason:'conflict'});
  const elsewhere=session('其它项目','codex','2026-02-07T10:00Z');
  const child=group('item:b',title+' ｜ 支线',[],{itemId:'b'});
  const s=snap(main,child,group('item:else','其它项目',[elsewhere],{itemId:'else'}),
    ...[attested,later,laterChild,conflict].map(h=>group('independent:'+h.nativeId,h.title,[h])));
  const records=[{...elsewhere,text:'其它项目记录'},{...laterChild,text:'子项目记录'},
    {...conflict,text:'档案关联冲突'},{...attested,text:'跨工具确认的成果'}];
  const r=call('owner',s,records);
  assert.match(r.reply,/已指定接手：Codex · 方案稿/);assert.match(r.reply,/方案稿[^\n]*已绑定项目/);
  assert.match(r.reply,/已确认的进展：跨工具确认的成果（出处：Claude 桌面版 · 验收稿）/);
  assert.match(r.reply,/最近活动：Claude 桌面版 · 验收稿/);assert.match(r.reply,/更晚的提及，未证实项目归属/);
  assert.doesNotMatch(r.reply,/子项提及|其它项目记录|子项目记录|档案关联冲突/);
  assert.deepEqual(ids(r),[old.nativeId,attested.nativeId,later.nativeId]);
  assert.deepEqual(ids(call('session',s,records)).slice(0,2),[attested.nativeId,later.nativeId]);
  const general=snap(main,child,group('workspace:general','个人工作区',[attested,later,laterChild,conflict]),
    group('item:else','其它项目',[elsewhere],{itemId:'else'}));
  const inShared=call('owner',general,records);assert.deepEqual(ids(inShared),ids(r));
  assert.equal(inShared.reply,r.reply);
});

test('confirmed project note without a session is clearly sourced and cannot become an owner or activity',()=>{
  const note='当时已确认阶段一通过';
  const r=call('owner',snap(),[],note);assert.match(r.reply,/你已确认的项目记录（未绑定原会话）：当时已确认阶段一通过/);
  assert.match(r.reply,/没有已确认的接手会话/);assert.deepEqual(r.links,[]);
  assert.doesNotMatch(r.reply,/已指定接手：|最近活动：|已确认的进展：/);
  const r2=call('progress',snap(base()),[],note);assert.match(r2.reply,/项目档案中已确认的进展/);assert.doesNotMatch(r2.reply,/当时已确认阶段一通过/);
  const inferred=call('session',snap(group('item:A',title,[{...active,reason:'name'},{...old,reason:'cwd'}])));
  assert.match(inferred.reply,/名称线索关联/);assert.match(inferred.reply,/工作目录关联/);assert.doesNotMatch(inferred.reply,/已绑定/);
});

test('a miss on 纸工坊 surfaces concrete, reversible near-title leads from different tools without turning them into a project or an owner',()=>{
  const ss=(id,provider,title,day,extra={})=>session(id,provider,'2026-12-'+String(day).padStart(2,'0')+'T00:00Z',{title,...extra});
  const a=ss('a','antigravity','纸艺工坊 | 地图原型',1),b=ss('b','dsh','纸 · 工坊二轮验收',2),
    c=ss('c','codex','别人工坊里的纸',4),foreign=ss('f','grokbot','纸艺工坊素材',5);
  const root=(s)=>group('independent:'+s.nativeId,s.title,[s]);
  const map=snap(root(a),root(b),root(c),root(ss('arch','codex',a.title,5,{archived:true})),
    root(ss('stale','codex',a.title,5,{stale:true})),root(ss('bad','codex',a.title,5,{reason:'conflict'})),
    group('item:foreign','另一个工程',[foreign],{itemId:'foreign',takeover:foreign,progress:'不应显示的成果'}));
  const r=locateProjectReply('纸工坊',map,[],[],['dsh','antigravity'],'owner');
  assert.deepEqual(ids(r),['b','a']);assert.deepEqual(r.links[1].ref,{nativeId:'a',profile:'qa',provider:'antigravity'});
  assert.match(r.reply,/名称相近的候选/);assert.match(r.reply,/没有已确认的接手/);
  assert.doesNotMatch(r.reply,/最近活动：|已指定接手：|已确认的进展：|不应显示的成果|别人工坊/);
  // Exact results always win; approximate options must not crowd them out.
  const exact=ss('e','claude','纸工坊首版',1);
  const found=locateProjectReply('纸工坊',snap(...map.lanes[0].projects,root(exact)),[],[],[],'session');
  assert.deepEqual(ids(found),['e']);assert.doesNotMatch(found.reply,/名称相近的候选/);
});

test('a verified project name can supply attributable status leads even without an original session, not a claimed delivery',()=>{
  const notes=[{source:'STATUS.md',text:'跨平台输入框处于试用阶段'},{source:'项目登记 · 上次任务',text:'准备在移动设备上验证'}];
  const result=locateProjectReply('雾灯集市',snap(),[],[],['dsh'],'owner',undefined,notes);
  assert.match(result.reply,/没有已确认的接手/);assert.match(result.reply,/未核实是否仍是最新进展/);
  assert.match(result.reply,/STATUS\.md：跨平台输入框处于试用阶段/);assert.deepEqual(ids(result),[]);
  assert.doesNotMatch(locateProjectReply('雾灯集市',snap(),[],[],['dsh'],'session',undefined,notes).reply,/跨平台输入框/);
});

test('a combined owner/progress question keeps the recorded main owner first and marks fresher child activity as an independent lead',()=>{
  const term='雾灯集市',q='请问我的雾灯集市的开发最新进度是哪个在负责？';
  const ask=q=>locateProjectReply(term,s,[],[],['dsh','codex'],'owner',undefined,[],locateAsksDevelopmentProgress(q));
  const s=snap(group('item:main',term,[old],{itemId:'main',takeover:old,progress:'主项目基线'}),
    group('workspace:child',term+'｜雨棚材质',[active],{takeover:active,progress:'子项目验收并非主项目验收'}));
  assert.equal(locateAsksDevelopmentProgress(q),true);assert.equal(locateAsksDevelopmentProgress('雾灯集市是谁在负责？'),false);
  const r=ask(q);assert.deepEqual(ids(r),[old.nativeId,active.nativeId]);assert.match(r.reply,/已指定接手：Codex · 方案稿/);
  assert.match(r.reply,/时间更晚的子项目活动：雾灯集市｜雨棚材质；不代表主项目接手或验收/);
  assert.doesNotMatch(r.reply,/子项目验收并非主项目验收|已指定接手：DSH/);
  assert.deepEqual(ids(ask('雾灯集市是谁在负责？')),[old.nativeId]);
});
