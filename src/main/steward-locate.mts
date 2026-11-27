import { PROVIDER_NAMES,type FlowSnapshot,type FlowSession,type SessionRef } from '../shared/desktop.js';

const where=/(?:在|来自|出自|转到|回到|记在|放在|是)?哪(?:一)?(?:个|条|段|次|款)(?:原始)?(?:工具|应用|平台|会话|对话|聊天|记录|窗口)|(?:在哪(?:里|儿|边)?)(?=[？?。！!\s]*$|聊|接着|继续|更新)/u;
const last=/(?:(?:的|是)?(?:最新|最近|最后|上次|当前|目前)(?:的|一次|一条|一段|一个)?(?:的)?(?:进度|进展|更新|会话|对话|聊天|记录|讨论|在哪|到哪)|的(?:进度|进展))/u;
const recentSession=/(?:最新|最近|最后|上次|当前)(?:的)?(?:一(?:个|条|段|次))?(?:的)?(?:(?:进度|进展|更新)(?:的|相关))?(?:相关)?(?:会话|对话|聊天|讨论记录)/u;
const leading=/^(?:(?:请|能不能|可以)?\s*(?:帮我|替我|给我|让我)\s*)?(?:(?:找到了?|找一下|查一下|找找|搜一下|查查|找出|查找|定位到?|看看|告诉我|查看|搜|查|找)\s*)?/u;
const generic=/^(?:这(?:个|些)?项目|那(?:个|些)?项目|项目|当前项目|我当前的项目|工作|进度|进展|最近|最近的|最新|会话|对话|我|你|我们|刚才)$/u;
const unsafe=/\r|\n|[<>\p{Cc}\p{Cf}]|https?:\/\/|(?:密码|验证码|密钥|口令|api[ _-]?key|access[ _-]?token|password)\s*[:=：]/iu;
const norm=(s:string)=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
const key=(s:SessionRef)=>JSON.stringify([s.provider,s.profile,s.nativeId]);
const cutoff=(s:string,n:number)=>s.length>n?s.slice(0,n-1)+'…':s;
const dateTime=(s:string|null)=>{const n=s?Date.parse(s):NaN;return Number.isFinite(n)?n:0;};
const fmt=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function textMatch(value:string,needle:string){
  const s=norm(value);let at=-1;
  while((at=s.indexOf(needle,at+1))!==-1){
    if(!(/[a-z0-9]/u.test(needle[0])&&/[a-z0-9]/u.test(s[at-1]??''))&&
       !(/[a-z0-9]/u.test(needle.at(-1)??'')&&/[a-z0-9]/u.test(s[at+needle.length]??'')))return true;
  }
  return false;
}
export function locateProjectTerm(input:string):string|null{
  if(input.length>220||unsafe.test(input))return null;
  const q=input.normalize('NFKC').trim().replace(/[?？。!！]+$/u,'').trim();
  const marker=where.exec(q),recent=recentSession.exec(q);
  if(!marker&&!recent)return null;
  // Only consume clear requests to find a session, not hypothetical discussion of tools.
  if(/^(?:写|模拟|假设|举例|如果|翻译|分析这句|写一个|解释)/u.test(q))return null;
  if(/(?:推荐|应该|适合|选用|工具比较)/u.test(q)&&!/(?:最新|最近|上次|进度|进展|原会话|原对话)/u.test(q))return null;
  const quoted=/[「“《"']([^」”》"']{2,96})[」”》"']/u.exec(q)?.[1];
  let term=quoted??q.slice(0,marker?.index??recent!.index).replace(leading,'').trim();
  if(!quoted){
    const suffix=last.exec(term);
    if(suffix&&suffix.index>0)term=term.slice(0,suffix.index);
    term=term.replace(/^关于\s*/u,'').replace(/^(?:最新|最近)(?:的)?\s*/u,'')
      .replace(/(?:的)?(?:相关)?(?:会话|对话|聊天|讨论|记录)(?:是)?$/u,'')
      .replace(/(?:的)?(?:最新|最近|上次|最后)(?:一(?:[条段个次]))?$/u,'')
      .replace(/[\s，,、：:的]+$/u,'').trim();
  }
  return term.length>=2&&term.length<=100&&!generic.test(term)&&!unsafe.test(term)?term:null;
}
export type LocatedEvidence=SessionRef & {text:string};
export function locateProjectReply(term:string,snapshot:FlowSnapshot, evidence:readonly SessionRef[]=[],progress:readonly LocatedEvidence[]=[],
  optedSources:readonly SessionRef['provider'][]=[]){
  const needle=norm(term), seen=new Map<string,{s:FlowSession;titleMatch:boolean;groupMatch:boolean}>();
  for(const p of snapshot.lanes.flatMap(l=>l.projects)){
    const groupMatch=!p.id.startsWith('independent:')&&norm(p.name)===needle;
    for(const s of p.sessions){
      if(s.stale||s.archived)continue;
      const id=key(s),old=seen.get(id);const titleMatch=!!s.title&&textMatch(s.title,needle);
      seen.set(id,{s,titleMatch,groupMatch:groupMatch||!!old?.groupMatch});
    }
  }
  const exactEvidence=new Set(evidence.map(key));
  const byProgress=new Map<string,string>();
  for(const p of progress)if(!byProgress.has(key(p)))byProgress.set(key(p),p.text);
  const matches=[...seen.values()].filter(hit=>hit.titleMatch||hit.groupMatch||exactEvidence.has(key(hit.s))||byProgress.has(key(hit.s)))
    .sort((a,b)=>dateTime(b.s.updatedAt)-dateTime(a.s.updatedAt)
      ||Number(b.titleMatch)-Number(a.titleMatch)||key(a.s).localeCompare(key(b.s)));
  const name='「'+term+'」';
  if(!matches.length){
    const providers=[...new Set(optedSources)].map(p=>PROVIDER_NAMES[p]).join('、');
    return {reply:'在'+(providers?'已接入的 '+providers:'已接入来源')+'中，没找到能关联到'+name+'的当前会话。'
      +'\n可以换一个项目名或会话标题里的关键词；尚未接入、已停用或未索引的记录不在这次查询里。',links:[]};
  }
  const attested=matches.find(hit=>byProgress.has(key(hit.s)));
  const featured=attested??matches[0];
  const shown=[featured,...matches.filter(hit=>hit!==featured)].slice(0,3);
  const title=(s:FlowSession)=>s.title??'未命名 · '+s.nativeId.slice(-8);
  const lines=shown.map(({s,titleMatch,groupMatch},i)=>{
    const at=dateTime(s.updatedAt), tag=byProgress.has(key(s))?'有已确认进展':titleMatch?'标题匹配':groupMatch?'归属同一项目':'已索引的本人发言提到';
    return (i+1)+'. '+PROVIDER_NAMES[s.provider]+' · '+title(s)+(at?' · '+fmt.format(at):' · 时间未知')+'（'+tag+'）';
  });
  return {reply:[attested?'找到'+name+'有已确认进展的会话；另列最近相关记录。':'找到'+name+'最近的相关会话，按最后活动时间排列。没有找到已确认的进展出处，不能只凭时间判定哪条进度最新。',
    ...lines,attested?'已确认的进展：'+cutoff(byProgress.get(key(attested.s))!,210):''].filter(Boolean).join('\n'),
    links:shown.map(({s})=>({title:title(s),ref:{provider:s.provider,profile:s.profile,nativeId:s.nativeId}}))};
}
