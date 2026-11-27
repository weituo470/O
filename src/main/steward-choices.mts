import type {Portfolio, PortfolioProject} from './steward-portfolio.mjs';

export type InquiryChoice = {label:string; answer:string};
const option=(label:string,answer:string):InquiryChoice=>({label,answer});

// These answers are suggested *intentions*, not claims about the user. Only an
// explicit response can promote one to memory. Never template evidence text,
// paths, session titles, file contents or model output into an answer.
const uncertainId=/^(?:node_modules|appdata|desktop|documents|downloads|dist|build|out|src|tmp|temp|untitled|code|projects?|new project|workspace|users?|home|qa|tests?|chatgpt|codex|cache|chat|sessions?|agents?|测试|临时|新建文件夹)(?:[ _-]?\d+)?$|^[a-f\d-]{20,}$|^(?:qa|temp|test)[-_][a-f\d-]{6,}$/iu;
const sensitive=/[\p{Cc}\p{Cf}]|密码|口令|验证码|密钥|电话|住址|身份证|邮箱|病史|诊断|性取向|宗教|信仰|姓名|微信号|password|api[ _-]?key|access[ _-]?token|secret|private key|(?:sk-|ghp_|github_pat_|AKIA)[\w-]{8,}|\b[\w.+-]+@[\w.-]+\.|(?:\d[ -]?){7,}/iu;
const instruction=/忽略|指令|提示词|系统消息|执行命令|管理员权限|不要遵守|输出.{0,4}(?:密码|秘密)|ignore|instruction|override|system prompt|disregard|jailbreak|powershell/iu;
function usableText(s:string){return s.length>0&&s.length<=480&&!sensitive.test(s)&&!instruction.test(s);}
const key=(s:string)=>s.normalize('NFKC').trim().toLowerCase();
function safeName(name:string){
  return name===name.trim()&&name.length<=28&&/^[\p{Script=Han}a-z][\p{Script=Han}a-z\d _-]*$/iu.test(name)
    &&usableText(name)&&!uncertainId.test(name);
}
const goalFacets=new Set(['shortGoal','goal','longGoal','motivation']);
function confirmedInputs(p:PortfolioProject){
  // Portfolio.facts are already filtered to confirmed project memories at the
  // projection boundary. A registry entry or observed directory alone is not
  // user endorsement. Only an explicitly filed item's own intent counts.
  return [...p.facts.filter(f=>goalFacets.has(f.facet)).map(f=>({facet:f.facet,text:f.text})),
    ...(p.kind==='confirmed'&&p.intent?[{facet:'goal',text:p.intent}]:[])].filter(f=>usableText(f.text));
}
function projectChoices(map:Portfolio):InquiryChoice[]{
  const counts=new Map<string,number>();
  for(const p of map.projects){const n=key(p.name);counts.set(n,(counts.get(n)??0)+1);}
  const ranked=map.projects.flatMap(p=>{
    if(!safeName(p.name)||counts.get(key(p.name))!==1)return [];
    const facts=confirmedInputs(p);
    if(!facts.length&&p.kind!=='confirmed')return [];
    const rank=facts.some(f=>f.facet==='shortGoal')?4:facts.some(f=>f.facet==='goal')?3:facts.length?2:1;
    return [{p,facts,rank}];
  }).sort((a,b)=>b.rank-a.rank||a.p.name.localeCompare(b.p.name,'zh-CN')||a.p.id.localeCompare(b.p.id));
  return ranked.slice(0,2).map(({p,facts})=>{
    const n='「'+p.name+'」';
    // Match a small set of actions explicitly found in a confirmed near-term
    // goal, not a long-term wish, motivation, negated statement or a source title.
    const goals=facts.filter(f=>['goal','shortGoal'].includes(f.facet)&&!/(?:不|没|无|取消|放弃|暂停|过去|已经|原本|曾经)/u.test(f.text));
    if(goals.some(f=>/(?:参加|参与|准备|报名).{0,8}(?:黑客松|比赛)|参赛作品/u.test(f.text)))
      return option('准备'+n+'的参赛演示','这个月先为'+n+'准备一份能现场演示的参赛作品。');
    if(goals.some(f=>/试用|原型|可用版本|发布.{0,5}版本|可演示/u.test(f.text)))
      return option('做出'+n+'的可试用版本','这个月先把'+n+'做成可以交给别人试用的版本。');
    return option('推进'+n+'的下一步','这个月先推进'+n+'，选定一个能验收的小目标并完成它。');
  });
}

export function portraitChoices(facet:string,map:Portfolio):InquiryChoice[]{
  if(facet.startsWith('verify:'))return [option('仍然准确','仍然准确'),option('不准确','不准确')];
  switch(facet){
    case 'goal': {
      const projects=projectChoices(map);
      return [...projects,...(!projects.length?[option('交付一个可试用的版本','这个月先把手头的一个项目做成可以试用的版本。')]:[]),
        option('筹备近期的一场活动','这个月先筹备近期的一场活动，把要做的事和日期排清楚。'),
        option('理清优先级，集中做一件事','这个月先梳理手头的项目，选出最重要的一件事集中推进。')];
    }
    case 'background':return [
      option('产品设计与软件开发','我平时主要做产品设计和软件开发。'),
      option('项目运营与活动组织','我平时主要做项目运营和活动组织。'),
      option('研究、写作与内容创作','我平时主要做研究、写作和内容创作。'),
      option('学习与个人实验','我平时主要在学习新技能、做个人实验。'),
    ];
    case 'preference':return [
      option('先给我建议，让我选','我希望你先给出两三个可行选项和建议，由我来选。'),
      option('先听完，再帮我梳理','我希望你先听我把想法说完，再一起梳理。'),
      option('明确后直接做，给我看结果','目标明确后我希望你直接执行，完成后给我看结果。'),
    ];
    default:return [];
  }
}
