import {createHash} from 'node:crypto';
import {parseTaskSettlement, SETTLEMENT_MARKER} from './task-settlement.mjs';

export type LoopTurn={role:'user'|'assistant';text:string;id?:string;at?:string};
export type LoopFinding={id:string;kind:'verify'|'stalled';label:string;at:string|null};
type Topic={anchor:string;request:string;card:string|null;output:string|null;last:string|null;stamp:string|null};
const hash=(...v:string[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,24);
const stamp=(date:unknown)=>typeof date==='string'&&/^\d{4}-\d{2}-\d{2}T/u.test(date)&&Number.isFinite(Date.parse(date))?new Date(date).toISOString():null;
const ignoreContext=/<(?:environment_context|system-reminder|permissions instructions|turn_aborted|subagent_notification|user_instructions|developer_instructions)\b|^#\s*AGENTS\.md instructions\b|^\s*\{\s*"(?:event|type|tool_name|function_call)"\s*:/iu;
const meta=/(?:示例|样例|模板|举例|模拟|演示|假设|引用|转发|转述|复制|范例|怎么写|参考格式)[\s\S]{0,32}(?:结算卡|验收回复|验收结果|对话|回执)|(?:结算卡|回执|对话|回复)(?:的)?(?:示例|模板|样例|格式)|(?:example|sample|template|hypothetical) (?:settlement|receipt|conversation)|(?:写|生成|演示)(?:一张|一份|一个)?(?:任务)?结算卡|按以下格式/u;
function prose(raw:string){
  // Only count assertions outside code, quoted emails, pasted conversation logs, and metadata.
  let fence='';const keep:string[]=[];
  for(const line of raw.split(/\r?\n/u)){
    const s=line.trim(),f=/^(`{3,}|~{3,})/u.exec(s)?.[1];
    if(f){if(!fence)fence=f;else if(f[0]===fence[0]&&f.length>=fence.length)fence='';continue;}
    if(fence||/^(?:>|(?:用户|助手|系统|工具|assistant|system|tool|user)\s*[:：]|<[^>]+>)/iu.test(s))continue;
    keep.push(s.replace(/`[^`\n]+`/gu,' ').replace(/[“「"][^”」"\n]+[”」"]/gu,' '));
  }
  return keep.join('\n').replace(/\*{1,3}/gu,'').trim();
}
const action=/(?:开发|改造|修改|修复|修正|排查|调试|修好|实现|接入|部署|发布|安装|设计|制作|生成|搭建|构建|编写|更新|整理|导出|打包|测试|核验|配置|调查|研究|绘制|优化|做(?:个|一|一下|好|出)|写(?:篇|一|个|份|好|出)|加(?:个|一|上)|找出|检查|翻译|转换|移除|新增|补齐|统计|完成)/u;
const explicitRequest=/^(?:请(?:你)?|帮我|替我|我(?:希望|想要|需要|要)(?:你|你来)?|你(?:来|帮我|给我|需要|可以帮我)|给我|把|将|开始开发|动手|继续(?:开发|实现)|需要|麻烦|能(?:否|不能)(?:帮我|给我)|(?:please\s+)?(?:build|fix|implement|prepare|export|write|update|deploy|install|create|test|debug)\b)/iu;
const declarative=/(?:要能|需要支持|应该支持|改(?:为|成)|你(?:帮我|来)|你把|帮我|替我|我希望)/u;
const request=(s:string)=>!meta.test(s)&&!/(?:先不(?:做|实现|动手)|不要(?:开发|实现|动手)|先讨论|只是(?:举例|想聊|假设)|如果以后|为例|到底是什么意思)/u.test(s)&&
  ((action.test(s)&&(explicitRequest.test(s)||action.exec(s)!.index<3||declarative.test(s)))||
   /^(?:请|麻烦)?(?:给我|帮我|做|写)(?:一个|一份|一篇|张)/u.test(s)||
   /^(?:please\s+)?(?:build|fix|implement|prepare|export|write|update|deploy|install|create|test|debug)\b/iu.test(s));
const completed=/(?:已(?:经)?|刚(?:刚)?|成功|完成了|做好了|交付了)(?:完成|修复|修改|修正|处理|做完|生成|交付|导出|加入|加上|增加|新增|跑通|定位|排查|实现|保存|写入|编写|验证|打包|部署|安装|更新|创建|整理|构建|写好|做好|调整|上传|绘制|提交|发布|接入|搭建|出稿)|(?:修复|修改|导出|打包|部署|接入|更新|生成|处理|实现|提交|测试|排查|分析|补齐)(?:好了|成功|完成|通过|完了|了)|(?:下面|以下|这里)是(?:你(?:要|要求)的|完成的|生成的|修改后的|整理好的)(?:报告|文档|草稿|原型|代码|页面|表格|结果|译文)|\b(?:I(?:'ve| have)?\s+(?:built|fixed|created|exported|implemented|deployed|generated|updated|prepared|finished|completed)|(?:build|tests?|deployment) (?:passed|completed|succeeded))\b/iu;
const simpleDone=/(?:已(?:经)?完成|做好了|完成了|修好了|已修好|已交付|已做好|已做完|已写好|已经好了|已改好|已经改好|已实现|交付如下|搞定了|已打包|已提交)/u;
const artifact=/(?:文件|报告|功能|安装包|页面|表格|草稿|原型|按钮|项目|结果|链接|附件|脚本|代码|修复|构建|测试|截图|发布|部署|导出|接口|文档|图表|压缩包|\b(?:file|report|prototype|export|test|build|patch|artifact)\b|\.\w{2,5}\b)/iu;
const verifyRequest=/(?:请(?:你)?|等(?:待)?你|待(?:你)?|需要你|你可以|麻烦(?:你)?|请在|请到)(?:.{0,16}?)(?:验证|验收|实测|试用|确认(?:结果|效果|是否正常)|测试|体验|检查效果|核对|审阅|看(?:看)?效果)|(?:等待验收|待验收|请试试|请查收|please (?:verify|test|review|try|check)|ready for (?:your )?(?:review|testing))/iu;
const partial=/(?:卡在|卡住|受阻|阻塞|尚未(?:完成|实现|接入|跑通)|还(?:没(?:有)?|未)(?:做完|完成|实现|跑通)|(?:暂时|暂且|目前)(?:不能|无法|停在|暂停)|未能(?:完成|继续|跑通)|无法(?:继续|完成|验证)|等待(?:你|授权|权限|资料|凭证)|缺少(?:权限|素材|配置|依赖)|(?:仍|还有|剩下|剩余).{0,30}(?:待做|没做|未做|待完成|未完成|未实现)|(?:只完成|先完成|完成了第一步|完成第一步).{0,50}(?:第二步|后续|剩下)|\b(?:blocked|partially completed|could not finish|unable to continue|remaining work)\b)/iu;
const plan=/(?:计划(?:先|是)|下一步(?:打算|将)|(?:后续|将来|之后)(?:会|准备)|(?:接下来|我)(?:将(?:会)?|可以|打算|准备)|(?:如果|假如).{0,18}(?:就|可以)|等你确认后|确认后(?:再|我)|\b(?:I (?:can|will|could|would|plan to)|if you (?:want|confirm))\b)/iu;
const noWork=/(?:还没(?:有)?|尚未|没有|未(?:能|曾)?|并未|尚不能|无法|不能)(?:实际|真正|成功)?(?:修复|实现|生成|执行|开始|开发|部署|修改|做出|做|完成|交付|运行|测试|处理)/u;
function output(s:string){
  return s.split(/[。！？!?;；\n]/u).some(sentence=>{
    if(/^(?:(?:不过|但是|提醒|注意)[：:，, ]*)?(?:如果|若是|假设|假如|例如|示例|预期结果|suppose |if |for example)/iu.test(sentence.trim()))return false;
    return sentence.split(/[，,]/u).some(chunk=>{
    if(plan.test(chunk)||noWork.test(chunk)||/(?:预期(?:结果)?|期望(?:结果)?|例如|假设|模拟返回|expected outcome|example)\s*[:：]/iu.test(chunk))return false;
    return completed.test(chunk)||(simpleDone.test(chunk)&&(artifact.test(s)||verifyRequest.test(s)));
    });
  });
}
// Generic labels only: never put raw prompts, names, file names, model output or credentials into the external report.
const subjects:[RegExp,string][]=[[/(?:导出|export)/iu,'导出'],[/(?:部署|发布|上线|deploy)/iu,'发布'],[/(?:安装|打包|构建|build|install)/iu,'构建'],[/(?:文档|报告|译文|翻译|日记|介绍|文章|report|document)/iu,'文稿'],[/(?:数据|图表|统计|表格)/u,'数据'],[/(?:界面|按钮|页面|窗口|布局)/u,'界面'],[/(?:查询|搜索|检索)/u,'搜索'],[/(?:配置|接入|接口)/u,'接入配置'],[/(?:排查|故障|修复|修好|debug|fix)/iu,'修复']];
const category=(s:string)=>subjects.find(([rx])=>rx.test(s))?.[1]??'任务';
// Only these fixed vocabulary items can enter the label. Unknown products, paths, filenames,
// handles and arbitrary strings are intentionally not extracted even when they look like a title.
const objects:[RegExp,string][]=[
  [/\bpdf\b|PDF/iu,'PDF'],[/\bcsv\b|CSV/iu,'CSV'],[/Excel|xlsx/iu,'Excel'],[/JSON/iu,'JSON'],
  [/报表|report table/iu,'报表'],[/报告|\breport\b/iu,'报告'],[/输入框|composer/iu,'输入框'],[/截图|截屏|screenshot/iu,'截图'],
  [/附件|attachment/iu,'附件'],[/会话|对话|session|chat/iu,'会话'],[/收件箱|inbox/iu,'收件箱'],
  [/首页|主页|首页面|home page/iu,'首页'],[/通知|notification/iu,'通知'],[/按钮|button/iu,'按钮'],
  [/安装包|安装器|installer/iu,'安装包'],[/网页|页面|web ?page/iu,'页面'],[/数据(?:库|表)|database/iu,'数据表'],
  [/输入法|键盘|keyboard/iu,'键盘'],[/时间线|时间轴|timeline/iu,'时间线'],[/文件夹|目录|folder/iu,'目录'],
  [/图表|chart/iu,'图表'],[/清单|列表|list view/iu,'列表'],[/图片|image/iu,'图片'],
  [/音频|声音|audio/iu,'音频'],[/视频|video/iu,'视频'],[/文档|文章|document/iu,'文档'],
];
const verbs:[RegExp,string][]=[
  [/跳转|跳回|切回|deep.?link/iu,'跳转'],[/导出|export/iu,'导出'],[/导入|import/iu,'导入'],
  [/删除|移除|remove|delete/iu,'移除'],[/粘贴|paste/iu,'粘贴'],[/上传|upload/iu,'上传'],
  [/下载|download/iu,'下载'],[/定位|locate/iu,'定位'],[/搜(?:索|寻)|检索|search/iu,'搜索'],
  [/备份|backup/iu,'备份'],[/恢复|restore/iu,'恢复'],[/排序|sort/iu,'排序'],
  [/打包|package/iu,'打包'],[/同步|sync/iu,'同步'],[/排版|布局|layout/iu,'布局'],
];
function subject(request:string,observed=''){
  let nouns=objects.filter(([rx])=>rx.test(request)).map(([,tag])=>tag);
  if(!nouns.length)nouns=objects.filter(([rx])=>rx.test(observed)).map(([,tag])=>tag);
  const verb=verbs.find(([rx])=>rx.test(request))?.[1];
  return [...nouns.slice(0,2),...(verb?[verb]:[])].join(' · ')||category(request);
}
function label(req:string,observation:string,kind:'verify'|'stalled',rework=false){
  let detail=kind==='verify'?'已有交付，等你验证':'已有阶段产出，仍有步骤未完成';
  if(rework)detail='已反馈问题，待修正';
  else if(kind==='stalled'){
    if(/缺少(?:权限|授权)|等(?:待)?(?:你)?授权/u.test(observation))detail='已有产出，待授权';
    else if(/缺少(?:素材|资料)|等待(?:你提供)?(?:资料|素材)/u.test(observation))detail='已有产出，待补材料';
  }else if(verifyRequest.test(observation)){
    if(/(?:请|需要你|等待你|待你).{0,12}(?:到|在|用)?(?:桌面|真机|实机|本机).{0,10}(?:验证|测试|复测|试用)/u.test(observation))detail='待实机验证';
    else if(/(?:请|需要你|等你|待你).{0,8}(?:审阅|核对|查收)/u.test(observation))detail='待你核对交付';
  }
  return subject(req,observation)+'：'+detail;
}
// Only a human can accept/reject. A rating alone, a default self-score or a generic "收到" is not verification.
const closing=/(?:验收(?:已)?通过|验证(?:已)?通过|实测(?:没有问题|正常|通过|成功|可用|没问题)|我(?:已(?:经)?)?(?:试过|验证过|检查过|测试过|试了|测试了).{0,12}(?:没(?:有)?问题|正常|可用|通过|可以用|成功)|(?:测试|试用)(?:了|过)?[，,\s]*(?:没问题|通过|正常)|可以收口|确认(?:收口|结案|可用|已解决)|已(?:经)?(?:验收|解决了)|(?:不用(?:再)?(?:做|继续|跟进|修)|不(?:用|必)做(?:了)?|取消(?:此|这个|这项)?任务|到此为止|(?:这个|这项)取消)|\b(?:verified|tested (?:it )?(?:and (?:it )?)?(?:works|passed)|accepted|cancel (?:this|the task))\b)/iu;
const negative=/(?:还(?:是|不|没)|仍然|依然|未通过|没通过|不通过|不对|不好用|不正确|没(?:有)?(?:修好|成功|解决|反应|生效|实现)|不能用|有问题|失败|报错|不行|返工|重做|重试|没做到|需要重改|still (?:broken|fails)|doesn.t work)/iu;
const revisit=/(?:还(?:是|没)|仍然|依然|不对|不好用|不正确|没(?:有)?(?:修好|成功|解决|反应|生效|实现)|未通过|不通过|不能用|有问题|失败|报错|不行|返工|重做|没做到|still (?:broken|fails)|doesn.t work)/iu;
const question=/[?？]|(?:验收|验证|测试)(?:通过|成功|正常)?(?:了)?吗|(?:是否|是不是|能否|可不可以|假设|如果|比如)|(?:通过|正常)(?:后|之后|再)/u;
const continuation=/^(?:(?:好[的，,]?\s*)?(?:继续|接着做|继续做|按.+(?:执行|继续)|再试(?:试|一次)?|重试|开始吧|开始|要|做吧|同意|go ahead|continue)|收到(?:了)?|好(?:的)?|谢谢|我稍后(?:验证|测|看)(?:一下)?)[。.!！\s]*$/iu;
const ratingOnly=/^(?:我(?:给你|给|打)|人工评分[：:]?|评分[：:]?|给你)?\s*(?:\d{1,3}|[一二两三四五六七八九十百零]{1,5})\s*分(?:[。！!]|\s)*$/u;
const redoCurrent=/^(?:请(?:你)?|麻烦(?:你)?|帮我|你)?(?:把)?(?:这(?:个|次|一)?(?:版|个结果|结果|处|里))?(?:再(?:修|改)(?:改|修|一下|一次)|重新(?:修|改|做)|重做这(?:个|版))/u;
const stopWords='已经 帮我 请你 这个 那个 以下 一下 请看 确认 验收 通过 正常 取消 任务 修复 修改 验证 测试 开始 开发 生成 打包 这个 可以 目前 说明 结果 需要 问题 收口 实测 完成 项目 原来 后来 另外 我已 现在 继续'.split(' ');
const stop=new Set(stopWords);
function tokens(s:string){s=s.normalize('NFKC').toLowerCase();for(const w of stopWords)s=s.replaceAll(w,' ');
  const out=new Set<string>();for(const w of s.match(/[a-z0-9_][a-z0-9_-]{2,}|[\p{Script=Han}]+/gu)??[]){if(/[a-z0-9]/u.test(w))out.add(w);else for(let i=0;i<w.length-1;i++){const p=w.slice(i,i+2);if(!stop.has(p))out.add(p);}}return out;}
function resolve(s:string,signal:RegExp,active:Topic|null,topics:Topic[]):Topic|null{
  const internal=/(?:我(?:已(?:经)?)?(?:试过|验证过|检查过|测试过|试了|测试了))了?[，,：:\s]*(.{1,32}?)(?:没(?:有)?问题|正常|可用|通过|可以用|成功)/u.exec(s)?.[1]?.trim();
  const suffix=/(?:通过(?:了)?|正常|成功|可用)[，,\s]*(?:的(?:是|只是)|指的是|说的是|针对的是)\s*([^。；;\n]{1,60})/u.exec(s)?.[1]?.trim();
  const before=s.slice(0,s.search(signal)).replace(/^(?:好的|好|我这边|我这次|我|这次|这边|现在|已经|确认|这个|那项|这项|结果|关于|经过|实机|本机|刚刚|刚|测了|测试了|我看过了|试了|实测|用过了|检查了|还是|仍然|可以|了|[，,：:\s])+/u,'').trim();
  const key=tokens([before,internal,suffix].filter(Boolean).join(' ')),named=topics.filter(t=>t.card&&s.includes(t.card));
  if(named.length)return named.length===1?named[0]:null;
  if(key.size){
    const matches=topics.filter(t=>[...key].some(w=>tokens(t.request).has(w)));
    return matches.length===1?matches[0]:null;
  }
  return active;
}
/** Deterministic, local candidates from a single ordered, authorised source thread. Absence of a reply is never sufficient. */
export function detectOpenLoops(turns:readonly LoopTurn[]):LoopFinding[]{
  const topics:Topic[]=[],result=new Map<string,LoopFinding>(),seen=new Set<string>(),occurrences=new Map<string,number>();
  let active:Topic|null=null;
  for(const t of turns){
    if(typeof t?.text!=='string'||!['user','assistant'].includes(t.role))continue;
    let raw=t.text;const marker=t.role==='user'?raw.lastIndexOf('## My request:'):-1;
    if(marker>=0)raw=raw.slice(marker+14);
    if(!raw.trim()||ignoreContext.test(raw.slice(0,8000)))continue;
    const tail=raw.length<=24_000?raw:raw.slice(0,12_000)+'\n'+raw.slice(-12_000);
    if(meta.test(tail)){if(t.role==='user')active=null;continue;}
    const split=raw.lastIndexOf(SETTLEMENT_MARKER),body=split>=0?raw.slice(0,split):tail;
    const s=prose(body.slice(0,24_000));const card=t.role==='assistant'&&split>=0?parseTaskSettlement(raw):null;
    if(!s&&!card)continue;
    const when=stamp(t.at),fingerprint=hash(t.role,t.id||'',when??'',tail),ordinal=occurrences.get(fingerprint)??0;
    const uid=t.id||when?fingerprint:hash(fingerprint,String(ordinal));if(!t.id&&!when)occurrences.set(fingerprint,ordinal+1);
    if(t.id&&seen.has(uid))continue;if(t.id)seen.add(uid);
    if(t.role==='user'){
      if(closing.test(s)&&!question.test(s)&&!negative.test(s.replace(/没(?:有)?问题|没有报错/gu,''))){
        const target=resolve(s,closing,active,topics);
        if(target){if(target.last)result.delete(target.last);topics.splice(topics.indexOf(target),1);if(active===target)active=null;}
        // A second request after a verified deliverable starts a new round.
        const next=s.split(/[。；;\n]/u).slice(1).find(x=>request(x.trim()));
        if(next){active={request:next,anchor:uid,card:null,output:null,last:null,stamp:null};topics.push(active);}
        continue;
      }
      if(revisit.test(s)&&!question.test(s)&&(!request(s)||/^.{0,8}(?:还是|仍然|依然|未通过|返工|重做)/u.test(s))){
        const target=resolve(s,revisit,active,topics);
        if(target?.last&&result.has(target.last)){
          active=target;result.set(target.last,{id:target.last,kind:'stalled',label:label(target.request,'','stalled',true),at:when??target.stamp});
          continue;
        }
      }
      if(active&&redoCurrent.test(s)&&active.last&&result.has(active.last)){
        result.set(active.last,{id:active.last,kind:'stalled',label:label(active.request,'','stalled',true),at:when??active.stamp});
        continue;
      }
      if((continuation.test(s)||ratingOnly.test(s))&&active)continue;
      if(request(s)){
        active={request:s,anchor:uid,card:null,output:null,last:null,stamp:null};topics.push(active);
      }else{active=null;}
      continue;
    }
    const delivered=!!card&&card.agentStatus==='delivered',done=output(s)||(card?.agentStatus==='aborted'&&output(card.result));
    const stuck=s.split(/[。！？!?;；\n]/u).some(line=>!/(?:如果|若(?:是)?|假设|万一|if (?:you|it))[^。]{0,30}(?:无法|卡住|不能|受阻|blocked|unable)/iu.test(line)&&partial.test(line));
    if(!active)continue;
    if(!(done||delivered||((stuck||card?.agentStatus==='aborted')&&active.output)))continue;
    if(card){
      const prior=topics.filter(p=>p!==active&&p.card===card.taskKey);
      if(prior.length===1&&card.reworks>0){if(prior[0].last)result.delete(prior[0].last);topics.splice(topics.indexOf(prior[0]),1);}
      active.card=card.taskKey;
    }
    if(card?.agentStatus==='aborted'&&!done&&!active.output)continue;
    if(active.last)result.delete(active.last);
    if(done||delivered)active.output=uid;
    const id=hash('loop-v1',active.anchor,uid),kind=stuck||card?.agentStatus==='aborted'?'stalled':'verify';
    active.last=id;active.stamp=when;
    result.set(id,{id,kind,label:label(active.request,s||card?.result||'',kind),at:when});
  }
  return [...result.values()];
}
