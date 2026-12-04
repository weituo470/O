import type {DatabaseSync} from 'node:sqlite';
import {PROVIDERS,PROVIDER_NAMES,type Provider,type SessionRef} from '../shared/desktop.js';
import {sessionFingerprinter} from './items/tombstones.mjs';
import type {SourceConfig} from './sources/contracts.mjs';
import {activeGrokProfile} from './sources/grokbot.mjs';
import type {LookupEvidence} from './steward-grounded.mjs';
import {scanAntigravityTopicMetadata} from './antigravity-topic-metadata.mjs';
import {conversationId} from './sources/desktop-chats.mjs';

// Small, explicit equivalences, NOT a similarity graph: "card", "design" or
// another tool's similarly named thread must not establish a business-card hit.
const concepts=[
  ['名片','名刺','business cards','business card','businesscards','businesscard','visiting card','visiting cards','name card','name cards','calling card','calling cards','contact card','contact cards'],
  ['海报','海報','poster','posters'],['徽标','徽標','标志','logo','logos'],
  ['简历','簡歷','履历','resume','résumé','curriculum vitae'],
  ['原型','prototype','prototypes'],['图标','圖標','icon','icons'],
  ['字体','字體','font','fonts','typeface','typefaces'],
  ['看板','kanban'],['仪表盘','仪表板','儀表板','dashboard','dashboards'],
] as const;
const generic=[['设计','設計','design','designing','designs','designed'],['制作','製作','making','creating'],['开发','開發','development','developing']];
const ignore=new Set(['的','与','和','與','及','and','the','a','an','of','for']);
const tidy=(s:string)=>s.normalize('NFKC').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu,' ').trim().replace(/ +/g,' ');
const esc=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function pattern(key:string){const t=tidy(key);return new RegExp(
  (/^[a-z0-9]/i.test(t)?'(?<![a-z0-9])':'')+esc(t).replace(/ +/g,'\\s+')+(/[a-z0-9]$/i.test(t)?'(?![a-z0-9])':''),'gu');}
const groups=concepts.map(keys=>[...keys].sort((a,b)=>b.length-a.length).map(key=>({key,re:pattern(key)})));
const modifiers=generic.map(keys=>keys.map(pattern));
function includes(hay:string,re:RegExp){re.lastIndex=0;return re.test(hay);}
function matcher(topic:string){
  const q=tidy(topic),full=pattern(topic);let rest=q;
  const required=groups.filter(g=>{
    let found=false;for(const {re} of g)if(includes(rest,re)){rest=rest.replace(re,' ');found=true;}return found;
  });
  const styles=modifiers.filter(g=>{let found=false;for(const re of g){if(includes(rest,re)){rest=rest.replace(re,' ');found=true;}}return found;});
  const residual=rest.trim().split(/\s+/u).filter(k=>k&&!ignore.has(k)).map(k=>({key:k,re:pattern(k)}));
  return (title:string):{score:number;term:string;partial:boolean}|null=>{
    const norm=tidy(title);
    if(!q||!norm)return null;
    if(includes(norm,full))return {score:(norm===q?120:100),term:topic,partial:false};
    // Don't reduce a query to its generic modifier or discard a distinguishing word.
    if(!required.length&&!residual.length)return null;
    const matched:string[]=[];
    for(const group of required){
      const hit=group.find(({re})=>includes(norm,re));if(!hit)return null;matched.push(hit.key);
    }
    for(const {key,re} of residual){if(!includes(norm,re))return null;matched.push(key);}
    const styleMatch=styles.length>0&&styles.every(g=>g.some(re=>includes(norm,re)));
    return {score:65+(styleMatch?10:0),term:matched.join('、'),partial:styles.length>0&&!styleMatch};
  };
}
const no=(reply:string):LookupEvidence=>({reply,links:[]});
type Hit={score:number;nativeId:string;profile:string;title:string;term:string;at:string;partial:boolean};
const liveRowsFrom=` FROM session_directory s JOIN index_source p ON p.provider=s.origin AND p.configured_profile=s.configured_profile
  AND p.active_profile=s.profile AND p.enabled=1 AND p.status IN ('ready','partial')
  WHERE s.origin=? AND s.configured_profile=? AND s.profile=? AND s.last_seen=p.last_scan AND s.archived=0`;
