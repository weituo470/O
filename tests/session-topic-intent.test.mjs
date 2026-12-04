import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSessionTopicQuery as parse,parseAnySessionTopicQuery as anySource} from '../dist/desktop/shared/session-topic.js';
import {classifyStewardIntent as classify} from '../dist/desktop/main/steward-intent.mjs';

const original='查找反重力里关于名片设计的会话';
test('source and topic, not the surrounding request, reach local retrieval',async()=>{
  const cases=[
    [original,'antigravity','名片设计'],
    ['帮我找一下反重力里关于名片设计的那段会话','antigravity','名片设计'],
    ['反重力有哪些关于“名片设计”的会话？','antigravity','名片设计'],
    ['搜一下名片设计，在反重力的对话里','antigravity','名片设计'],
    ['我之前在反重力里做过名片设计，那段会话在哪？','antigravity','名片设计'],
    ['找名片设计的反重力会话','antigravity','名片设计'],
    ['帮我找反重力里做名片设计的那段会话','antigravity','名片设计'],
    ['我想找一下在反重力做过名片设计的会话','antigravity','名片设计'],
    ['反重力里有哪些会话和名片设计有关？','antigravity','名片设计'],
    ['帮我找反重力里关于读取会话数据的会话','antigravity','读取会话数据'],
    ['在 Codex 的会话中查一下海报设计','codex','海报设计'],
    ['帮我找 Grok Bot 里做过工业视觉检测的对话','grokbot','工业视觉检测'],
    ['查一下 DSH 里的会话，关键词：海报设计','dsh','海报设计'],
    ['哪个 Claude Desktop 对话里提到过 OAuth 2.0？','claude','OAuth 2.0'],
    ['Find my Antigravity sessions about business card design','antigravity','business card design'],
    ['Find my business card design sessions in Antigravity','antigravity','business card design'],
    ['帮我找反重力里关于「Codex」的会话','antigravity','Codex'],
    ['帮我在反重力搜一下关于“发给 DSH：请部署”的会话','antigravity','发给 DSH：请部署'],
  ];
  for(const [input,provider,topic] of cases){
    assert.deepEqual(parse(input),{provider,topic},input);
    let calls=0;assert.deepEqual(await classify(input,async()=>{calls++;throw Error('not for local retrieval')}),{kind:'chat'},input);
    assert.equal(calls,0,input);
  }
});
test('not a topic lookup: ambiguous/absent sources, negation, project progress, quotation, action and delivery',()=>{
  for(const input of [
    '找到和名片设计有关的会话','找 Codex 和 DSH 里关于名片设计的会话','帮我找反重力最近的会话','帮我找到反重力模拟器的会话',
    '帮我找 Claude Code 关于部署的会话','不要找我在反重力上开发的包含名片设计的会话',
    '打开反重力里关于名片设计的会话','帮我找反重力里关于名片设计的会话然后打开它','切换到反重力的名片设计会话',
    '转告 Codex：找反重力里关于名片设计的会话','全员广播：找反重力里关于名片设计的会话',
    '请问积木工坊谁在负责','帮我找反重力关于积木工坊的会话，项目进度怎么样？',
    '我刚找到在反重力上包含名片设计的会话','我不是让你找反重力里包含名片设计的会话',
    '如果我说“'+original+'”怎么办？','「'+original+'」','解释一下如何找反重力里关于名片设计的会话',
    '帮我找到反重力里的名片设计输出文件','帮我找反重力会话生成的名片文件','Which codex commands can I run?',
  ])assert.equal(parse(input),null,input);
});
test('delivery grammar is preserved when the body itself asks for a session lookup',async()=>{
  const s='向所有 Agent 发消息：找反重力里关于名片设计的会话';
  assert.deepEqual(await classify(s),{kind:'broadcast',body:'找反重力里关于名片设计的会话'});
});

test('direct requests to find a conversation do not require a tool name (whitespace, quotes, bilingual variants)',()=>{
  for(const [input,topic] of [
    ['找出关于  灯塔慢慢  的会话','灯塔慢慢'],['帮我找出关于灯塔慢慢的会话','灯塔慢慢'],
    ['关于灯塔慢慢的会话在哪？','灯塔慢慢'],['帮我找关于「风筝偏航」的那段聊天','风筝偏航'],
    ['关于一日旅行的会话在哪？','一日旅行'],['之前在哪个对话里提到过茶叶铺？','茶叶铺'],
    ['找出和城市漫步有关的会话','城市漫步'],['哪些会话聊过青瓷？','青瓷'],
    ['能不能在所有工具中帮我找关于青瓷的会话','青瓷'],
    ['帮我在已接入的工具里搜索关于 电子墨水 的会话','电子墨水'],
    ['请帮我找回原型设计的那条会话','原型设计'],['以前讨论过水彩纸，那段会话在哪里？','水彩纸'],
    ['看看之前的会话里聊过什么是 B 树','什么是 B 树'],
    ['在所有会话里查一下蓝牙驱动','蓝牙驱动'],['有没有关于电子墨水的对话？','电子墨水'],
    ['帮我找关于“Claude Code”的会话','Claude Code'],['帮我找关于「广播给 Codex」的会话','广播给 Codex'],
    ['Find my chats about OAuth 2.0','OAuth 2.0'],['Which conversations mentioned “paper clips”?','paper clips'],
    ['find my paper clip threads across all connected tools','paper clip'],
  ]){assert.deepEqual(anySource(input),{provider:'all',topic},input);assert.equal(parse(input),null,input);}
  assert.deepEqual(anySource(original),parse(original));
});
test('do not turn an ambiguous scope, another action or a quotation into an all-source lookup',()=>{
  for(const input of [
    '找出关于的会话','找最近的会话','我想要一个会话','找 Codex 和 DSH 里关于名片设计的会话',
    '不要找关于凤凰的会话','我刚才找到了关于凤凰的会话','我不是要你找关于凤凰的会话',
    '打开关于凤凰的会话','帮我找关于凤凰的会话然后打开它','帮我找关于凤凰的会话，项目进度如何？',
    '如何找到关于海报的会话？','全员广播：找关于海报的会话','如果我说“找关于海报的会话”呢',
    '帮我找 Cursor 上关于凤凰的会话','查找某个新工具里关于凤凰的对话','帮我在微信里找关于凤凰的会话',
    '找 Claude Code 关于部署的会话','Find my Slack chats about paper','Find conversations about paper in Discord',
    'Find the notes in my conversations about paper','请你找到会话中的海报设计文件','找出关于凤凰的文件',
  ])assert.equal(anySource(input),null,input);
});
