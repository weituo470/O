import {lstat,opendir,realpath} from 'node:fs/promises';
import {extname,isAbsolute,join,parse,resolve} from 'node:path';
import {conversationId} from './sources/desktop-chats.mjs';
import type {SourceConfig} from './sources/contracts.mjs';
import type {IndexedSession} from '../shared/desktop.js';

type Intent={topic:string;provider:'antigravity'|'other'|'any'};
export type ArtifactHit=Pick<IndexedSession,'title'|'profile'|'nativeId'>&{
  name:string;path:string;updatedAt:string;basis:'filename'|'session'|'both';
};
export type ArtifactLookup={
  status:'found'|'unavailable'|'unauthorized'|'unsupported'|'no-match'|'clarify';
  topic:string;hits:ArtifactHit[];scanned:number;partial:boolean;
};
type Options={
  sources:readonly SourceConfig[];sessions:readonly IndexedSession[];
  /** Optional model-proposed lexemes, never paths or additional query terms. */
  terms?:readonly string[];
  /** Live, separately granted filename/location permission for this exact source and root. */
  granted:(s:SourceConfig)=>boolean;
};
const outputs=/(?:文件|文档|报告|产物|附件|表格|截图|演示稿|演示文稿|(?:output\s+)?files?\b|artifacts?\b|reports?\b)/iu;
const lookup=/(?:找|搜|查找|检索|查一下|查一查|查到|定位|在哪|在哪里|哪儿|哪份|哪一份|路径(?:是|在)|\b(?:locate|where|find|search)\b)/iu;
const agy=/(?:反重力|\bantigravity\b)/iu,other=/(?:\bcodex\b|\bdsh\b|\bclaude\b|\bgrok\b|深度求索)/iu;
const clean=(value:string)=>value.normalize('NFKC').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu,' ').trim();
const bounded=(s:string,n:number)=>clean(s).slice(0,n);
export function artifactIntent(raw:string):Intent|null{
  if(typeof raw!=='string'||raw.length>1200||!outputs.test(raw)||!lookup.test(raw))return null;
  const s=clean(raw);
  // Do not mistake an editing/generation imperative for a request to find an existing file.
  if(/^(?:(?:请你?|麻烦你?|帮我|给我|你)\s*)*(?:生成|制作|撰写|解释|写一|新增|编辑|修改|implement\b|create\b|write\b)/iu.test(s))return null;
  const quoted=/[「『《“"]([^」』》”"\r\n]{2,100})[」』》”"]/u.exec(s)?.[1];
  const about=/(?:有关于|关于|有关|regarding\s+|about\s+)([^,，。;；!?！？]{1,120})/iu.exec(s)?.[1];
  const kept=quoted||about||s;
  const topic=bounded(kept
    .replace(/(?:反重力|\bAntigravity\b|\bCodex\b|\bDSH\b|\bClaude\b|\bGrok(?:\s+Bot)?\b)/giu,' ')
    .replace(/(?:你?帮我|麻烦你|请你|我(?:最近|之前|和)|刚才|最近|之前|上次|近期|最新|当时|生成的|输出的|交付的|相关的?|有关的?|对话中|交互中|会话里|原会话|项目里|项目的|对话里|我想知道|找得到|查一下|查询|查找|检索|搜索|定位|找一下|找到|找找|找|的?输出文件|文件(?:路径)?|文档|报告|产物|附件|在哪(?:里|儿)?|保存在哪|(?<![A-Za-z])(?:find|where|is|the|from|recent|latest|output|file|files|related|artifact|artifacts|report|for|me)(?![A-Za-z]))/giu,' ')
    .replace(/(?:[\s,，。;；!?！？:：、\-]+|^[的在]+|[的在]+$)/gu,' ').trim().replace(/[的在]+$/u,'').trim(),100);
  return {topic,provider:agy.test(s)?'antigravity':other.test(s)?'other':'any'};
}

const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const normalize=(s:string)=>s.normalize('NFKC').toLowerCase()
  .replace(/[_.-]+/gu,' ')
  .replace(/(\d+)\s*(?:倍|[x×](?![a-z]))/gu,' $1倍 ')
  .replace(/\bsubscriptions?\b/gu,' 订阅 ').replace(/\b(?:benefits?|entitlements?)\b/gu,' 权益 ');