const currentRows=`SELECT s.native_id,s.title,strftime('%Y-%m-%dT%H:%M:%fZ',s.updated_at) AS at`+liveRowsFrom;
const validTopic=(topic:string)=>!!topic&&topic.length<=160&&!/[\p{C}]/u.test(topic)&&tidy(topic).length>0;
const untitled=(id:string)=>'未命名会话 · '+id;
export {matcher as makeTopicMatcher,validTopic,liveRowsFrom,untitled as untitledTopicLabel};
/** Source-scoped METADATA lookup in one SQLite snapshot. Never inspect bodies,
 * other providers, project directories, or windows. 'sources' must be the live
 * main-process permission list, not stored renderer state. No writes/refresh. */
export function searchStewardSessionTopic(db:DatabaseSync,sources:readonly SourceConfig[],query:{provider:Provider;topic:string}):LookupEvidence{
  const {provider}=query, topic=typeof query.topic==='string'?query.topic.trim():'';
  if(!PROVIDERS.includes(provider)||!validTopic(topic))return no('还缺少明确的来源或查找主题，未搜索。');
  const name=PROVIDER_NAMES[provider],cfg=sources.filter(s=>s.provider===provider);
  if(!cfg.length)return no(name+' 未接入或已停用，未搜索。可以在 O 的「会话来源」授权该来源后再问；不会搜索其他工具代替。');
  const match=matcher(topic),top:Hit[]=[];let checked=0,found=0,available=0,incomplete=false,seenSources=0;
  db.exec('SAVEPOINT steward_topic_read');
  try{
    const markers=new Set(db.prepare('SELECT fingerprint FROM forgotten_session').all().map(r=>r.fingerprint));
    const finger=markers.size?sessionFingerprinter(db):null;
    const sourceRow=db.prepare('SELECT active_profile,status FROM index_source WHERE provider=? AND configured_profile=? AND enabled=1');
    const statement=db.prepare(currentRows+' AND s.title IS NOT NULL');
    for(const src of new Map(cfg.map(s=>[s.profile,s])).values()){
      const p=sourceRow.get(provider,src.profile);
      if(p)seenSources++;
      if(!p||typeof p.active_profile!=='string'||(p.status!=='ready'&&p.status!=='partial')||
        (provider==='grokbot'?!activeGrokProfile(src,p.active_profile):p.active_profile!==src.profile)){incomplete=true;continue;}
      if(p.status!=='ready')incomplete=true;
      available++;
      for(const r of statement.iterate(provider,src.profile,p.active_profile)){
        if(typeof r.native_id!=='string'||!r.native_id||typeof r.title!=='string'||!r.title.trim()||
          r.title.length>512||/[\p{C}]/u.test(r.title)||finger&&markers.has(finger(provider,p.active_profile,r.native_id)))continue;
        checked++;
        const hit=match(r.title);if(!hit)continue;
        found++;top.push({...hit,nativeId:r.native_id,profile:p.active_profile,title:r.title,at:typeof r.at==='string'?r.at:''});
        top.sort((a,b)=>b.score-a.score||b.at.localeCompare(a.at)||a.profile.localeCompare(b.profile)||a.nativeId.localeCompare(b.nativeId));
        if(top.length>3)top.pop();
      }
    }
  }finally{db.exec('RELEASE steward_topic_read');}
  if(!available)return no(seenSources?name+' 已接入，但当前来源不可用或账户无法核实；没有使用旧缓存作答。可在 O 刷新会话目录后重试。':
    name+' 已接入，但还没有可用的本机索引。可在 O 刷新会话目录后重试。');
  const scope='范围：'+name+' 最近一次索引中的 '+checked+' 个有效会话标题；未搜索正文。'+(incomplete?'此次索引不完整。':'');
  if(!top.length)return no('在 '+name+' 的已索引标题中，未找到与「'+topic+'」相符的会话。仅在正文中提到该主题的会话无法据此排除。\n'+scope);
  const lines=top.map((h,i)=>['①','②','③'][i]+' '+h.title+'\n'+(h.partial?'主题线索（仅部分匹配）':'标题依据')+'：「'+h.term+'」'+(h.at?' · 最后活动 '+h.at.slice(0,10)+'（UTC）':''));
  return {reply:'在 '+name+' 找到 '+found+' 条与「'+topic+'」有关的标题线索'+(found>top.length?'，列出最相关的 '+top.length+' 条':'')+'：\n'+lines.join('\n\n')+'\n'+scope,
    links:top.map(h=>({title:h.title,ref:{provider,profile:h.profile,nativeId:h.nativeId} satisfies SessionRef}))};
}

