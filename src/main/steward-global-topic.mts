import type {DatabaseSync} from 'node:sqlite';
import {PROVIDERS,PROVIDER_NAMES,type Provider,type SessionRef} from '../shared/desktop.js';
import type {SourceConfig} from './sources/contracts.mjs';
import {activeGrokProfile} from './sources/grokbot.mjs';
import {conversationId} from './sources/desktop-chats.mjs';
import {scanAntigravityTopicMetadata} from './antigravity-topic-metadata.mjs';
import {sessionFingerprinter} from './items/tombstones.mjs';
import {makeTopicMatcher,validTopic,liveRowsFrom,untitledTopicLabel,topicLinksVisible} from './steward-topic-search.mjs';
import type {LookupEvidence} from './steward-grounded.mjs';
import {topicAnchors} from './steward-topic-anchors.mjs';

type Options={
  /** Exact phrase refs from the existing authorized user-utterance keyword index. Never raw turns. */
  bodyRefs?:readonly SessionRef[]|((topic:string)=>readonly SessionRef[]);
  bodyWeakRefs?:readonly SessionRef[];
  bodyAnchorRefs?:readonly {ref:SessionRef;term:string}[];
  bodySources?:readonly Provider[];
  reviewProviders?:readonly Provider[];
  canReadMetadata?:()=>boolean;
  isCurrent?:()=>boolean;
};
type Result=LookupEvidence&{proof:{body:SessionRef[];weakBody:SessionRef[];anchorBody:{ref:SessionRef;term:string}[];strong:boolean;metadata:boolean;reviewAccess?:boolean}};
type Row={ref:SessionRef;title:string;at:string};
type Hit=Row&{score:number;near:boolean;queryThread:boolean;basis:string[];body:'exact'|'weak'|'anchor'|null;anchor?:string;metadata:boolean};
const key=(r:SessionRef)=>JSON.stringify([r.provider,r.profile,r.nativeId]);
const empty=(reply:string):Result=>({reply,links:[],proof:{metadata:false,body:[],weakBody:[],anchorBody:[],strong:false}});
const name=(p:Provider)=>PROVIDER_NAMES[p],safe=(x:unknown,n:number):x is string=>typeof x==='string'&&x.length<=n&&!/\p{C}/u.test(x);
const selfLookup=(title:string)=>/(?:找(?:找|出|到|回)?|查找|查(?:一)?下|搜索|定位|检索|搜.{0,3})[^。！？\n]{0,80}(?:会话|对话|聊天)|(?:会话|对话|聊天).{0,10}(?:找回|搜索|检索|定位)|(?:find|search|locate)\b.*\b(?:sessions?|threads?|conversations?|chats?)\b/iu.test(title);
const dirName=(raw:unknown)=>typeof raw==='string'&&raw.length<2048?raw.replace(/[\\/]+$/u,'').split(/[\\/]/u).at(-1)??'':'';
const permit=(check:(()=>boolean)|undefined)=>{try{return check?.()===true;}catch{return false;}};
// Near matches need almost the *whole* name. No generic last word / lone bigram
// fallback. Surface the matching fragment so the user can see the difference.
function nearMatcher(topic:string){
  const q=topic.normalize('NFKC').toLowerCase();
  if(!/^\p{Script=Han}{4,14}$/u.test(q))return ()=>null;
  const target=[...q];
  const swaps=new Set<string>();
  for(let i=2;i<target.length-1;i++){
    const s=target.slice(i).concat(target.slice(0,i)).join('');if(s!==q)swaps.add(s);
  }
  const trueOneEdit=(a:string[],b:string[])=>{
    const n=a.length,m=b.length;if(Math.abs(n-m)>1)return false;
    let i=0;while(i<n&&i<m&&a[i]===b[i])i++;
    if(i===n&&i===m)return false;
    if(n===m){
      if(a.slice(i+1).join('')===b.slice(i+1).join(''))return true;
      return i+1<n&&a[i]===b[i+1]&&a[i+1]===b[i]&&a.slice(i+2).join('')===b.slice(i+2).join('');
    }
    return n>m?a.slice(i+1).join('')===b.slice(i).join(''):a.slice(i).join('')===b.slice(i+1).join('');
  };
  return (value:string)=>{
    const text=value.normalize('NFKC').toLowerCase();
    for(const s of swaps)if(text.includes(s))return {term:s,kind:'词序不同'};
    for(const [label] of text.matchAll(/\p{Script=Han}{3,}/gu)){
      const run=[...label],n=target.length;
      for(let i=0;i<run.length;i++)for(const len of [n,n+1,n-1]){
        if(i+len>run.length)continue;
        const part=run.slice(i,i+len);
        if(new Set(part.filter(c=>target.includes(c))).size<2||!trueOneEdit(target,part))continue;
        return {term:part.join(''),kind:'相差一个字或字位'};
      }
    }
    return null;
  };
}

