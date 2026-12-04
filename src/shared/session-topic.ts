import type {Provider} from './desktop.js';

export type SessionTopicQuery={provider:Provider;topic:string};
export type AnySessionTopicQuery={provider:Provider|'all';topic:string};

// A source is the scope of a query, never a guess about the subject of a
// conversation. In particular Claude Code is not the Claude Desktop index.
const sources:ReadonlyArray<[Provider,RegExp]>=[
  ['antigravity',/反重力|(?<![a-z\d])(?:google\s+)?anti[ -]?gravity(?![a-z\d])/giu],
  ['codex',/(?<![a-z\d])(?:openai\s+)?codex(?![a-z\d])/giu],
  ['grokbot',/(?<![a-z\d])g(?:ro|or)k(?:\s*bot)?(?![a-z\d])/giu],
  ['dsh',/(?<![a-z\d])(?:dsh|deepseek\s*harness)(?![a-z\d])/giu],
  ['claude',/(?<![a-z\d])claude(?![a-z\d]|\s*code)(?:\s*(?:desktop|桌面(?:版|端)?))?/giu],
];
const noun='(?:会话|对话|聊天(?:记录)?|讨论记录|交互记录|sessions?|chats?|conversations?|threads?)';
const search='(?:寻找|查找|查询|搜索|检索|搜(?:索)?(?:一)?(?:下|搜)?|找(?:到|找|一下|一找|出|下)?|查(?:查|一下|一查|下)?|定位|列出|看看|筛出|翻出|find|search(?: for)?|look up|show|list)';
const subject='(?:包含|包括|含有|含|涉及(?:到)?|提(?:及|到)(?:过)?|相关于|关于|围绕|聊过|聊到(?:过)?|讨论(?:过|了)?|有关|关键词(?:是|为|[:：])?|主题(?:是|为|[:：])?)';
const subjectEnd='(?:有关|相关(?:的)?|这(?:一)?(?:方面|件事|个主题))';
const quotes=/「([^」]*)」|“([^”]*)”|『([^』]*)』|"([^"]*)"|《([^》]*)》/gu;
const forbidden=/[\p{Cc}\p{Cf}\p{Co}]|https?:\/\/|^\s*(?:>|[`「“『"'‘《])|[`]/u;
const commandConflict=/(?:^(?:(?:请(?:你)?|帮我|替我|给我|麻烦(?:你)?|你)?\s*)*(?:广播|转告|告诉\s*(?:Codex|Claude|DSH|Grok)|通知|联络|联系|发给|派给|派单|全员|全体|问问|问下|让\s*(?:Codex|Claude|DSH|Grok)|打开|跳转|切换|继续(?:这|原|上次)|删除|写入|新建|创建|点进)|(?:然后|顺便|并且|再帮我|并|and\s+)\s*(?:打开|跳转|转发|发送|删除|广播|发布|创建|open|send|delete)|(?:如果|假如|要是我说|假设|举例|比如我说|解释一下|是什么意思|如何|怎么(?:查|找|搜|实现))|(?:不要|先别|别(?:替我|帮我)?|不用|不必|不要你|并非要)(?:再|实际|真的)?(?:查|找|搜|定位|列|读取)|^(?:(?:please|can you|could you)\s+)?(?:ask|tell|send|open|delete|broadcast|if|how (?:to|do))\b)/iu;
const aboutProject=/(?:开发|项目)?(?:进展|进度)(?:如何|怎么样|到哪|是什么|在哪|[？?]|$)|谁.{0,6}(?:负责|接手|推进)|谁是.{0,5}负责人|(?:前任|现任|负责人)(?:是|为)?谁|开发到哪/u;

/** Deterministic metadata lookup. No model call, no app control. A plain chat
 * about agents, a quoted instruction, a handoff or a file search is not one. */
export function parseSessionTopicQuery(input:string):SessionTopicQuery|null {
  if(typeof input!=='string'||input.length>500||forbidden.test(input))return null;
  const original=input.trim().replace(/[。！？?!]+$/u,'').trim();
  const spans:string[]=[];
  const scope=original.replace(quotes,(_m,...parts:string[])=>{
    const content=parts.slice(0,5).find(v=>typeof v==='string')??'';
    return '\uE010'+(spans.push(content)-1)+'\uE011';
  });
  const address=scope.split(/[:：，,]/u,1)[0];
  if(commandConflict.test(scope)||aboutProject.test(scope)||
    /^(?:(?:我|我们)(?:刚才?|已经|先前|当时)(?:已经)?(?:搜到了?|找到了?|查到了?)|(?:我)?(?:不(?:想|希望)|不是(?:想|要|让你)|没让你).{0,5}(?:搜|找|查)|(?:别人|有人)(?:说|让我))/u.test(scope)||
    /(?:向|跟|给|让|叫|请|问)\s*(?:所有|全体|全部)?\s*(?:agents?|助手|工具|Codex|DSH|反重力|Antigravity|Claude|Grok(?:\s*Bot)?)(?:\s*(?:发|说|转|问|帮我|找|查|搜)|\s*$)|(?:群发|转达|发(?:一条)?消息|转发给|投递给|广播给)/iu.test(address)||
    !new RegExp(noun,'iu').test(scope))return null;
  if(!new RegExp(search+'|哪(?:些|个|条|段|次|一)|在哪里|在哪|有没有|what|which|where','iu').test(scope))return null;
  let sentence=scope;const hit=new Set<Provider>();
  for(const [provider,pat] of sources){
    sentence=sentence.replace(pat,()=>{hit.add(provider);return '\uE000';});
  }
  if(hit.size!==1)return null;
  const provider=[...hit][0];
  // Position evidence: not "find my conversation about a gravity simulator".
  if(!new RegExp('(?:在|从|里用|用|in |on |from )\\s*\uE000(?![\\p{Script=Han}a-z\\d])|\uE000\\s*(?:[上里内中]|的|有哪些|哪(?:个|段|些)|有没有|(?:历史|最近|以前|之前)?(?:会话|对话|聊天)|'+noun+'\\b)|(?:在|用|从)\\s*\uE000\\s*(?:帮我)?(?:找|搜|查|做过|开发过|讨论过|设计过)','iu').test(sentence))return null;
  const patterns=[
    // "在反重力上开发的包含名片设计的会话" / "反重力有哪些会话聊过名片设计".
    subject+'\\s*[:：]?\\s*(.+?)\\s*(?:'+subjectEnd+')?\\s*(?:的|那(?:一)?(?:次|段|个))?\\s*'+noun+'(?:\\s*(?:有哪(?:些|个)|在哪(?:里)?|是哪(?:个|些|次|段)|有哪些))?$',
    noun+'.{0,14}?'+subject+'\\s*[:：]?\\s*(.+?)$',
    noun+'\\s*(?:和|跟|与)\\s*(.+?)\\s*(?:有关|相关)$',
    // "在 DSH 会话里找一下海报设计" / "搜一下名片设计，在 Codex 的对话里".
    noun+'\\s*(?:[里内中]|里面)?\\s*(?:帮我|替我)?\\s*'+search+'\\s*(?:一下|一下子|有关|关于)?\\s*(.+?)$',
    search+'\\s*(?:一下|有关|关于)?\\s*([^，,；;]+?)\\s*[,，]?\\s*(?:在|从)\\s*\uE000\\s*(?:里|上|中|的|以前的|历史的|原来的|\\s)*'+noun+'(?:里|中|内)?$',
    // "我之前在反重力里做过名片设计，那段会话在哪" / "找名片设计的反重力会话".
    '\uE000(?:里|上|中|内|里边|里面)?(?:曾经|之前|我|我们)?(?:做过|聊过|开发过|讨论过)\\s*([^，,]+?)[，,]\\s*(?:那|这)(?:一)?(?:段|个|次|条)?'+noun+'(?:在哪(?:里)?|是哪(?:个|段|次)|还在吗)$',
    search+'\\s*(?:一下)?([^，,；;\uE000]+?)的\\s*\uE000\\s*(?:原|历史)?'+noun+'$',
    // "帮我找反重力里的名片设计会话". Strip filler linearly after extraction.
    '\uE000\\s*(.+?)\\s*(?:'+subjectEnd+')?的?\\s*(?:那(?:一)?(?:段|次|个|条))?'+noun+'(?:在哪(?:里)?|是哪(?:个|些|次|段))?$',
    noun+'\\s+(?:about|mentioning|containing|related to|on)\\s+(.+?)(?:\\s+(?:on|in|from)\\s+\uE000)?$',
    '(?:find|search for|list|show)\\s+(?:my |the )?(.+?)\\s+'+noun+'\\s+(?:on|in|from)\\s+\uE000$',
  ];
  for(const p of patterns){
    const m=new RegExp(p,'iu').exec(sentence);if(!m)continue;
    let topic=m[1].trim().replace(/(?:的?相关|的?有关|有关的|相关的|这个主题|这个话题|方面的?|相关内容|的|呢)[，,。；;：:、\s]*$/u,'').trim();
    if(p.startsWith('\uE000\\s*(.+?)')) {
      const filler=/^(?:里面的?|里的?|上面的?|上的?|中的?|内的?|之前|以前|曾经|我的|我们|我|讨论过|做过|做|开发过|开发的|开发|的|帮我|替我|请你|查一下|找一下|搜一下|搜索|查找|搜|找|查|关于|有关)\s*/u;
      while(filler.test(topic))topic=topic.replace(filler,'');
    }
    // A whole quoted subject is allowed, never extra instructions or providers
    // outside the grammatical expression. Do not turn an empty time-only query
    // into an unscoped browse/search.
    topic=topic.replace(/\uE010(\d+)\uE011/gu,(_all,n:string)=>spans[Number(n)]??'').trim();
    if(!topic||topic.length>100||/[\p{Co}\r\n，,。；;！？?!]/u.test(topic)||
      /^(?:最近|最新|历史|之前|今天|昨天|全部|所有|以前|过去|我的|我|哪些|有|一|个|那段|里的|那些|一下|最早)(?:的)?$/u.test(topic)||
      new RegExp('^(?:原|历史)?'+noun+'$','iu').test(topic)||!/[\p{L}\p{N}]/u.test(topic))continue;
    return {provider,topic};
  }
  return null;
}

// Global is an intentional scope, not the fallback for any failed scoped parse.
// Match the entire request, with a single literal topic slot. This keeps “in
// Slack”, quoted commands, and multi-step actions out of an all-source scan.
const lead='(?:(?:请问|请你?|麻烦你?|可以|能不能|能否|帮我|帮忙|替我|给我|我想要?|我需要|我要|找出)\\s*)*';
const across='(?:(?:在|从|跨)?\\s*(?:(?:所有|全部|全体|各个|各|全|已接入的?|已授权的?)\\s*(?:已接入的?|已授权的?)?\\s*(?:AI\\s*)?(?:工具|来源|平台|应用|客户端|[Aa]gents?)|本机|全局)(?:里(?:面)?|中|内|上)?\\s*)';
const zhVerb='(?:搜索|检索|搜搜|搜(?:索)?|寻找|查看|查找|查询|找(?:到|回|出|找|一找)?|查(?:查|一查)?|列出|翻出|筛出|定位|看看)(?:\\s*(?:一下|下))?\\s*';
const qualifier='(?:(?:我|我们)(?:的)?|最近|以前|之前|当时|上次|以前的|之前的|历史的|历史|那(?:一)?(?:段|次|条|个)|这(?:一)?(?:段|次|条|个))*';
const about='(?:关于|有关|围绕|涉及(?:到)?|包含|包括|有关联的|提(?:及|到)(?:过)?|聊过|讨论过|谈(?:到|论)(?:过)?|说(?:到|过))';
const topicSuffix='\\s*(?:(?:相关|有关)(?:的)?|的)?\\s*(?:(?:那|这)(?:一)?(?:条|段|次|个|些))?\\s*';
const qEnd='(?:在哪(?:里|儿)?|在哪里|是哪(?:一)?(?:条|段|次|个)|有哪些|还有吗|还在吗)';
const enAcross='(?:across|in|from|on)\\s+all\\s+(?:(?:my|connected|enabled|authorized)\\s+)*(?:tools|sources|apps|agents)';
const enLead='(?:(?:please|could you|can you|would you|help me)\\s+)*';
const enVerb='(?:search(?:\\s+for)?|find|show(?:\\s+me)?|list|locate|look\\s+up)';
const globalPatterns=[
  lead+'(?:'+across+'(?:帮我|替我)?\\s*)?'+zhVerb+across+'?'+qualifier+'\\s*(?:跟|和|与|'+about+')?\\s*(.+?)'+topicSuffix+noun+'(?:\\s*'+qEnd+')?',
  lead+across+'?(?:在|从)?\\s*(?:(?:我(?:的)?|全部|所有|之前的?|以前的?|最近的?|历史的?)\\s*)*'+noun+'\\s*(?:里(?:面)?|中|内)\\s*'+zhVerb+'(?:'+about+')?\\s*(.+?)(?:\\s*(?:的内容|的记录))?',
  lead+across+'?'+zhVerb+'(?:有哪(?:些|个)|哪(?:些|个|段))?'+qualifier+noun+'\\s*(?:里|中|内)?\\s*(?:'+about+')\\s*(.+)',
  lead+across+'?(?:(?:我|我们)?(?:以前|之前|上次|当时)?(?:在|有)?\\s*)(?:哪(?:一)?(?:个|段|条|次|些)|有没有)\\s*'+noun+'\\s*(?:里|中|内)?\\s*'+about+'\\s*(.+)',
  lead+across+'?(?:有没有|有哪些)\\s*'+qualifier+'\\s*(?:跟|和|与|'+about+')?\\s*(.+?)'+topicSuffix+noun,
  lead+qualifier+'\\s*(?:跟|和|与|'+about+')?\\s*(.+?)'+topicSuffix+noun+'\\s*'+qEnd,
  lead+qualifier+'(?:在)?(?:聊过|讨论过|谈过|做过)\\s*(.+?)[，,]\\s*(?:是|在)?(?:哪(?:一)?(?:个|段|次|条)|那(?:个|段|次|条))'+noun+'(?:里|中|内|在哪(?:里)?)?',
  enLead+'(?:'+enVerb+'\\s+(?:'+enAcross+'\\s+(?:for\\s+)?)?(?:(?:my|all|previous|the|any|existing|our)\\s+)*|(?:which|what)\\s+(?:of\\s+my\\s+)?)'+noun+'\\s+(?:'+enAcross+'\\s+)?(?:about|on|mention(?:ed|ing)?|contain(?:ing)?|related\\s+to|discuss(?:ed|ing)?|where\\s+we\\s+discussed)\\s+(.+?)(?:\\s+'+enAcross+')?',
  enLead+enVerb+'\\s+(?:(?:my|all|previous|the|our)\\s+)*(.+?)\\s+'+noun+'(?:\\s+'+enAcross+')?',
].map(pattern=>new RegExp('^'+pattern+'$','iu'));
const noSubject=/^(?:(?:我|我们|所有|全部|以前|之前|昨天|今天|现在|最近|最新|近期|之前|历史|刚才|未命名|那个|那条|哪些|有|个|一下|相关|有关|关于|包含|提到|聊过|我的|的|里|中|一个|全部工具|来源|所有来源|全局|本机)|(?:my|any|previous|recent|new|latest|all|the|chats?|about|sessions?|history)\b|\s)+$/iu;

/** Route a direct "find chats about X" to the currently authorized sources.
 * The scoped parser remains the API for callers requiring an explicit source. */
export function parseAnySessionTopicQuery(input:string):AnySessionTopicQuery|null {
  if(typeof input!=='string'||input.length>500||forbidden.test(input))return null;
  const exact=parseSessionTopicQuery(input);if(exact)return exact;
  const literal:string[]=[];
  const sentence=input.trim().replace(/[。！？?!.]+$/u,'').trim().replace(quotes,(_m,...parts:string[])=>{
    const text=parts.slice(0,5).find(s=>typeof s==='string')??'';
    return '\uE010'+(literal.push(text)-1)+'\uE011';
  });
  if(commandConflict.test(sentence)||aboutProject.test(sentence)||/[「」『』“”《》"；;]/u.test(sentence))return null;
  for(const re of globalPatterns){
    const result=re.exec(sentence);if(!result)continue;
    let topic=result[1].trim().replace(/^的那(?:一)?(?:条|段|次|个)\s*/u,'');
    // Full-string patterns deliberately don't discard arbitrary source-like
    // qualifiers. If any slipped into the topic slot, refuse to broaden scope.
    const quoted=/^\uE010\d+\uE011$/u.test(topic);
    if(!quoted&&(new RegExp(noun,'iu').test(topic)||/[，,。！？?!：:]/u.test(topic)||
      /^(?:在|从|向|到|通过|用|发给|让|打开|把|删除|新建|创建|转告|不是|不要|解释|没有|还没|刚刚|则|若|如果|怎么|如何|你说|你让我|我(?:刚|忘|想|找|之前|以前)|帮我|查找|搜索|找(?:出|到|一下)|(?:in|on|from|about)\s)/iu.test(topic)||
      /(?:里|里面|中|平台|工具|应用|上)(?:的|关于|有关|含有|包含|搜索|找)|\s(?:in|from|on|using|within|via)\s|\s(?:and|then)\s+(?:open|delete|send)|(?:然后|顺便|并且|并发|再发|转发|转告)/iu.test(topic)||
      /^(?:Slack|Discord|Cursor|ChatGPT|WeChat|Gemini|Claude\s*Code|微信|飞书|钉钉|QQ)(?:\s+|的|上|里|中)/iu.test(topic)))continue;
    if(!quoted&&sources.some(([,p])=>{p.lastIndex=0;return p.test(topic);}))continue;
    if(quoted){const index=Number(topic.slice(1,-1));topic=literal[index]?.trim()??'';}
    if(!topic||topic.length>100||/[\p{C}]/u.test(topic)||noSubject.test(topic)||!/[\p{L}\p{N}]/u.test(topic))continue;
    return {provider:'all',topic};
  }
  return null;
}