/** Opt-in supplement to the title-only route. Never pass returned text to a provider.
 * The live main-process grant must identify the same source/root, not just an enabled tool.
 * No SQLite transaction is held across a yield or native filesystem access. */
export async function searchStewardSessionTopicExtended(db:DatabaseSync,sources:readonly SourceConfig[],
  query:{provider:Provider;topic:string},canRead:()=>boolean):Promise<LookupEvidence>{
  const {provider}=query,topic=typeof query.topic==='string'?query.topic.trim():'';
  const sourceList=sources.filter(s=>s.provider===provider);
  const titlesOnly=()=>searchStewardSessionTopic(db,sources,query);
  const permitted=()=>{try{return canRead()===true;}catch{return false;}};
  if(provider!=='antigravity'||sourceList.length!==1||!validTopic(topic)||!permitted())return titlesOnly();
  const source=sourceList[0],scope=db.prepare('SELECT active_profile,status FROM index_source WHERE provider=? AND configured_profile=? AND enabled=1')
    .get(provider,source.profile);
  if(!scope||scope.active_profile!==source.profile||(scope.status!=='ready'&&scope.status!=='partial'))return titlesOnly();
  // Sources can be revoked, refreshed, or forgotten while the scanner yields. In that
  // case stop before another directory, and never release a mixed-generation result.
  const version=db.prepare('SELECT total_changes() AS writes, data_version AS version FROM pragma_data_version');
  const stamp=()=>{const row=version.get()!;return row.writes+':'+row.version;},before=stamp();
  const allows=()=>permitted()&&stamp()===before;
  const changed=()=>no('查询期间索引或反重力授权已变化，没有展示旧的会话结果。可以用原问题重查。');
  type Row={nativeId:string;title:string;profile:string;at:string};
  type Evidence=Row&{score:number;titleTerm?:string;titlePartial?:boolean;previewTerm?:string;files:string[]};
  const match=matcher(topic),rows:Row[]=[],found=new Map<string,Evidence>();
  let inScope=0;
  const tombstones=new Set(db.prepare('SELECT fingerprint FROM forgotten_session').all().map(r=>r.fingerprint)),
    finger=tombstones.size?sessionFingerprinter(db):null;
  for(const r of db.prepare(currentRows+' ORDER BY at DESC,s.native_id').iterate(provider,source.profile,source.profile)){
    const id=conversationId(r.native_id);
    if(!id||r.native_id!==id||finger&&tombstones.has(finger(provider,source.profile,id)))continue;
    const title=r.title??'';
    if(typeof title!=='string'||title.length>512||/[\p{C}]/u.test(title))continue;
    const row={nativeId:id,profile:source.profile,title,at:typeof r.at==='string'?r.at:''};
    inScope++;if(rows.length<512)rows.push(row);
    const hit=match(title);if(hit)found.set(id,{...row,titleTerm:hit.term,titlePartial:hit.partial,score:hit.score,files:[]});
  }
  if(!allows())return changed();
  const meta=await scanAntigravityTopicMetadata(source,rows,match,allows);
  if(!allows())return changed();
  const scanned=new Map(rows.map(row=>[row.nativeId,row]));
  for(const h of meta.matches){
    const r=scanned.get(h.nativeId);
    if(!r||h.profile!==r.profile||h.title!==r.title)continue;
    const old=found.get(r.nativeId);
    found.set(r.nativeId,{...r,...old,score:Math.max(old?.score??0,h.score)+(old?8:0),
      previewTerm:h.previewTerm,files:h.nameHits});
  }
  const partial=scope.status==='partial'||inScope>rows.length||meta.partial;
  const range='范围：'+inScope+' 条已索引会话，检查了 '+meta.previews+' 条预览、'+meta.names+' 个产物文件名；未读聊天正文和产物内容。'+
    (partial?'仅报告实际查到的范围，部分索引或目录未覆盖。':'');
  if(!found.size)return no('在反重力已检查的标题、预览和产物文件名中，没有找到「'+topic+'」的匹配依据。\n'+range);
  const top=[...found.values()].sort((a,b)=>b.score-a.score||b.at.localeCompare(a.at)||a.nativeId.localeCompare(b.nativeId)).slice(0,3);
  const links=top.map(h=>({title:h.title||untitled(h.nativeId),ref:{provider,profile:h.profile,nativeId:h.nativeId}}));
  if(!topicLinksVisible(db,sources,links)||!allows())return changed();
  const sections=top.map((h,i)=>{
    const evidence:string[]=[];
    if(h.titleTerm)evidence.push((h.titlePartial?'标题主题线索':'标题命中')+'：「'+h.titleTerm+'」');
    if(h.files.length){const scratch=h.files.every(s=>s.split('/').slice(0,-1).some(p=>/^(?:scratch|tests?|demos?|examples?|fixtures?)$|(?:^|[_ -])tests?(?:$|[_ -])/iu.test(p)));
      evidence.push((scratch?'测试或草稿目录中的文件名':'产物文件名')+'：'+h.files.join('、'));}
    if(h.previewTerm)evidence.push('会话预览提到：「'+h.previewTerm+'」'+(!h.files.length&&!h.titleTerm?'（提及不等于已完成）':''));
    return ['①','②','③'][i]+' '+links[i].title+'\n会话 ID：'+h.nativeId+'\n'+evidence.join('\n');
  });
  return {reply:'在反重力找到 '+found.size+' 条与「'+topic+'」有关的会话线索'+
    (found.size>top.length?'，先列证据最强的 '+top.length+' 条':'')+'：\n'+sections.join('\n\n')+'\n'+range,links};
}