const stop=new Set('一个 一下 给我 什么 哪个 哪些 那个 这些 项目 会话 交互 中的 最近 文件 这份 那份 please previously my in previous conversation conversations conversation project are on and my its'.split(' '));
function words(text:string){
  return [...new Set(Array.from(segmenter.segment(normalize(text)),x=>x.segment.trim())
    .filter(w=>w.length>=2&&/[\p{L}\p{N}]/u.test(w)&&!stop.has(w)))];
}
function match(topic:string,terms:string[],text:string){
  if(!text)return 0;
  const candidate=normalize(text),compact=(v:string)=>v.replace(/[^\p{L}\p{N}]+/gu,'');
  const hay=compact(candidate),needle=compact(normalize(topic));
  // Never promote a different numerical tier to the requested one.
  const present=new Set(candidate.match(/\d+倍/gu)??[]);
  for(const n of normalize(topic).match(/\d+倍/gu)??[]){if(!present.has(n))return 0;}
  if(needle.length>=2&&hay.includes(needle))return 100;
  const count=terms.filter(t=>hay.includes(compact(t))).length;
  return count>=Math.max(terms.length===1?1:2,Math.ceil(terms.length*.65))?Math.round(count/terms.length*80):0;
}
const artifactExt=new Set('.md .txt .html .htm .pdf .docx .pptx .xlsx .csv .png .jpg .jpeg .webp .svg .gif .mp4 .webm .mov .wav .mp3 .odt .ods .odp .epub'.split(' '));
function eligible(name:string){
  return name.length>0&&name.length<=200&&!name.startsWith('.')&&!/[\\/:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name)
    &&artifactExt.has(extname(name).toLowerCase())
    &&!/(?:^|[ ._-])(?:transcripts?|credentials?|passwords?|cookies?|tokens?|secrets?|sessions?|metadata|logs?|messages?|history|trace|debug|system_generated|private[-_ ]?keys?)(?:$|[ ._-])/iu.test(name);
}
const fold=(path:string)=>process.platform==='win32'?path.toLowerCase():path;
const local=(p:string)=>isAbsolute(p)&&!/^[/\\]{2}/u.test(p)&&resolve(p)!==parse(resolve(p)).root;
async function safeDir(p:string){
  try{
    const a=await lstat(p);if(!a.isDirectory()||a.isSymbolicLink())return false;
    return fold(await realpath(p))===fold(resolve(p));
  }catch{return false;}
}
const maxSessions=64,maxEntries=256,maxHits=8,maxTotalEntries=4096;
/** Reads directory entries and file stat metadata only. No filesystem paths originate in the question/model.
 * Never enumerates brain itself or nested directories: only authorized indexed root session UUIDs are probed. */
