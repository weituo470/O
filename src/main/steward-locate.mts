import { PROVIDER_NAMES,type FlowSnapshot,type FlowSession,type SessionRef } from '../shared/desktop.js';
import {nearProjectSpelling} from './steward-locate-context.mjs';

const where=/(?:在|来自|出自|转到|回到|记在|放在|是)?哪(?:一)?(?:个|条|段|次|款)(?:原始)?(?:工具|应用|平台|会话|对话|聊天|记录|窗口)|(?:在哪(?:里|儿|边)?)(?=[？?。！!\s]*$|聊|接着|继续|更新)/u;
const recentSession=/(?:最新|最近|最后|上次|当前)(?:的)?(?:一(?:个|条|段|次))?(?:的)?(?:(?:进度|进展|更新)(?:的|相关))?(?:相关)?(?:会话|对话|聊天|讨论记录)/u;
const owner=/(?:谁|哪(?:一)?[个位条段])\s*(?:agent|ai|bot|助手|工具|平台|会话|对话|模型|人)?\s*(?:正在|在|来|接着)?(?:负责|接手|跟进|推进|维护|主导|牵头)|(?:负责人|接手方|上一任|前任|现任)(?:是|为|换成|换到|换为|变成)?(?:谁|哪|[?？呢]|$)|(?:交给|移交给|转给|交由|归)谁|(?:交接历史|交接记录|历任负责人)/iu;
const progress=/(?:(?:开发|研发|项目)?(?:最新|最近|目前|当前|上次|最后)(?:的)?(?:开发|研发|项目)?(?:进度|进展|更新)|(?:进度|进展)(?:如何|怎么样|怎样|到哪|是什么|呢|$)|(?:开发|推进|进展|做到|做|进行)(?:到哪(?:里|儿|一步|个阶段)?|到什么阶段)|(?:有(?:哪些|什么)|有无)(?:新)?进展)/u;
const generic=/^(?:(?:这|那)(?:个|些)?(?:项目)?|(?:我的|当前|这个|那个|一个)?项目|工作|进度|进展|最近的?|最新|会话|对话|我|你|我们|刚才|谁|了|的|它|这个事情|它的)$/u;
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
export type ProjectLookupIntent='progress'|'session'|'owner';
const normName=(s:string)=>norm(s).replace(/\s*\|\s*/gu,'|');
const validName=(s:string)=>s.length>0&&s.length<=100&&!generic.test(s)&&!unsafe.test(s);
const trimPunct=(s:string)=>s.replace(/^[\s,，、:：;；]+|[\s,，、:：;；]+$/gu,'');
const askVerb=/(?:帮我|给我|替我)?\s*(?:找到了?|找一下|找一找|找找|查一下|查一查|查查|搜一搜|搜一下|看看|查找|查询|定位到?|查看|找出|告诉我|找|查|搜)/u;
function subject(fragment:string){
  // In "我正在做一个 X，你能告诉我最后一次用的是哪个会话", the
  // second clause is question scaffolding, not part of X's identity.
  let s=trimPunct(fragment).replace(/[,，;；]\s*(?:(?:你|能|可以|否|不能|请|帮我|告诉我|我想知道|查一下|看一下|最后|最近|上次|一次|一回|用的|打开的|聊的|更新的|是|在|由|\s)+)$/u,'');
  s=s.replace(/^(?:(?:请问(?:一下)?|麻烦(?:你)?|请(?:你)?|能不能|能否|可以|我想(?:要)?(?:知道|了解|问问|问一下)|我想|想知道|想问(?:下|一下)?|想(?=查|找|搜)|查下|帮我|替我|给我|你帮我|关于|我(?:之前|最近)?有(?:这么)?(?:一)?个(?:叫(?:做)?|名为)?|我(?:正在|最近)?(?:在做|在弄|做|开发)(?:的|(?:一)?个)(?:叫(?:做)?|名为)?|我(?:手上|手头)的|我的)\s*)+/u,'');
  s=s.replace(new RegExp('^'+askVerb.source+'\\s*','u'),'').replace(/^(?:一下|一下子)?(?:\s*我(?:的|那个|这个))?\s*/u,'');
  s=trimPunct(s).replace(new RegExp('[,，;；]?\\s*(?:麻烦|请)?你?\\s*'+askVerb.source+'(?:一下|看)?$','u'),'');
  return trimPunct(trimPunct(s).replace(/(?:最近|上次)(?:一次|一回)$/u,'')
    .replace(/(?:相关的?|的)?(?:原)?(?:会话|对话|聊天|记录)(?:是)?$/u,'')
    .replace(/(?:之前|以前|最初|原先|原来|过去|后来|现在|目前|当前|到底|最近|上次|最新|是|由|的|\s)+$/u,''))
    .replace(/(?:的(?:开发|研发)|(?:的|这个|那个)?项目)$/u,'').trim();
}
export function locateProjectQuery(input:string,knownNames:readonly string[]=[]):{term:string;intent:ProjectLookupIntent}|null{
  if(input.length>220||unsafe.test(input))return null;
  const q=input.normalize('NFKC').trim().replace(/[?？。!！]+$/u,'').trim();
  if(!q||unsafe.test(q)||/(?:密码|验证码|密钥|口令|api[ _-]?key|access[ _-]?token|password)|\bsk-[a-z0-9_-]{12,}/iu.test(q))return null;
  if(/^(?:(?:请|帮我|替我)\s*)*(?:记住|记下来|派给|派单|把任务派|不要查|不要搜)|(?:哪些|所有|全部|几个)项目/u.test(q))return null;
  if(/^(?:(?:请(?:你)?|帮我|麻烦你|继续|开始|接着)\s*)+(?:开发|实现|构建|编写|制作|搭建|新建|更新|重做|完善|改造)(?!进度|进展)/u.test(q))return null;
  // Looking up existing evidence is not a request to author, delegate or simulate work.
  if(/^(?:(?:请(?:你)?|麻烦你|你|可以|能不能|帮我|替我|给我|我想让你)\s*)*(?:如果|假如|假设|模拟|举例|翻译|分析这句|解释|改写|编写|帮忙写|写一|写份|写个|撰写|生成|续写|创作|推荐|设计一)|(?:帮我|给我|替我)写|(?:应该|适合|建议|推荐)(?:由|让|用|哪个|哪位|谁)/u.test(q))return null;
  const o=owner.exec(q), p=progress.exec(q), w=where.exec(q), r=recentSession.exec(q);
  const hits=[o,p,w,r].filter((h):h is RegExpExecArray=>h!==null);
  if(!hits.length)return null;
  const intent:ProjectLookupIntent=o?'owner':p?'progress':'session';
  const quoted=/[「“《"']([^」”》"']{1,100})[」”》"']/u.exec(q)?.[1];
  if(quoted&&validName(quoted.trim()))return {term:quoted.trim(),intent};
  const first=hits.reduce((a,b)=>a.index<=b.index?a:b);
  let term=subject(q.slice(0,first.index));
  if(!term&&o&&first===o)term=subject(q.slice(o.index+o[0].length).replace(/^\s*(?:了|着|的是|的)\s*/u,'')).replace(/(?:呢|了|吗)$/u,'').trim();
  const candidate=normName(term);
  // Prefer an exact catalogue identity (including nested projects) over the conversational
  // wrapper; never shorten an explicit unknown child to the known parent by substring.
  const names=knownNames.filter(n=>validName(n)&&textMatch(normName(q),normName(n)))
    .sort((a,b)=>normName(b).length-normName(a).length||a.localeCompare(b));
  const exact=names.find(n=>normName(n)===candidate);
  if(exact)return {term:exact,intent};
  const longest=names[0];
  if(longest&&names.every(n=>normName(longest).includes(normName(n)))&&(!candidate||!candidate.includes(normName(longest)))){
    const full=normName(q),n=normName(longest),tail=full.slice(full.indexOf(n)+n.length);
    // Unknown suffixes ("二期", "|新支线", etc.) must never be dropped in
    // favour of the sole registered parent, even if the cue preceded it.
    if(/^(?:$|[,，;；]|\s*$|[呢吗呀]$|(?:的|这个|那个)?项目(?:$|[,，;；呢吗呀])|的(?:最新|最近|进展|进度|会话))/u.test(tail))
      return {term:longest,intent};
  }
  return validName(term)&&term.length>=2?{term,intent}:null;
}
export function locateProjectTerm(input:string):string|null{return locateProjectQuery(input)?.term??null;}
/** A question can request both the named owner and recent development. Keep
 * branch activity separate; never change who the main project's owner is. */
