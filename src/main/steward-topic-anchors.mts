// Only whole words from the user's query. No hand-written project aliases or
// speculative transliteration, and a fragment must never prove the full name.
const words=new Intl.Segmenter('zh',{granularity:'word'});
const stop=new Set('关于 相关 之前 那个 这个 最新 最近 功能 工具 项目 会话 讨论 设计 开发 制作 工作 代码 测试 方案 问题 事情 资料 文件 文档 版本 修改 页面 系统 数据 产品 最新版 聊天 实现 查找 帮我 the this that about with project session chat design tool version test work plan my of and'.split(' '));
export function topicAnchors(topic:string):string[]{
 const text=topic.normalize('NFKC').toLowerCase().trim();if(text.length<4||text.length>80)return [];
 return [...new Set(Array.from(words.segment(text),x=>x.isWordLike?x.segment:'').filter(s=>s&&s!==text&&
   !stop.has(s)&&!/^(.+)\1+$/u.test(s)&&(/^[\p{Script=Han}]{2,10}$/u.test(s)||/^[a-z]{4,24}$/u.test(s))
 ))].sort((a,b)=>b.length-a.length).slice(0,3);
}