export async function lookupArtifacts(raw:string,opts:Options):Promise<ArtifactLookup|null>{
  const intent=artifactIntent(raw);if(!intent)return null;
  const topic=intent.topic,r:ArtifactLookup={status:'no-match',topic,hits:[],scanned:0,partial:false};
  if(intent.provider==='other'){r.status='unsupported';return r;}
  const terms=words(topic);if(!terms.length){r.status='clarify';return r;}
  // Hints can break ties only between already eligible matches. Reject any token not literally in the user's topic.
  const literal=normalize(topic);
  const hints=(opts.terms??[]).slice(0,8).filter(t=>typeof t==='string'&&t.trim().length>=2&&t.length<=32&&
    /^[\p{L}\p{N}\s]+$/u.test(t)&&literal.includes(normalize(t).trim())).map(t=>normalize(t).trim());
  const possible=opts.sources.filter(s=>s.provider==='antigravity');
  if(!possible.length){r.status='unavailable';return r;}
  const sources=possible.filter(s=>opts.granted(s));
  if(!sources.length){r.status='unauthorized';return r;}
  const visits:{s:SourceConfig;session:IndexedSession;titleScore:number}[]=[],seen=new Set<string>();
  let usable=0,totalEntries=0;const results:(ArtifactHit&{rank:number;s:SourceConfig})[]=[];
  for(const s of sources){
    if(!local(s.root)||!opts.granted(s)||!await safeDir(s.root)||!await safeDir(join(s.root,'brain')))continue;
    usable++;
    for(const session of opts.sessions){
      const id=conversationId(session.nativeId);
      if(session.provider!=='antigravity'||session.profile!==s.profile||session.stale||!id)continue;
      const key=s.profile+':'+id;if(seen.has(key))continue;seen.add(key);
      visits.push({s,session,titleScore:match(topic,terms,session.title??'')});
    }
  }
  visits.sort((a,b)=>b.titleScore-a.titleScore||(b.session.updatedAt??'').localeCompare(a.session.updatedAt??''));
  if(visits.length>maxSessions)r.partial=true;
  for(const {s,session,titleScore} of visits.slice(0,maxSessions)){
    if(!opts.granted(s))continue;
    if(totalEntries>=maxTotalEntries){r.partial=true;break;}
    const id=conversationId(session.nativeId)!,dir=join(s.root,'brain',id);
    if(!await safeDir(dir))continue;
    r.scanned++;
    try{
      const entries=await opendir(dir,{bufferSize:16});let count=0;
      for await(const ent of entries){
        if(!opts.granted(s))break;
        if(++count>maxEntries||++totalEntries>maxTotalEntries){r.partial=true;break;}
        if(!ent.isFile()||!eligible(ent.name))continue;
        const wantedTiers:string[]=literal.match(/\d+倍/gu)??[],namedTiers:string[]=normalize(ent.name).match(/\d+倍/gu)??[];
        if(wantedTiers.length&&namedTiers.length&&!wantedTiers.every(n=>namedTiers.includes(n)))continue;
        const nameScore=match(topic,terms,ent.name);
        if(!nameScore&&!titleScore)continue;
        const p=join(dir,ent.name);
        try{
          const st=await lstat(p);
          if(!st.isFile()||st.nlink!==1||st.isSymbolicLink()||fold(await realpath(p))!==fold(resolve(p)))continue;
          results.push({name:ent.name,path:p,updatedAt:st.mtime.toISOString(),nativeId:id,profile:s.profile,
            title:session.title?bounded(session.title,200):null,basis:nameScore?(titleScore?'both':'filename'):'session',
            rank:(nameScore?1000:0)+nameScore+titleScore+Math.min(3,hints.filter(h=>normalize(ent.name).includes(h)).length)*.1,s});
        }catch{r.partial=true;}
      }
    }catch{r.partial=true;}
  }
  if(!sources.every(s=>opts.granted(s))){r.status='unauthorized';r.scanned=0;r.partial=false;return r;}
  results.sort((a,b)=>b.rank-a.rank||b.updatedAt.localeCompare(a.updatedAt)||a.name.localeCompare(b.name));
  r.hits=results.slice(0,maxHits).map(({rank,s,...hit})=>hit);
  if(results.length>maxHits)r.partial=true;
  r.status=r.hits.length?'found':!usable||!r.scanned?'unavailable':'no-match';
  return r;
}

/** Local display only; do not send file names, absolute paths or session titles to a provider by default. */
export function formatArtifactReply(r:ArtifactLookup){
  const limits='只核对反重力已索引会话产物目录中的文件名和位置，不读正文，不查项目其他目录或整盘。';
  switch(r.status){
  case 'unauthorized':return '当前只授权了会话目录，不能据此读取输出文件。请先授权反重力的「输出文件名和位置」，再重试。'+limits;
  case 'unsupported':return '目前能核对输出文件位置的来源是反重力；这次指定的工具尚不支持这项检索。';
  case 'clarify':return '你要找哪项工作的输出文件？给我一个主题或文件名里的关键词即可，不用提供路径。';
  case 'unavailable':return '没有可核对的反重力会话产物目录。请确认反重力来源已接入并已刷新；这不代表文件不存在。'+limits;
  case 'no-match':return '在已核对的 '+r.scanned+' 个反重力会话产物目录中，没有找到与「'+r.topic+'」匹配的文件名或会话标题。'+(r.partial?'这次只查到部分结果。':'')+limits;
  case 'found':{
    let reply='在反重力的会话产物目录中找到了以下文件：',shown=0;
    for(const h of r.hits){
      const desc='\n'+(shown+1)+'. '+h.name+'（'+({both:'文件名和会话标题都匹配',filename:'文件名匹配',session:'仅会话标题匹配，不能确认文件内容'}[h.basis])+'）\n   会话：'+(h.title||'未命名会话');
      if(reply.length+desc.length>2500)break;
      reply+=desc;shown++;
      // Never break a pathname in half or make the entire answer fail the chat envelope's length check.
      reply+=h.path.length<650&&reply.length+h.path.length<2600?'\n   位置：'+h.path:'\n   完整位置可用下方「在文件夹中显示」查看。';
    }
    return reply+(r.partial||shown<r.hits.length?'\n只展示已核对范围内的部分候选。':'')+'\n'+limits;
  }
  }
}
