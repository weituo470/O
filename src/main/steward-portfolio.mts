import {PROVIDER_NAMES} from '../shared/desktop.js';
import { TRACK_NAMES, type FlowLaneId, type FlowSnapshot, type Provider } from '../shared/desktop.js';

type Memory = {project:string;facet:string;text:string;status?:string;kind?:string};
export type PortfolioProject = {id:string;name:string;kind:'confirmed'|'observed'|'remembered'|'registered';intent:string;progress:string;localEvidence?:{source:string;text:string}[];
  tracks:FlowLaneId[];sessions:number;providers:Provider[];facts:{facet:string;text:string}[]};
export type Portfolio = {projects:PortfolioProject[];unassignedSessions:number;totalSessions:number};
const norm=(s:string)=>s.normalize('NFKC').trim().toLowerCase();
const kindLabel={confirmed:'已建档',observed:'目录线索',remembered:'已确认口述',registered:'项目登记表'};
const tool=PROVIDER_NAMES;
const label:Record<string,string>={background:'背景',preference:'偏好',goal:'目标',motivation:'动机',shortGoal:'短期目标',longGoal:'长期目标',progress:'进展',decision:'取舍',requirement:'产品要求',constraint:'约束'};
const newProject=(id:string,name:string,kind:PortfolioProject['kind']):PortfolioProject=>({id,name,kind,intent:'',progress:'',tracks:[],sessions:0,providers:[],facts:[]});

/** Only the supplied, already-authorised index projection and user-confirmed statements are input. */
export function buildPortfolio(snapshot:FlowSnapshot,facts:readonly Memory[]=[],includeRegistry?:(map:Portfolio)=>Portfolio):Portfolio{
  const groups=new Map<string,PortfolioProject>(), allSessions=new Set<string>(), unattached=new Set<string>(), attached=new Set<string>();
  const counts=new Map<string,Set<string>>();
  for(const lane of snapshot.lanes)for(const p of lane.projects){
    const visible=p.sessions.filter(s=>!s.archived&&!s.stale);
    const id=p.itemId?'item:'+p.itemId:p.id.startsWith('workspace:')?p.id.replace(/:view:(life|software|metacognition|unassigned)$/u,''):null;
    if(!p.itemId&&!visible.length)continue;
    const row=id?(groups.get(id)??newProject(id,p.name,p.itemId?'confirmed':'observed')):null;
    if(row&&id){
      if(!row.tracks.includes(lane.id))row.tracks.push(lane.id);
      if(p.itemId){row.intent=p.intent.trim();row.progress=p.progress.trim();}
      groups.set(id,row);
    }
    for(const s of visible){
      const key=JSON.stringify([s.provider,s.profile,s.nativeId]);
      allSessions.add(key);
      if(row&&id){
        const seen=counts.get(id)??new Set<string>();seen.add(key);counts.set(id,seen);
        row.sessions=seen.size;attached.add(key);
        if(!row.providers.includes(s.provider))row.providers.push(s.provider);
      }else unattached.add(key);
    }
  }
  if(includeRegistry){for(const p of includeRegistry({projects:[...groups.values()],totalSessions:allSessions.size,unassignedSessions:0}).projects)groups.set(p.id,p);}
  const names=new Map<string,PortfolioProject[]>();
  for(const p of groups.values()){
    const key=norm(p.name);names.set(key,[...(names.get(key)??[]),p]);
  }
  for(const fact of facts){
    if(!fact.project.trim()||!fact.text.trim()||(fact.status&&fact.status!=='confirmed')||(fact.kind&&fact.kind!=='project'))continue;
    const key=norm(fact.project),matched=names.get(key);
    // With more than one namesake the spoken fact remains a distinct dossier. Never assign it to a random folder.
    const row=matched?.length===1?matched[0]:groups.get('memory:'+key)??newProject('memory:'+key,fact.project.trim(),'remembered');
    if(!row.facts.some(f=>f.facet===fact.facet&&f.text===fact.text))row.facts.push({facet:fact.facet,text:fact.text});
    groups.set(row.id,row);
  }
  const order={confirmed:0,remembered:1,registered:2,observed:3};
  return {projects:[...groups.values()].sort((a,b)=>order[a.kind]-order[b.kind]||a.name.localeCompare(b.name,'zh-CN')||a.id.localeCompare(b.id)),
    totalSessions:allSessions.size,unassignedSessions:[...unattached].filter(s=>!attached.has(s)).length};
}

