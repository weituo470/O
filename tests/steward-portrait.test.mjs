import test from 'node:test';
import assert from 'node:assert/strict';
import {exchangeExposesGap,portraitIntent,portraitReply} from '../dist/desktop/main/steward-portrait.mjs';

test('real phrasings use local portrait/priority but not creative prompts, quotations, or third parties',()=>{
 for(const q of ['描述一下我是谁','我是谁？','请介绍一下我自己','说说你眼中的我','你对我的了解太少','你了解我多少','你知道我是谁吗','What do you know about me?'])
  assert.equal(portraitIntent(q),'portrait',q);
 for(const q of ['我最近有哪些紧要的事情','我这周最该推进哪件事？'])assert.equal(portraitIntent(q),'priority',q);
 for(const q of ['写一个以“我是谁”为题的剧本','描述一下你是谁','我是谁的负责人？','帮我分析这个项目的优先级','请翻译 What do you know about me?','以后叫我海岸'])assert.equal(portraitIntent(q),null,q);
 assert.equal(exchangeExposesGap('帮我选择适合我的工作节奏','我不清楚你的工作偏好，还需要更多信息。'),true);
 assert.equal(exchangeExposesGap('总结这段故事','我不清楚你的工作偏好。开始建任务。'),false);
 assert.equal(exchangeExposesGap('适合我的工作节奏是什么','已有事实足够，建议上午工作。'),false);
});

test('portrait uses only human-confirmed local records and keeps project goals out of personal identity',()=>{
 const p={address:'海岸',about:'我做交互设计',share:false};
 const fact=(kind,facet,text,status='confirmed')=>({kind,facet,text,project:kind==='project'?'潮汐笔记':'',status});
 const f=[fact('person','preference','希望先看样品'),fact('project','shortGoal','为社区活动做演示'),fact('person','background','测试未确认数据','pending')];
 const msg=portraitReply('portrait',p,f,6);
 for(const text of ['海岸','我做交互设计','关于你，已确认','希望先看样品','项目方面','潮汐笔记','6 条待确认'])assert.ok(msg.includes(text));
 assert.ok(!msg.includes('测试未确认数据'));
 const priority=portraitReply('priority',p,f,6);
 assert.match(priority,/还不知道你当前最想优先推进什么/);assert.match(priority,/项目目标不等于/);
});
