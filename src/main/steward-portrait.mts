import type {MemoryFact,StewardProfile} from '../shared/desktop.js';

type Subject='portrait'|'priority';
const clean=(s:string)=>s.normalize('NFKC').trim().replace(/[呢吗呀吧嘛?？!！。\s]+$/u,'');
// Match requests about this user, never quotations, creative briefs, third parties,
// or a textual instruction found inside a project file/tool result.
export function portraitIntent(raw:string):Subject|null{
  if(raw.length>120)return null;
  const q=clean(raw).replace(/^(?:请问|请你|请|能不能|可以|帮我)[，,\s]*/u,'').replace(/^[，,\s]+/u,'');
  if(/^(?:(?:你能|你可以|你来|给我|帮我)?(?:描述|介绍|总结|分析|讲讲|说说|谈谈|梳理|概括|告诉我)(?:一下|一下子|下)?[，,\s]*)?(?:(?:你(?:知道|还记得|记得)|在你(?:看来|眼里|眼中)[，,]?)?我(?:到底)?是谁|我是(?:一个|个)?(?:什么|怎样|什么样|怎么样)的?人|你(?:眼里|心目中|眼中|印象中|了解)的我(?:是什么样的?|是怎样的?)?|(?:我(?:的|这个人)的?)?(?:个人|用户)?画像|我自己)$/u.test(q))return 'portrait';
  if(/^(?:请说说|说说|告诉我)?(?:你(?:现在|目前|到底)?(?:有多了解我|对我(?:有多少|有哪些|的)?了解|了解我(?:多少|什么|哪些方面)?|知道我的哪些事)|你(?:还)?记得我(?:的哪些事|什么)|你眼中的我(?:是什么样的?)?)$/u.test(q)
    ||/^(?:你)?(?:目前|现在)?(?:还)?(?:不太了解我|对我(?:这个人)?(?:的)?了解(?:还)?(?:太少|不够|不多))$/u.test(q)
    ||/^(?:开始|启动|继续)?(?:主动)?(?:补齐(?:我(?:的)?(?:个人)?画像|对我的了解)|抹平(?:我们之间的|你我之间的|信息差的)?信息差(?:任务)?)$/u.test(q)
    ||/^(?:who am i|(?:please )?describe me|what do you know about me)$/iu.test(q))return 'portrait';
  if(/^(?:我(?:最近|这周|今天|这几天|目前|现在|眼下)?(?:有(?:哪些|什么)|最该|最应该|该先|应该优先)|(?:最近|这周|今天|目前|现在|眼下)我(?:有(?:哪些|什么)|最该|该先|应该优先))(?:(?:最)?(?:紧要|紧急|要紧|优先|重要)(?:处理|办|做)?的?(?:事情|事|任务|待办)|(?:做|推进|处理)(?:哪(?:件|些)事(?:情)?|什么))$/u.test(q))return 'priority';
  return null;
}

// A model's text is not authority to create work, delegate, or modify facts. This
// signal can only invite one local interview, and only after a personal question.
export function exchangeExposesGap(question:string,answer:string){
  if(portraitIntent(question))return true;
  if(question.length>250||!/(?:我的(?:优先|情况|背景|偏好|重心|目标|工作方式)|适合我|关于我|对我的了解|我是什么样|我最(?:看重|擅长|在意))/u.test(question))return false;
  return /(?:对你(?:的)?(?:情况|背景|偏好|了解).{0,12}(?:少|不够|有限|不了解)|(?:不了解|不(?:太)?清楚|不知道|不掌握).{0,12}你(?:的|目前|最近)|缺少.{0,15}(?:你的|关于你).{0,8}(?:信息|背景|目标|偏好))/u.test(answer.slice(0,1000));
}

export function portraitReply(kind:Subject,p:StewardProfile,facts:readonly MemoryFact[],pending:number):string{
  const known=facts.filter(f=>f.status==='confirmed'&&f.kind==='person'&&!f.project.trim());
  const project=facts.filter(f=>f.status==='confirmed'&&f.kind==='project'&&f.project.trim());
  const priority=kind==='priority',pieces:string[]=[];
  if(!priority){
    if(p.address)pieces.push('你让我叫你'+p.address+'。');
    if(p.about)pieces.push('你在个人资料里写过：'+p.about);
    if(known.length){
      // Represent the person's different dimensions before spending all five
      // lines on (for example) five recent collaboration preferences.
      const seen=new Set<string>(),items=known.filter(f=>!seen.has(f.facet)&&!!seen.add(f.facet));
      const sample=[...items,...known.filter(f=>!items.includes(f))].slice(0,5);
      pieces.push('关于你，已确认：\n'+sample.map(f=>'· '+f.text).join('\n')+
        (known.length>sample.length?'\n更多已确认内容可在「我的人物卡」里查看。':''));
    }
    if(!p.about&&!known.length)pieces.push('我还没有足够的已确认资料来描述你本人。'+(!p.address?'我还不知道怎么称呼你，但不用告诉我真名。':''));
  }else{
    const goals=known.filter(f=>f.facet==='goal');
    pieces.push(goals.length?'你确认过的个人目标是：'+goals.slice(0,2).map(f=>f.text).join('；'):'我还不知道你当前最想优先推进什么。');
  }
  const priorities=project.filter(f=>['shortGoal','goal','progress','motivation','longGoal'].includes(f.facet));
  const selected=(priority?priorities:project).slice(0,2);
  if(selected.length)pieces.push('项目方面，你已确认：\n'+selected.map(f=>'· '+f.project+'：'+f.text).join('\n'));
  if(priority)pieces.push('项目目标不等于本周的截止事项；我不会单凭最近聊过什么就判断紧急程度。');
  if(pending>0)pieces.push('另有 '+pending+' 条待确认线索，还不能当作事实。');
  return pieces.join('\n\n');
}