const clean=(q:string)=>norm(q).replace(/[。？！!?]+$/u,'').trim();
const inventory=/(?:我(?:都)?有(?:哪些|什么|多少|几个)项目|(?:我的|我做的|我手上的|我所有的|我正在做的)?项目(?:都)?有哪些|(?:项目(?:清单|地图|总览|一览)|(?:全部|所有)项目)(?:$|第)|^(?:我的项目|(?:列出|看看|展示|列一下)(?:我(?:的|手上(?:的)?|做过的))?(?:全部|所有)?项目)$|(?:列出|列一下|展示|看看)(?:我的)?(?:全部|所有)项目)/u;
const coverage=/(?:项目(?:地图)?(?:的)?(?:覆盖|缺口)|(?:覆盖|掌握|了解)了?(?:我)?(?:的)?(?:多少|几个)项目|哪些项目.{0,10}(?:不了解|没(?:有)?(?:动机|目标|进展)|缺少)|(?:对我的项目|对我所有项目).{0,5}了解多少)/u;
const detail=/(?:为什么(?:要|想)?(?:做|开发|启动|建立)|为何(?:要)?(?:做|开发)|(?:动机|目的|目标)(?:分别)?(?:是什么|有哪些|是什么样的|如何|呢|$)|(?:短期|长期)和(?:短期|长期)目标|(?:进度|进展)(?:到哪里|到哪|怎么样|是什么|如何|怎样|呢|$)|(?:进展|推进|做到|做到哪|进展到|现在到)(?:哪[里儿步]?|什么阶段)|(?:用过|涉及|用了)(?:哪些|什么)工具|(?:情况|档案|资料)(?:如何|怎样|是什么|$)|项目(?:动机|进展)$)/u;
const pageOf=(q:string)=>/第\s*([0-9]+)\s*页$/u.exec(q);
const selectNumber=(q:string)=>/^(?:查看|查|打开)?(?:我的)?项目\s*(?:编号|第|#)\s*([0-9]+)\s*(?:项|个)?(?:的(?:目标|进度|进展|动机))?$/u.exec(q);
export function portfolioIntent(question:string):boolean{
  const q=clean(question);
  return coverage.test(q)||inventory.test(q)||detail.test(q)||!!selectNumber(q)||!!(pageOf(q)&&/项目/u.test(q));
}
const size=12;
const printable=(v:string,n:number)=>v.length>n?v.slice(0,n-1)+'…':v;
function dossier(p:PortfolioProject){
  const evidence=p.facts.slice(0,8).map(f=>(label[f.facet]??'说明')+'（你确认的记忆）：'+printable(f.text,220));
  const why=p.intent||p.facts.some(f=>['motivation','goal','shortGoal','longGoal'].includes(f.facet));
  const how=p.progress||p.facts.some(f=>f.facet==='progress');
  return ['「'+p.name+'」 · '+kindLabel[p.kind],p.intent&&'目标与动机（项目档案）：'+printable(p.intent,380),
    p.progress&&'进展（项目档案）：'+printable(p.progress,380),...evidence,
    ...(p.localEvidence??[]).map(h=>h.source+'（文件记录，非本人口述）：'+h.text),
    p.facts.length>8?'另有 '+(p.facts.length-8)+' 条已确认说明可在「记忆」查看。':'',
    !why&&'为什么做：尚未确认。',!how&&'当前进展：尚未确认，不能从最近一次聊天推断。',
    p.tracks.some(t=>t!=='unassigned')?'主线：'+p.tracks.filter(t=>t!=='unassigned').map(t=>TRACK_NAMES[t]).join('、'):'',
    '当前可见会话：'+p.sessions+(p.providers.length?'（'+p.providers.map(v=>tool[v]).join('、')+'）':'')+'。'].filter(Boolean).join('\n');
}
function nameMatch(q:string,name:string){const n=norm(name);if(!n)return false;let at=-1;
  while((at=q.indexOf(n,at+1))>=0){if(!(/[a-z0-9]/u.test(n[0])&&/[a-z0-9]/u.test(q[at-1]??''))&&!(/[a-z0-9]/u.test(n.at(-1)!)&&/[a-z0-9]/u.test(q[at+n.length]??'')))return true;}return false;}
export function portfolioReply(question:string,map:Portfolio):string|null{
  const q=clean(question),ps=map.projects;
  if(!portfolioIntent(q))return null;
  const ordinal=selectNumber(q);
  if(ordinal){const p=ps[Number(ordinal[1])-1];return p?dossier(p):'当前项目地图没有这个编号。问「我的项目有哪些」查看本机清单。';}
  const summary='本机项目地图：'+ps.filter(p=>p.kind==='confirmed').length+' 项已建档，'+ps.filter(p=>p.kind==='registered').length+' 项来自项目登记表，'+ps.filter(p=>p.kind==='remembered').length+' 项来自已确认口述，'+ps.filter(p=>p.kind==='observed').length+' 个目录线索待核实。';
  const scope='范围仅限已接入来源的可见索引和你确认的记录。'+map.totalSessions+' 条可见会话中，有 '+map.unassignedSessions+' 条未能归到项目，不计作项目。';
  if(coverage.test(q)){const why=ps.filter(p=>p.intent||p.facts.some(f=>['motivation','goal','shortGoal','longGoal'].includes(f.facet))).length;
    const progress=ps.filter(p=>p.progress||p.facts.some(f=>f.facet==='progress')).length;
    return summary+'\n'+scope+'\n有动机或目标记录：'+why+'/'+ps.length+'；有确认进展：'+progress+'/'+ps.length+'。目录和标题不能证明你的动机；没接入的项目不在统计里。';}
  if(inventory.test(q)||pageOf(q)){
    const pages=Math.max(1,Math.ceil(ps.length/size));const page=Number(pageOf(q)?.[1]??1);
    if(!Number.isSafeInteger(page)||page<1||page>pages)return '项目地图共有 '+pages+' 页；请问「我的项目第 1 页」到「我的项目第 '+pages+' 页」。';
    const offset=(page-1)*size;
    return [summary,scope,...ps.slice(offset,offset+size).map((p,i)=>(offset+i+1)+'. '+p.name+' · '+kindLabel[p.kind]),
      ps.length?'第 '+page+'/'+pages+' 页。'+(page<pages?'继续问「我的项目第 '+(page+1)+' 页」。':'')+'可问「查看项目编号 1」看依据。':'暂无项目档案或目录线索。'].join('\n');}
  // More context than a list requires a named project. Never answer an unrelated general question from a title alone.
  const matches=ps.filter(p=>nameMatch(q,p.name));
  if(matches.length===1)return dossier(matches[0]);
  if(matches.length>1)return '匹配到多个项目，不能确定你指哪一个：\n'+matches.slice(0,12).map(p=>'项目编号 '+(ps.indexOf(p)+1)+' · '+p.name+'（'+kindLabel[p.kind]+'）').join('\n')+'\n请按编号查看，以免混用依据。';
  return null;
}
