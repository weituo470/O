import assert from 'node:assert/strict';
import test from 'node:test';
import {locateProjectQuery} from '../dist/desktop/main/steward-locate.mjs';

test('natural owner and latest-session questions resolve both with and without known project names',()=>{
  for(const names of [[],['雾灯集市','雾灯集市 | 雨棚材质调试','纸工坊']]){
    assert.deepEqual(locateProjectQuery('请问我的雾灯集市的开发最新进度是哪个在负责？',names),{term:'雾灯集市',intent:'owner'});
    assert.deepEqual(locateProjectQuery('我有一个纸工坊的项目你帮我查一下，最近的会话在哪',names),{term:'纸工坊',intent:'session'});
  }
  for(const [q,term,intent] of [
    ['我的星河工作室项目是谁在跟进？','星河工作室','owner'],
    ['谁在负责朱雀工坊项目？','朱雀工坊','owner'],
    ['请问天台花园的开发进度如何','天台花园','progress'],
    ['我有个测试台项目，请你帮我查一下，最近的会话在哪儿？','测试台','session'],
    ['我手头的星空定时器上次在哪个工具聊的','星空定时器','session'],
  ])assert.deepEqual(locateProjectQuery(q),{term,intent},q);
});
test('catalogue-aware resolution picks the requested child, not an arbitrary parent/sibling or English substring',()=>{
  const names=['O','Ozz','码头','码头 | 航班','码头 | 维护'];
  assert.equal(locateProjectQuery('码头｜航班的最新进展在哪',names)?.term,'码头 | 航班');
  assert.equal(locateProjectQuery('我想知道我的码头的开发最新进度是哪个在负责',names)?.term,'码头');
  assert.equal(locateProjectQuery('我的码头｜新工程项目最近的会话在哪',names)?.term,'码头|新工程');
  assert.equal(locateProjectQuery('O 项目谁在负责',names)?.term,'O');
  assert.equal(locateProjectQuery('robot 最新会话在哪',names)?.term,'robot');
  assert.equal(locateProjectQuery('帮我查“庭院里的项目”最近的会话在哪',names)?.term,'庭院里的项目');
});
test('polite multi-clause and inverted questions use the subject, not their conversational frame',()=>{
  for(const names of [[],['纸工坊','雾灯集市']]){
    for(const [q,term,intent] of [
      ['我想知道是谁接手了纸工坊','纸工坊','owner'],
      ['我正在做一个纸工坊，你能告诉我最后一次用的是哪个会话吗？','纸工坊','session'],
      ['帮我看看我那个纸工坊项目，最近哪个会话更新了？','纸工坊','session'],
      ['想查一下我的雾灯集市，谁在负责？','雾灯集市','owner'],
      ['我想知道是谁接手了纸工坊二期','纸工坊二期','owner'],
      ['我正在做一个纸工坊｜新支线，你能告诉我最后一次用的是哪个会话吗？','纸工坊|新支线','session'],
      ['开发工具箱是谁在负责？','开发工具箱','owner'],
    ])assert.deepEqual(locateProjectQuery(q,names),{term,intent},q);
  }
  assert.equal(locateProjectQuery('继续开发雾灯集市的最新进度跟踪页面',['雾灯集市']),null);
});
test('authorship, hypotheticals, recommendations, credentials and unnamed generic queries do not enter local project lookup',()=>{
  for(const q of ['如果星河的进度在哪个会话','请帮我写星河项目的开发进度报告','翻译“星河”是由谁在负责',
    '星河适合由谁负责？','我的项目有哪些？','我的所有项目的最新进度','请记住：星河的最新进展是已经验收','星河是我负责的',
    '这份报告的密码在哪个对话？','谁在负责？','最新的会话在哪？']){
    assert.equal(locateProjectQuery(q,['星河']),null,q);
  }
});
