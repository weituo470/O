import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPortfolio,portfolioReply,portfolioIntent} from '../dist/desktop/main/steward-portfolio.mjs';
const session=(i,provider='codex',extra={})=>({provider,profile:'QA-only',nativeId:'native-'+i,title:'do not expose',stale:false,archived:false,...extra});
const project=(id,name,sessions=[],extra={})=>({id,name,itemId:null,intent:'',progress:'',takeover:null,sessions,...extra});
test('personal oral project has searchable short, long and progress beliefs without a tool or work item',()=>{
 const memory=['motivation','shortGoal','longGoal','progress'].map((facet,i)=>({project:'潮汐',facet,text:['为海洋教育','参加海洋黑客松','做成个人代表作','已经完成首版'][i]}));
 const map=buildPortfolio({lanes:[]},[...memory,{project:'不应出现',facet:'goal',text:'待确认',status:'pending'}]);
 assert.equal(map.projects.length,1);assert.equal(map.projects[0].kind,'remembered');
 for(const [q,answer] of [['我为什么做潮汐？','为海洋教育'],['潮汐的短期和长期目标分别是什么？','做成个人代表作'],['潮汐目前进展如何？','已经完成首版']]){
  assert.ok(portfolioIntent(q));assert.ok(portfolioReply(q,map).includes(answer));
 }
 assert.match(portfolioReply('我为什么做潮汐',map),/海洋黑客松/);
 assert.equal(portfolioReply('请创作潮汐项目文案',map),null);
});
test('distinct homonyms stay distinct, track views merge by identity, unattached sessions never count as projects',()=>{
 const s=session(1),s2=session(2,'dsh');
 const map=buildPortfolio({lanes:[{id:'software',projects:[
    project('workspace:a','同名',[s,s2]),project('workspace:b','同名',[session(3)]),
    project('independent:x','独立标题',[session(4),session(5,'dsh',{archived:true})]),
    project('item:abcd','已建项目',[],{itemId:'abcd',intent:'办学'})]},
    {id:'life',projects:[project('workspace:a:view:life','同名',[s]),project('workspace:gone','离线档案',[session(1,'dsh',{stale:true})])]}]},
   [{project:'同名',facet:'motivation',text:'不能随意匹配至单个目录'}]);
 assert.equal(map.totalSessions,4);assert.equal(map.unassignedSessions,1);
 assert.equal(map.projects.length,4);
 const a=map.projects.find(p=>p.id==='workspace:a');assert.equal(a.sessions,2);assert.deepEqual(a.providers,['codex','dsh']);assert.deepEqual(a.tracks,['software','life']);
 assert.equal(a.facts.length,0);
 assert.match(portfolioReply('同名的目标是什么',map),/匹配到多个/);
 assert.match(portfolioReply('查看项目编号 1',map),/办学/);
 assert.match(portfolioReply('项目覆盖如何？',map),/有动机或目标记录：2\/4/);
 assert.doesNotMatch(portfolioReply('我有哪些项目',map),/native-|QA-only|独立标题|离线档案/);
});
test('all projects beyond the relevent-context cap are reachable with page and ordinal; off-topic questions are not claimed',()=>{
 const map=buildPortfolio({lanes:[{id:'software',projects:Array.from({length:28},(_,i)=>project('item:'+i,'项目'+String(i).padStart(2,'0'),[],{itemId:String(i),progress:'进展'+i}))}]});
 assert.equal(map.projects.length,28);
 const pages=[1,2,3].map(n=>portfolioReply('我的项目第 '+n+' 页',map));
 for(const p of map.projects)assert.ok(pages.some(page=>page.includes(p.name)));
 assert.match(portfolioReply('我的项目第 4 页',map),/共有 3 页/);
 assert.ok(portfolioReply('查看项目编号 28',map).includes('进展27'));
 assert.equal(portfolioReply('帮我写一个项目计划',map),null);
 assert.equal(portfolioReply('岩石项目的短期目标是什么？',map),null);
});
