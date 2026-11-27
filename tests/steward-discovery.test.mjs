import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverMemories} from '../dist/desktop/main/steward-discovery.mjs';
const read=(text,opts={})=>discoverMemories({role:'user',text,...opts});
test('records first-person preferences, background and goals with verbatim evidence',()=>{
 const text='我偏好先验证再发布。';
 assert.deepEqual(read(text),[{kind:'person',project:'',facet:'preference',value:'我偏好先验证再发布',evidence:text}]);
 assert.deepEqual(read('我手上有近10个AI订阅。我长期偏好自己掌握数据。我的职业目标是独立开发。').map(x=>x.facet),['background','preference','goal']);
});
test('both portfolio and newly declared names may anchor project ambitions; evidence stays local and verbatim',()=>{
 const a=read('我在开发潮汐这个项目，短期目标是报名设计展。我打算长期维护这个作品。我的目标是做独立开发者。');
 assert.deepEqual(a.map(x=>[x.project,x.facet]),[['潮汐','shortGoal'],['潮汐','longGoal'],['','goal']]);
 assert.equal(a[0].evidence,'我在开发潮汐这个项目，短期目标是报名设计展。');
 const b=read('潮汐的初衷是保留社区记忆。目前已经完成访谈。',{projectNames:['潮汐']});
 assert.deepEqual(b.map(x=>[x.project,x.facet]),[['潮汐','motivation'],['潮汐','progress']]);
 assert.equal(read('目前已完成演示。',{projectHint:'白杉'})[0].project,'白杉');
});
test('will not learn from non-user roles, questions, negative plans, hypothetical statements, quotes, commands, or credentials',()=>{
 for(const role of ['assistant','system','tool'])assert.deepEqual(read('我偏好先验证再发布',{role}),[]);
 for(const s of ['我偏好先验证再发布吗？','我不再偏好先验证再发布。','如果我偏好先验证再发布。','据说“我偏好茶”。',
 '她说：我偏好茶。','以下是日志：\n我偏好先验证再发布。','日志：\n我偏好先验证再发布。','> 我偏好先验证。','我偏好先验证，密码为例子。',
 '我的目标是使用 https://example.test','潮汐目前已经完成了吗？','不要记住：我偏好先验证再发布。','帮我写一句我偏好先验证'])assert.deepEqual(read(s,{projectNames:['潮汐']}),[],s);
});
test('does not assign stories to ambiguous projects or embedded latin substrings; limits processing',()=>{
 assert.deepEqual(read('花园和星砂的目标是做个演示',{projectNames:['花园','星砂']}),[]);
 assert.deepEqual(read('install的目的是演示',{projectNames:['ALL']}),[]);
 assert.equal(read('我偏好'+ '甲'.repeat(4000)).length,0);
 assert.equal(read(Array.from({length:9},(_,i)=>'我偏好做第'+i+'种练习。').join('')).length,6);
});
test('project decisions, constraints, requirements and authored activities do not depend on a rigid template',()=>{
 const opts={projectNames:['潮汐','白杉']};const inside={...opts,projectHint:'潮汐'};
 for(const [s,facet,project] of [
  ['我希望这个作品能把社区故事留下来。','requirement','潮汐'],['这个项目的关键是让用户自己决定如何保存。','requirement','潮汐'],
  ['潮汐必须离线工作。','constraint','潮汐'],['我决定潮汐优先做无障碍阅读。','decision','潮汐'],
  ['我打算把晨星做成可以持续维护的知识库。','requirement','晨星'],['我正在做白杉。','progress','白杉']]){
   const r=read(s,inside);assert.equal(r.length,1,s);assert.deepEqual([r[0].project,r[0].facet,r[0].evidence],[project,facet,s],s);
 }
 for(const s of ['我在做饭。','帮我给潮汐写一句这个项目的关键是体验。','我希望这个作品能离线工作。','我想要你运行测试。'])
  assert.deepEqual(read(s),[],s);
});
test('Chinese working styles and explicit English self-description, not generic imperatives',()=>{
 for(const [s,facet] of [['我是重度AI用户。','background'],['我一般先把证据整理出来。','preference'],['I work as a researcher.','background'],['I prefer to test before shipping.','preference'],
 ['My career goal is to build useful tools.','goal'],['I want this app to remain usable without a network.','requirement']]){
 const r=read(s,{projectHint:'Atlas'});assert.equal(r[0]?.facet,facet,s);assert.equal(r[0].kind,facet==='requirement'?'project':'person');
 }
 for(const s of ['Please build Atlas to impress investors.','I prefer you to rewrite this.','Could you write I work as a researcher?','I am online.','据说我希望这个作品赚钱。'])
  assert.deepEqual(read(s,{projectHint:'Atlas'}),[],s);
});
