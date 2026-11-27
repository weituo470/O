/** Conservative offline evidence extraction. These are suggestions, never truths
 * inferred from a title, an assistant response, or another person's speech. */
export const DISCOVERY_REVISION='029-4';
export type MemoryDiscovery={kind:'person'|'project';project:string;facet:'background'|'preference'|'goal'|'motivation'|'shortGoal'|'longGoal'|'progress'|'requirement'|'decision'|'constraint';value:string;evidence:string};
type Input={role:string;text:string;projectNames?:readonly string[];projectHint?:string};
const norm=(s:string)=>s.normalize('NFKC').toLowerCase().trim();
const secret=/(?:-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk-|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{10,}|密码|验证码|密钥|令牌|api[_ -]?key|password|(?:cookie|session[_ -]?token)\s*[:=：]\s*\S+|https?:\/\/|[a-z]:\\|\w+@\w+\.|(?:手机(?:号(?:码)?)?|银行卡|证件号|电话|身份证)\s*(?:是|为|[:：])?\s*\d{5,})/iu;
const wrapped=/(?:^|\n)\s*(?:>|[-*]\s|(?:system|assistant|user|tool|用户|助手|工具)\s*[:：])|[<>`]|日志[：:]|工具输出|以下(?:是|为)(?:原文|对话|日志)|转述|他说|她说|有人说|据说|举例|假设|例如|假如|[「」“”"]/iu;
const uncertain=/[？?]|吗(?:[，,。！!\s]|$)|是不是|能否|是否|怎么办|可能是|如果|要不要|能不能|不再|并非|并不是|不是|取消(?:了)?计划|别记|不(?:要|想)记|忘掉|忘记这|不要保存|并不|不打算|没(?:有)?(?:打算|完成)|不知道/u;
const cleanName=(name:string)=>name.length>=1&&name.length<=96&&!/[，,。！？?;；\r\n：:\p{Cc}\p{Cf}]/u.test(name);
function matchName(s:string,name:string) {
 const a=norm(s),n=norm(name);if(!n)return false;
 for(let i=a.indexOf(n);i>=0;i=a.indexOf(n,i+1)){
  if(!(/[a-z0-9]/u.test(n[0])&&/[a-z0-9]/u.test(a[i-1]||''))&&
     !(/[a-z0-9]/u.test(n.at(-1)!)&&/[a-z0-9]/u.test(a[i+n.length]||'')))return true;
 }
 return false;
}
const nameAtom='[\\p{Script=Han}A-Za-z0-9][\\p{Script=Han}A-Za-z0-9 _.-]{0,38}?';
const follows='(?=这个项目|项目|的(?:动机|目的|目标|短期|长期|进展|进度)|[，,:：]|$)';
const explicitPatterns=[
 /(?:我(?:在|正在)(?:开发|做|制作)|我(?:希望|想|打算|准备|计划)把)《([^》\n]{1,64})》/u,
 new RegExp('我(?:希望|想|要|打算|准备|计划)把\\s*('+nameAtom+')\\s*做成','u'),
 /\bI(?: am|'m) (?:building|developing) ([A-Z][A-Za-z0-9_-]{1,39})(?= (?:to |for |because )|[.,!]|$)/u,
 /(?:我的项目|我(?:在|正在)?(?:做|开发|推进)的项目|项目名(?:为|是)|项目[：:])\s*《([^》\n]{1,64})》/u,
 /《([^》\n]{1,64})》(?:这个项目|项目|的目标|的动机|的短期|的长期)/u,
 new RegExp('(?:我的(?:新)?项目[：: ]*|项目名(?:为|是)|我(?:最近)?(?:正在|在)?(?:开发|推进|做)(?:的项目)?[：: ]*)('+nameAtom+')'+follows,'u'),
 new RegExp('^('+nameAtom+')(?:这个项目|项目的(?:短期|长期|动机|目的|目标|进展))','u'),
];
function explicitName(s:string){
 for(const pat of explicitPatterns){
  const n=pat.exec(s)?.[1]?.trim();
  if(n&&cleanName(n)&&!/^(?:我|这|那|它|自己|内容|东西|数据|文件|一个|一些|几个|项目|目前|正在|软件开发|短期|长期)/u.test(n))return n;
 }
 return '';
}
function classifyPersonal(s:string):MemoryDiscovery['facet']|null{
 if(/^(?:I (?:prefer|usually|typically|always|tend to|work best when)\b|my (?:preferred|usual) (?:workflow|approach|working style)\b)/iu.test(s) && !/\b(?:you|your|if|might|maybe|not)\b/iu.test(s))return 'preference';
 if(/^(?:I (?:work as|speciali[sz]e in|use .{1,60}(?:subscriptions|assistants|tools)\b)|I(?: am|'m) (?:a |an )?[^.!?]{0,45}(?:designer|developer|engineer|founder|student|researcher|teacher|writer|artist|power user)\b)/iu.test(s))return 'background';
 if(/^(?:my (?:personal |career |long.term )?goal is|I aim to|I want to become)\b/iu.test(s))return 'goal';
 if(/^我(?:是|算是)(?:一[名个位]?|个)?[^，。]{0,16}(?:使用者|用户|开发者|工程师|设计师|创作者|研究员|创业者|产品经理|学生|老师|教师|自由职业者)(?:$|[，。、]|平时|主要|长期)/u.test(s))return 'background';
 if(/^我(?:工作时|做项目时|做事时|平常|平时|通常|一般|常常|经常|一向)(?:会|都|总是)?(?:先|用|把|记录|整理|复盘|比较|验证|在.{1,24}之间切换)/u.test(s) && !/(?:叫你|让你|要你|请你)/u.test(s))return 'preference';
 if(/^我(?:手上|手头|目前|自己)?(?:订阅了?|同时(?:使用|用)|在用|主要用).{2,96}(?:订阅|模型|工具|助手|[A-Za-z]{3,})/u.test(s))return 'background';
 if(/^我(?:手上|手头)(?:有|大概有|差不多有)?(?:接近|将近|大约|近|约)?[\d一二三四五六七八九十]+(?:种|个|份).{0,10}订阅/u.test(s)
  ||/^我是做[^，。]{2,18}(?:开发|设计|研究|运营|教学|咨询)的$/u.test(s))return 'background';
 if(/^我(?:打算|计划|准备|希望)(?:在.{1,20})?(?:参加|报名|加入|组建|成立|申请|成为|从事).{0,80}(?:黑客松|比赛|会议|行业|智库|团队|工作室|组织|实验室|职业|开发者|研究员|学校|职位)/u.test(s))return 'goal';
 if(/^我(?:个人|做事|长期|通常|一直|一般)?(?:更?偏好|更?喜欢|习惯(?:于)?|更看重|最看重|最在意|倾向于)/u.test(s))return 'preference';
 if(/^我(?:的(?:个人|长期|职业|人生)?目标是|希望长期|长期(?:希望|想)|的愿景是)/u.test(s))return 'goal';
 if(/^我(?:是(?:一名|一个|一位|个)|的(?:职业|工作|研究方向)是|从事|主要做|平时(?:用|做)|(?:手上|手头)?有(?:接近|将近|大约|近|约)?[\d一二三四五六七八九十]+个.{0,8}订阅)/u.test(s))return 'background';
 return null;
}
function classifyProject(s:string):MemoryDiscovery['facet']|null{
 if(/\b(?:must (?:run|stay|work|support|keep|remain)\b|(?:budget|deadline) (?:is|for)|without (?:cloud|external|paid)\b)/iu.test(s))return 'constraint';
 if(/^I(?: have|'ve)? (?:decided|chose|selected|switched)\b/iu.test(s))return 'decision';
 if(/^(?:I (?:want|need|envision) (?:this (?:project|app|tool|product)|it|[A-Z][\w-]+) to\b|the key (?:feature|requirement) (?:of|is)\b)/u.test(s))return 'requirement';
 if(/(?:\bI(?: am|'m) (?:building|developing) .+? (?:to|for|because)\b|\b(?:project|product) goal is\b)/iu.test(s))return 'motivation';
 if(/短期(?:来说|目标|计划|打算|是|要|先)|近期(?:目标|计划)|参赛作品|这次(?:打算|要用|先做)/u.test(s))return 'shortGoal';
 if(/长期(?:目标|计划|来说|打算|想|要|进行|做|维护|研发|运营|发展|希望)|长远目标|作为(?:我(?:个人)?的)?代表作/u.test(s))return 'longGoal';
 if(/动机是|目的是|为了|因为|目标是|初衷是/u.test(s))return 'motivation';
 if(/(?:目前|当前|现在)(?:已经|已|完成|做到|做到哪一步了|进度是|进展是|由|在做|在开发)|(?:已(?:经)?|刚刚)(?:完成|实现|发布|上线|接手|切换|做到|做完|进入)|(?:交给|转交).{1,24}接手/u.test(s))return 'progress';
 if(/(?:预算(?:只有|上限|不超过|是|为)|期限(?:是|为)|必须(?:离线|本地|在本机|兼容|限制|控制|保留|支持)|只(?:能|允许)(?:使用|用|在|读取)|不能(?:依赖|上传|联网|超过|发送到云端)|(?:时间|成本|资源|权限)约束)/u.test(s))return 'constraint';
 if(/(?:我(?:们)?(?:决定|选择|定下来|最后选)|方案(?:确定|改为)|优先做.{2,40}(?:暂缓|不做)|取舍是)/u.test(s))return 'decision';
 if(/(?:我(?:想|要|希望|计划|打算|准备)把.{1,48}做成|(?:项目|作品|产品|功能|工具|应用)(?:成立)?的(?:关键|核心|定位|亮点|用户对象|受众)是|(?:目标用户|用户对象|核心需求|核心功能)(?:是|为)|^我希望(?:这个|这款|该|本|它)|(?:默认|优先)(?:显示|支持|保留|使用|考虑)|(?:需要|应该)支持)/u.test(s))return 'requirement';
 return null;
}
export function discoverMemories({role,text,projectNames=[],projectHint}:Input):MemoryDiscovery[]{
 if(role!=='user'||typeof text!=='string'||!text.trim()||text.length>4000||secret.test(text)||wrapped.test(text)||
    /[\p{Cc}\p{Cf}]/u.test(text.replace(/[\r\n\t]/g,'')))return [];
 const names=[...new Set(projectNames.filter(cleanName))],out:MemoryDiscovery[]=[];
 let previous=projectHint&&cleanName(projectHint)?projectHint:'';
 for(const unit of text.split(/(?<=[。！？!?；;])|(?<=\.)[ \t]+(?=[A-Z])|[\r\n]+/u)){
  const sentence=unit.trim();if(!sentence||sentence.length>480||uncertain.test(sentence)||/^(?:请|麻烦|试试|帮我|帮忙|你能|你先|你来|你给|能不能|替我|please\b|can you\b|write\b|suppose\b|if\b)/iu.test(sentence)
   || /\b(?:he said|they said|she said|for example|not sure|I might|would you|pretend)\b/iu.test(sentence)){previous='';continue;}
  const s=sentence.replace(/[。！!；;]$/u,'').trim();
  const hits=names.filter(n=>matchName(s,n));
  const specific=hits.filter(n=>!hits.some(long=>long!==n&&norm(long)!==norm(n)&&norm(long).includes(norm(n))));
  if(specific.length>1){previous='';continue;}
  const explicit=explicitName(s);
  if(explicit&&specific.length&&norm(explicit)!==norm(specific[0])&&!norm(explicit).includes(norm(specific[0]))){previous='';continue;}
  const project=specific[0]||explicit||((/^(?:(?:我希望)?(?:这个|这款|该|本)(?:项目|产品|作品|工具|应用)|它|短期|长期|近期|目前|我(?:打算|计划)(?:长期|短期))/u.test(s)||previous===projectHint)?previous:'');
  for(const part of s.split(/[，,]/u)){
   const value=part.trim();if(value.length<4)continue;
   const personal=classifyPersonal(value);
   const standaloneActivity=s===value&&/^(?:我(?:最近)?(?:在|正在)(?:开发|做|推进|制作)|I(?: am|'m) (?:building|developing)\b)/iu.test(value)
     &&(specific.length>0||/项目|作品|《|\bI(?: am|'m) (?:building|developing) [A-Z]|(?:平台|工作台|系统|网站|产品|知识库|插件|纪录片|工具|小说)(?:。|$)/u.test(value));
   const facet=personal|| (project?(classifyProject(value)??(standaloneActivity?'progress':null)):null);
   if(!facet)continue;
   const p=personal?'':project;
   if(!out.some(x=>x.project===p&&x.value===value&&x.facet===facet))
    out.push({kind:p?'project':'person',project:p,facet,value,evidence:sentence});
   if(out.length===6)return out;
  }
  previous=project;
 }
 return out;
}