/** Cross-tool, no model, no inferred ownership. Identity is (source, account, native ID).
 * Directory leaf names are evidence, not authority to open or scan that directory. */
export async function searchStewardGlobalTopic(db:DatabaseSync,sources:readonly SourceConfig[],topic:string,options:Options={}):Promise<Result>{
  if(typeof topic!=='string'||!validTopic(topic=topic.trim()))return empty('缺少明确的会话主题，未检索。');
  if(!sources.length)return empty('没有已接入的会话来源，尚未搜索。可在「会话来源」接入你要查的工具。');
  const changed=()=>empty('查询时会话索引或授权发生变化，未展示旧结果。请再试一次。');
  const current=()=>!options.isCurrent||permit(options.isCurrent);
  if(!current())return changed();
  const match=makeTopicMatcher(topic),nearMatch=nearMatcher(topic);
  const anchors=new Set(topicAnchors(topic)),anchorMatchers=[...anchors].map(makeTopicMatcher);
  const anchorIn=(s:string)=>{for(const matcher of anchorMatchers){const m=matcher(s);if(m)return m.term;}return undefined;};
  const counts=new Map<Provider,number>(),notReady=new Set<Provider>(),partial=new Set<Provider>();
  const rows=new Map<string,Row>(),hits=new Map<string,Hit>();
  const add=(r:Row,score:number,basis:string,weak=false)=>{
    const id=key(r.ref);let h=hits.get(id);
    if(!h){h={...r,score,near:weak,queryThread:selfLookup(r.title),basis:[],body:null,metadata:false};hits.set(id,h);}
    h.score=Math.max(h.score,score);h.near=h.near&&weak;
    if(!h.basis.includes(basis))h.basis.push(basis);return h;
  };
  const marker=db.prepare('SELECT total_changes() AS writes,data_version AS version FROM pragma_data_version');
  const stamp=()=>{const r=marker.get()!;return r.writes+':'+r.version;},start=stamp();
  const consistent=()=>current()&&stamp()===start;
  const forgotten=new Set(db.prepare('SELECT fingerprint FROM forgotten_session').all().map(r=>r.fingerprint));
  const finger=forgotten.size?sessionFingerprinter(db):null;
  const config=db.prepare('SELECT active_profile,status FROM index_source WHERE provider=? AND configured_profile=? AND enabled=1');
  const list=db.prepare("SELECT s.native_id,s.title,s.cwd,strftime('%Y-%m-%dT%H:%M:%fZ',s.updated_at) AS at"+liveRowsFrom+' ORDER BY at DESC,s.native_id');
  const bySource=new Map(sources.map(s=>[JSON.stringify([s.provider,s.profile]),s]));
  const agRows:{nativeId:string;profile:string;title:string;at:string}[]=[];let agSource:SourceConfig|undefined;
  for(const source of bySource.values()){
    const p=source.provider;if(!PROVIDERS.includes(p))continue;
    const scope=config.get(p,source.profile),profile=scope?.active_profile;
    if(!scope||typeof profile!=='string'||!['ready','partial'].includes(String(scope.status))||
      (p==='grokbot'?!activeGrokProfile(source,profile):profile!==source.profile)){notReady.add(p);continue;}
    if(scope.status==='partial')partial.add(p);counts.set(p,counts.get(p)??0);
    if(p==='antigravity')agSource=source;
    for(const r of list.iterate(p,source.profile,profile)){
      const nativeId=r.native_id,title=r.title??'';
      if(!safe(nativeId,320)||!nativeId||!safe(title,512)||finger&&forgotten.has(finger(p,profile,nativeId)))continue;
      const ref={provider:p,profile,nativeId},id=key(ref);if(rows.has(id))continue;
      const row={ref,title:title||untitledTopicLabel(nativeId),at:typeof r.at==='string'?r.at:''};rows.set(id,row);
      if(title)counts.set(p,(counts.get(p)??0)+1);
      if(p==='antigravity'&&conversationId(nativeId)===nativeId&&agRows.length<513)agRows.push({nativeId,profile,title,at:row.at});
      const t=match(title),leaf=dirName(r.cwd),dir=safe(leaf,180)&&leaf!=='.'&&leaf!=='..'?leaf:'',project=match(dir);
      if(t)add(row,t.score+35,'标题'+(t.partial?'部分匹配':'命中')+'「'+t.term+'」',t.partial);
      if(project)add(row,project.partial?62:100,'工作目录名「'+dir+'」'+(project.partial?'部分匹配主题':'（项目线索）'),project.partial);
      if(!t&&!project){const approx=nearMatch(title),where=approx?null:nearMatch(dir);
        const a=approx??where;if(a)add(row,approx?52:47,(approx?'标题':'目录名')+'近似「'+a.term+'」：'+a.kind,true);
        else {
          const titleTerm=anchorIn(title),dirTerm=anchorIn(dir);
          if(titleTerm)add(row,39,'标题只匹配主题中的「'+titleTerm+'」，未命中全名',true);
          if(dirTerm)add(row,35,'工作目录名「'+dir+'」只匹配「'+dirTerm+'」，未命中全名',true);
        }}
    }
  }
  if(!consistent())return changed();
  let metaScanned=false,metaCount='',metaAllowed=false;
  if(agSource&&[...bySource.values()].filter(s=>s.provider==='antigravity').length===1&&permit(options.canReadMetadata)){
    metaAllowed=true;
    const ok=()=>consistent()&&permit(options.canReadMetadata);
    const matchMetadata=(label:string)=>{
      const full=match(label);if(full)return full;
      const term=anchorIn(label);return term?{term,score:20,partial:true}:null;
    };
    const meta=await scanAntigravityTopicMetadata(agSource,agRows,matchMetadata,ok);
    if(!ok())return changed();
    metaScanned=true;metaCount='反重力：已查 '+meta.previews+' 条预览、'+meta.names+' 个产物文件名'+(meta.partial?'（覆盖不完整）':'')+'。';
    for(const m of meta.matches){
      const row=rows.get(key({provider:'antigravity',profile:m.profile,nativeId:m.nativeId}));
      if(!row)continue;
      for(const file of m.nameHits){
        const base=file.split('/').at(-1)!.replace(/\.[^.]+$/u,''),hit=matchMetadata(base);
        if(hit)add(row,hit.partial?38:m.score+7,(hit.partial?'产物文件名部分匹配：':'产物文件名：')+file,hit.partial).metadata=true;
      }
      // The scanner returns the matched terms, not the private preview. Never
      // promote an isolated anchor to evidence of the full query.
      if(m.previewTerm){const partial=match(m.previewTerm)?.partial!==false;
        add(row,partial?36:m.score,(partial?'预览部分匹配「':'预览提到「')+m.previewTerm+'」',partial).metadata=true;}
    }
  }
  const bodySources=new Set(options.bodySources??[]);
  const bodyAvailable=options.bodyRefs!==undefined;
  if(bodyAvailable){
    try{
      const refs=typeof options.bodyRefs==='function'?options.bodyRefs(topic):options.bodyRefs??[];
      for(const ref of refs){
        const row=rows.get(key(ref));if(bodySources.has(ref.provider)&&row)add(row,89,'已授权的本人发言词索引命中「'+topic+'」（提及不代表主创或交付）').body='exact';}
    }catch{return changed();}
  }
  if(bodyAvailable){
    for(const ref of options.bodyWeakRefs??[]){
      if(!bodySources.has(ref.provider)||hits.get(key(ref))?.body)continue;
      const row=rows.get(key(ref));if(row)add(row,43,'本人发言词索引中的多个片段与主题相近，未证实完整名称',true).body='weak';
    }
    for(const {ref,term} of options.bodyAnchorRefs??[]){
      if(!anchors.has(term)||!bodySources.has(ref.provider)||hits.get(key(ref))?.body)continue;
      const row=rows.get(key(ref));if(!row)continue;
      const h=add(row,34,'本人发言词索引只命中「'+term+'」，不能确认提到过完整名称',true);
      h.body='anchor';h.anchor=term;
    }
  }
  if(!consistent()||(metaAllowed&&!permit(options.canReadMetadata)))return changed();
  const ordered=[...hits.values()].sort((a,b)=>Number(a.queryThread)-Number(b.queryThread)||Number(a.near)-Number(b.near)||
    b.score-a.score||b.at.localeCompare(a.at)||key(a.ref).localeCompare(key(b.ref)));
  const shown=ordered.slice(0,3),links=shown.map(({title,ref})=>({title,ref}));
  if(links.length&&!topicLinksVisible(db,sources,links))return changed();
  const bodyList=[...bodySources].filter(p=>counts.has(p)).map(name);
  const range='检索范围：'+(counts.size?[...counts].map(([p,n])=>name(p)+' '+n+' 个标题').join('、')+'，以及已索引的工作目录名。':'当前没有可核对的会话目录。')+
    (notReady.size?' 暂不可查：'+[...notReady].map(name).join('、')+'。':'')+(partial.size?' 索引部分可用：'+[...partial].map(name).join('、')+'。':'')+
    (metaScanned?' '+metaCount:counts.has('antigravity')?' 未查反重力预览或产物名。':'')+
    (bodyAvailable&&bodyList.length?' 已查本机本人发言词索引：'+bodyList.join('、')+'（仅已收录部分）。':' 未查发言词索引。')+' 未读聊天或文件正文。';
  const originals=ordered.filter(x=>!x.near&&!x.queryThread).length;
  const review=!originals?[...new Set(options.reviewProviders??[])].filter(p=>counts.has(p)):[];
  const permissionNote=review.length?'这次没有检索 '+review.map(name).join('、')+' 的本人发言：当前没有可用的正文学习授权。可以在 O 内查看检索权限；不会自动开启。':'';
  const header=!shown.length?'在已检查的范围内，没找到与「'+topic+'」匹配的会话。':originals?'找到 '+originals+' 条与「'+topic+'」有关的会话线索'+(ordered.length>3?'，列出最相关的 3 条':'')+'：':
    '没有足够依据确认「'+topic+'」的原会话。以下是待核对的线索：';
  const sections=shown.map((h,i)=>['①','②','③'][i]+' '+h.title+' · '+name(h.ref.provider)+(h.queryThread?'（查找会话的讨论，非原工作证据）':h.near?'（近似候选，尚未核实）':'')+
    '\n会话 ID：'+h.ref.nativeId+'\n'+h.basis.join('；'));
  return {reply:[header,...sections,range,permissionNote].filter(Boolean).join('\n\n'),links,proof:{reviewAccess:!!review.length,body:shown.filter(h=>h.body).map(h=>h.ref),
    weakBody:shown.filter(h=>h.body==='weak').map(h=>h.ref),
    anchorBody:shown.flatMap(h=>h.body==='anchor'&&h.anchor?[{ref:h.ref,term:h.anchor}]:[]),
    strong:originals>0,metadata:shown.some(h=>h.metadata)}};
}