/** Re-check the exact stored references before showing a historical local topic
 * answer. This isn't a new search and must not select a substitute session
 * (even if it now has the same name). Read only; fail closed on every mismatch. */
export function topicLinksVisible(db:DatabaseSync,sources:readonly SourceConfig[],links:readonly {title:string;ref:SessionRef}[]):boolean{
  if(!Array.isArray(links)||links.length<1||links.length>3)return false;
  try{
    db.exec('SAVEPOINT steward_topic_recheck');
    try{
      const find=db.prepare(`SELECT s.title,s.configured_profile FROM session_directory s JOIN index_source p ON
        p.provider=s.origin AND p.configured_profile=s.configured_profile AND p.enabled=1 AND p.active_profile=s.profile
        AND p.status IN ('ready','partial') AND p.last_scan=s.last_seen
        WHERE s.origin=? AND s.profile=? AND s.native_id=? AND s.archived=0`);
      const forgotten=db.prepare('SELECT 1 FROM forgotten_session WHERE fingerprint=?'),finger=sessionFingerprinter(db);
      return links.every(link=>{
        if(!link||typeof link.title!=='string'||!link.ref||!PROVIDERS.includes(link.ref.provider)||
          typeof link.ref.profile!=='string'||typeof link.ref.nativeId!=='string')return false;
        const {provider,profile,nativeId}=link.ref,r=find.get(provider,profile,nativeId);
        if(!r||link.title!==(r.title===null||r.title===''?untitled(nativeId):r.title)||
          forgotten.get(finger(provider,profile,nativeId)))return false;
        const src=sources.find(s=>s.provider===provider&&s.profile===r.configured_profile);
        return !!src&&(provider==='grokbot'?activeGrokProfile(src,profile):profile===src.profile);
      });
    }finally{db.exec('RELEASE steward_topic_recheck');}
  }catch{return false;}
}