export function locateAsksDevelopmentProgress(input:string){return input.length<=220&&!unsafe.test(input)&&progress.test(input.normalize('NFKC'));}
export type LocatedEvidence=SessionRef & {text:string};
type LocateHit={s:FlowSession;tag:string;child?:string};
const live=(s:FlowSession)=>!s.stale&&!s.archived;
const sessionName=(s:FlowSession)=>s.title?.trim()||'未命名 · '+s.nativeId.slice(-8);
const toolAndSession=(s:FlowSession)=>PROVIDER_NAMES[s.provider]+' · '+sessionName(s);
const timeLabel=(s:FlowSession)=>dateTime(s.updatedAt)?fmt.format(dateTime(s.updatedAt)):'时间未知';
const latestOrder=(a:LocateHit,b:LocateHit)=>dateTime(b.s.updatedAt)-dateTime(a.s.updatedAt)||key(a.s).localeCompare(key(b.s));
const link=(s:FlowSession)=>({title:sessionName(s),ref:{provider:s.provider,profile:s.profile,nativeId:s.nativeId}});
// Only invoked after exact project/session/body matches have all missed. A
// spelling clue is always offered for disambiguation, never as an alias fact.
function possibleSessions(term:string,snapshot:FlowSnapshot){
  const needle=norm(term),glyphs=Array.from(needle);
  if(glyphs.length<3||glyphs.length>36)return [];
  // For unstructured session titles require the entire requested Han name in
  // order. One inserted character may be a lead; a shared suffix alone is not.
  const han=/^\p{Script=Han}{3,16}$/u.test(needle);
  const inserted=han?new RegExp(glyphs.slice(1).map((_,k)=>
    glyphs.slice(0,k+1).join('')+'\\p{Script=Han}'+glyphs.slice(k+1).join('')).join('|'),'u'):null;
  const seen=new Map<string,{s:FlowSession;why:string;score:number}>();
  for(const lane of snapshot.lanes)for(const p of lane.projects){
    const label=norm(p.name),canonical=p.canonicalId??p.id;
    // Do not fold independent (single-chat) titles into registered/assigned names.
    const known=!canonical.startsWith('independent:')&&label!==needle&&nearProjectSpelling(needle,label)
      &&(Math.min(Array.from(needle).length,Array.from(label).length)>=4||needle.length!==label.length);
    for(const s of p.sessions){
      if(!live(s)||s.reason==='conflict')continue;
      const title=s.title?norm(s.title.slice(0,220)):'';
      const folded=han?title.replace(/[\s_·・-]+/gu,''):title;
      const separator=han&&title!==folded&&folded.includes(needle);
      // An unrelated explicitly assigned project cannot be claimed by an
      // approximate chat title, even if the latter is more recent.
      if(!known&&(p.itemId||!separator&&!inserted?.test(folded)))continue;
      const why=known?'项目名相近：「'+cutoff(p.name,70)+'」':separator?'标题仅在分隔符上相近':'标题存在一字差异';
      const id=key(s),score=known?3:separator?2:1;
      if((seen.get(id)?.score??0)<score)seen.set(id,{s,why,score});
    }
  }
  return [...seen.values()].sort((a,b)=>b.score-a.score||dateTime(b.s.updatedAt)-dateTime(a.s.updatedAt)||key(a.s).localeCompare(key(b.s))).slice(0,3);
}
export function locateProjectReply(term:string,snapshot:FlowSnapshot, evidence:readonly SessionRef[]=[],progress:readonly LocatedEvidence[]=[],
  optedSources:readonly SessionRef['provider'][]=[],intent:'session'|'owner'|'progress'='progress',confirmedNote?:string,
  sourceNotes:readonly {source:string;text:string}[]=[],includeBranchActivity=intent==='progress'){
  const name='「'+term+'」',needle=norm(term),views=snapshot.lanes.flatMap(l=>l.projects);
  const canonical=(p:typeof views[number])=>p.canonicalId??p.id;
  const exact=views.filter(p=>!canonical(p).startsWith('independent:')&&norm(p.name)===needle&&(p.itemId||p.sessions.some(live)));
  const exactIds=new Set(exact.map(canonical));
  if(exactIds.size>1){
    // A display name is not a project identity. Offer one live locator per
    // candidate without merging their owners, progress or timestamps.
    const rows=[...exactIds].slice(0,3).map((id,i)=>{
      const sessions=exact.filter(p=>canonical(p)===id).flatMap(p=>p.sessions.filter(live)).sort((a,b)=>latestOrder({s:a,tag:''},{s:b,tag:''}));
      return {s:sessions[0],text:'候选 '+(i+1)+'：'+(sessions[0]?toolAndSession(sessions[0])+' · '+timeLabel(sessions[0]):'项目档案，暂无可见会话')};
    });
    return {reply:'有 '+exactIds.size+' 个不同项目都叫'+name+'，不能合并它们的接手人或进展。可先从对应会话核对：\n'+rows.map(r=>r.text).join('\n'),
      links:rows.flatMap(r=>r.s?[link(r.s)]:[])};
  }
  const exactEvidence=new Set(evidence.map(key)),byProgress=new Map<string,string>();
  for(const p of progress)if(p.text.trim()&&!byProgress.has(key(p)))byProgress.set(key(p),p.text);
  const belonging=new Map<string,LocateHit>(), related=new Map<string,LocateHit>(), children=new Map<string,LocateHit>();
  const ownerIds=new Set<string>(),documentedBranchIds=new Set<string>();const exactId=exact[0]&&canonical(exact[0]);
  const namedChildren=views.filter(p=>!canonical(p).startsWith('independent:')&&(p.itemId||p.sessions.some(live))&&
    norm(p.name).startsWith(needle)&&/^\s*[|/:·—–]/u.test(norm(p.name).slice(needle.length)));
  const childIds=new Set(namedChildren.map(canonical)),childNames=[...new Set(namedChildren.map(p=>p.name))].map(name=>({name,n: normName(name)}));
  const eligibleProof=new Set<string>();
  for(const p of views){
    const projectId=canonical(p),isExact=projectId===exactId,independent=projectId.startsWith('independent:');
    const child=childIds.has(projectId);
    // A single general-purpose working directory can contain many projects.
    // Only an actual conflicting item assignment (not a dissimilar folder
    // basename) overrides a confirmed fact tied to a specific original chat.
    const unbound=independent||(!p.itemId&&projectId.startsWith('workspace:'));
    for(const s of p.sessions){
      if(!live(s))continue;
      const id=key(s),titleMatch=!!s.title&&textMatch(s.title,needle);
      const hintedChild=unbound&&titleMatch?childNames.find(c=>textMatch(normName(s.title!),c.n)):undefined;
      if(isExact){
        const tag=s.reason==='bound'?'已绑定项目':s.reason==='cwd'?'工作目录关联':s.reason==='name'?'名称线索关联':'项目分组';
        belonging.set(id,{s,tag});
        if(p.takeover&&key(p.takeover)===id)ownerIds.add(id);
      }else if(child||hintedChild){
        const n=hintedChild?.name??p.name;children.set(id,{s,tag:'子项目线索：'+n,child:n});
        if(child&&s.reason!=='conflict')documentedBranchIds.add(id);
      }else if(!exactId||unbound){
        if(unbound&&byProgress.has(id)&&s.reason!=='conflict')eligibleProof.add(id);
        if(titleMatch||exactEvidence.has(id)||eligibleProof.has(id))related.set(id,{s,tag:!unbound?'其它项目分组内的提及':titleMatch?'标题匹配':eligibleProof.has(id)?'有已确认进展':'已索引的本人发言提到'});
      }
    }
  }
  // Title/body hits are locators, not assignments. Allow them when there is
  // no exact workspace evidence; don't promote a noisy title over its project.
  const verified=new Map(belonging);
  for(const [id,h] of related)if(!verified.has(id)&&eligibleProof.has(id))verified.set(id,{...h,tag:'已确认进展的原会话出处'});
  const index=verified.size?verified:related.size?related:children;
  const childOnly=index===children&&children.size>0;
  const matches=[...index.values()].sort(latestOrder),latest=matches[0];
  const owner=ownerIds.size===1?belonging.get([...ownerIds][0]):undefined;
  // Evidence comes from an exact project-facet query ordered by confirmation
  // time. A thread's more recent chatter does not make its older fact newer.
  const attested=[...byProgress.keys()].map(id=>verified.get(id)).find(h=>h!==undefined);
  const later=verified.size&&latest?[...related.values()].filter(h=>!verified.has(key(h.s))&&dateTime(h.s.updatedAt)>dateTime(latest.s.updatedAt)).sort(latestOrder)[0]:undefined;
  const laterHint=later?{...later,tag:'更晚的提及，未证实项目归属'}:undefined;
  const branch=includeBranchActivity&&exactId&&latest&&dateTime(latest.s.updatedAt)&&!childOnly
    ?[...children.entries()].filter(([id,h])=>documentedBranchIds.has(id)&&!verified.has(id)&&dateTime(h.s.updatedAt)>dateTime(latest.s.updatedAt)).map(([,h])=>h).sort(latestOrder)[0]:undefined;
  const branchHint=branch?{...branch,tag:'时间更晚的子项目活动：'+branch.child+'；不代表主项目接手或验收'}:undefined;
  const recorded=exact.find(p=>p.progress?.trim())?.progress.trim();
  const intro:string[]=[];
  if(intent==='owner')intro.push(owner?name+'已指定接手：'+toolAndSession(owner.s)+'。'
    :name+(ownerIds.size>1?'有多个接手记录，不能确认唯一负责人。':'没有已确认的接手会话；最近有活动不等于负责。'));
  if(intent!=='session'){
    if(attested)intro.push('已确认的进展：'+cutoff(byProgress.get(key(attested.s))!,210)+'（出处：'+toolAndSession(attested.s)+'）');
    else if(recorded)intro.push('项目档案中已确认的进展：'+cutoff(recorded,210)+'（档案记录，不是从会话活动推断）。');
    else if(confirmedNote?.trim())intro.push('你已确认的项目记录（未绑定原会话）：'+cutoff(confirmedNote.trim(),210)+'。这不是最新进度的时间证明。');
    else intro.push('未找到'+name+'已确认的进展，不能只凭时间判定做到哪一步。');
    if(!attested&&!recorded&&sourceNotes.length)intro.push('可参考的项目记录（未核实是否仍是最新进展）：\n'+sourceNotes.slice(0,2).map(h=>h.source+'：'+cutoff(h.text,200)).join('\n'));
  }
  if(!latest){
    const providers=[...new Set(optedSources)].map(p=>PROVIDER_NAMES[p]).join('、');
    intro.push('在'+(providers?'已接入的 '+providers:'已接入来源')+'中，没找到能关联到'+name+'的当前会话。尚未接入、已停用或未索引的记录不在查询范围内。');
    const possible=possibleSessions(term,snapshot);
    if(possible.length){
      intro.push('有名称相近的候选，可打开原会话核对；没有认定是同一项目，也不能据此认定负责人或哪条是该项目最新：');
      possible.forEach((h,i)=>intro.push((i+1)+'. '+toolAndSession(h.s)+' · '+timeLabel(h.s)+'（'+h.why+'）'));
      return {reply:intro.join('\n'),links:possible.map(h=>link(h.s))};
    }
    return {reply:intro.join('\n'),links:[]};
  }
  if(childOnly)intro.push('只找到带'+name+'前缀的子项目；下列入口仅作线索，不是主项目的接手或进展证明。');
  else if(!verified.size)intro.push('以下是与'+name+'名称匹配的会话线索，未确认属于同一项目。');
  if(dateTime(latest.s.updatedAt)){
    const tied=matches.filter(h=>dateTime(h.s.updatedAt)===dateTime(latest.s.updatedAt)).length;
    intro.push('最近活动'+(tied>1?'（'+tied+' 条记录时间并列）':'')+'：'+toolAndSession(latest.s)+' · '+timeLabel(latest.s)+'。');
  }else intro.push('相关会话没有可核实的更新时间，无法判断哪段最新。');
  const first=intent==='session'?[latest,laterHint]:intent==='owner'?[owner,latest,attested,branchHint,laterHint]:[attested,latest,branchHint,laterHint];
  const shown:LocateHit[]=[],shownIds=new Set<string>();
  for(const hit of [...first,...matches])if(hit&&!shownIds.has(key(hit.s))){shown.push(hit);shownIds.add(key(hit.s));if(shown.length===3)break;}
  const lines=shown.map((h,i)=>(i+1)+'. '+toolAndSession(h.s)+' · '+timeLabel(h.s)+'（'+h.tag+'）');
  return {reply:[...intro,...lines].join('\n'),links:shown.map(h=>link(h.s))};
}
