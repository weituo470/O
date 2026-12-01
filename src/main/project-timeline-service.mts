import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {PROVIDER_NAMES,metadataOnly,type FlowSnapshot,type SessionRef,type StewardMessage} from '../shared/desktop.js';
import {sourceConsentGenerationKey} from './sources/permissions.mjs';
import {buildEvidenceExport,timelineAnswer} from '../shared/evidence-export.js';
import {sessionFingerprinter} from './items/tombstones.mjs';
import type {ProjectHistoryStatus,ProjectTimelineView,ProjectTimelineClaim,TimelineCommand} from '../shared/project-timeline.js';
import {ProjectTimeline,type TimelineClaim} from './project-timeline.mjs';
import {WorkspaceTimeline} from './project-timeline-workspace.mjs';
import {RegistryTimeline,type RegistryRead} from './project-timeline-registry.mjs';
import type {StewardLearning} from './steward-learning.mjs';
import type {Portfolio} from './steward-portfolio.mjs';
import type {SourceConfig} from './sources/contracts.mjs';

const normalize=(v:string)=>v.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
const key=(v:string)=>createHash('sha256').update(v).digest('hex');
export function projectTimelineScope(term:string,snap:FlowSnapshot,map:Portfolio){
  const name=normalize(term),hits=map.projects.filter(p=>normalize(p.name)===name);
  if(hits.length>1)return null; // Never share corrections between homonyms or roots.
  const row=hits[0],itemId=row?.id.startsWith('item:')?row.id.slice(5):null;
  const sessions=new Map<string,SessionRef>();
  for(const lane of snap.lanes)for(const p of lane.projects){
    if(!row||!(itemId?p.itemId===itemId:(p.canonicalId??p.id)===row.id))continue;
    for(const s of p.sessions)if(!s.stale&&!s.archived&&['bound','cwd'].includes(s.reason))
      sessions.set(JSON.stringify([s.provider,s.profile,s.nativeId]),{provider:s.provider,profile:s.profile,nativeId:s.nativeId});
  }
  return {name:row?.name??term,key:key(row?.id??'subject:'+name),itemId,sessions:[...sessions.values()]};
}
export type TimelineScope=NonNullable<ReturnType<typeof projectTimelineScope>>;
const claim=(c:TimelineClaim):ProjectTimelineClaim=>({id:c.id,facet:c.facet,value:c.value,relation:c.relation,effectiveAt:c.effectiveAt,recordedAt:c.recordedAt,state:c.state,
  evidence:{kind:c.evidence.kind,label:c.evidence.label,quote:c.evidence.quote,anchor:c.evidence.anchor}});

/** Chat rows carry only a pointer. No old answer blob or private passage is sent
 * back to a model or used as a cache after a correction or a permission change. */
export class StewardTimeline {
  readonly ledger:ProjectTimeline;
  private coverage=new Map<string,ProjectHistoryStatus>();
  private coverageGrants=new Map<string,string>();
  private jobs=new Map<string,Promise<ProjectHistoryStatus>>();
  private works:WorkspaceTimeline;
  private registry:RegistryTimeline;
  constructor(private db:DatabaseSync,private workspace:DatabaseSync,private sources:()=>readonly SourceConfig[],private learning:()=>StewardLearning,registryRead?:RegistryRead,options:{readonlyWorkspace?:true}={}){
    this.works=new WorkspaceTimeline(workspace,sources,options.readonlyWorkspace);
    this.registry=new RegistryTimeline(db,registryRead);
    this.ledger=new ProjectTimeline(db,e=>e.kind==='user'||(!(e.kind==='session'&&this.forgotten(e.ref))&&
      (e.generation.startsWith('history:')?learning().projectHistoryVisible(e):e.generation.startsWith('registry:')?this.registry.visible(e):this.works.visible(e))));
    db.exec('CREATE TABLE IF NOT EXISTS steward_timeline_answer(message_id INTEGER PRIMARY KEY REFERENCES steward_message(id) ON DELETE CASCADE, project_key TEXT NOT NULL, title TEXT NOT NULL) STRICT');
    db.exec('CREATE TABLE IF NOT EXISTS steward_timeline_links(message_id INTEGER PRIMARY KEY REFERENCES steward_timeline_answer(message_id) ON DELETE CASCADE, stamp TEXT NOT NULL) STRICT');
  }
  private forgotten(ref:SessionRef){
    return !!this.workspace.prepare('SELECT 1 FROM forgotten_session WHERE fingerprint=?').get(sessionFingerprinter(this.workspace)(ref.provider,ref.profile,ref.nativeId));
  }
  private linkStamp(id:number){
    const target=this.db.prepare('SELECT target FROM steward_message WHERE id=?').get(id)?.target;
    if(typeof target!=='string')return null;
    const raw:unknown=JSON.parse(target),links=(Array.isArray(raw)?raw:[raw]) as {ref:SessionRef;title:string}[];
    const parts:string[]=[];
    for(const l of links){
      const ref=l.ref,live=this.workspace.prepare(`SELECT s.configured_profile FROM session_directory s JOIN index_source p ON p.provider=s.origin AND p.configured_profile=s.configured_profile
        WHERE s.origin=? AND s.profile=? AND s.native_id=? AND s.archived=0 AND p.enabled=1 AND p.active_profile=s.profile AND p.last_scan=s.last_seen AND p.status IN ('ready','partial')`).get(ref.provider,ref.profile,ref.nativeId);
      const src=live&&this.sources().find(s=>s.provider===ref.provider&&s.profile===live.configured_profile);
      if(!src||this.forgotten(ref))return null;
      const gen=this.workspace.prepare('SELECT value FROM workspace_meta WHERE key=?').get(sourceConsentGenerationKey(ref.provider));
      parts.push(JSON.stringify([ref,src.root,gen?.value??null]));
    }
    return key(JSON.stringify(parts));
  }
  allowLinks(id:number){
    if(!this.db.prepare('SELECT 1 FROM steward_timeline_answer WHERE message_id=?').get(id))return true;
    const stamp=this.db.prepare('SELECT stamp FROM steward_timeline_links WHERE message_id=?').get(id)?.stamp;
    return typeof stamp==='string'&&this.linkStamp(id)===stamp;
  }
  attach(queued:number,scope:TimelineScope){
    const row=this.db.prepare("SELECT id FROM steward_message WHERE id>? AND role='assistant' ORDER BY id LIMIT 1").get(queued);
    if(!row)throw Error('没有可关联的总管回复。');
    this.db.prepare('INSERT OR IGNORE INTO steward_timeline_answer VALUES(?,?,?)').run(row.id,scope.key,scope.name);
    const stamp=this.linkStamp(Number(row.id));
    if(stamp)this.db.prepare('INSERT OR IGNORE INTO steward_timeline_links VALUES(?,?)').run(row.id,stamp);
  }
  scopeFor(messageId:number){
    const r=this.db.prepare("SELECT project_key,title FROM steward_timeline_answer WHERE message_id=?").get(messageId);
    if(!r)throw Error('请从项目记忆卡操作。');return {key:String(r.project_key),name:String(r.title)};
  }
  exportAnswer(messageId:number,scope:TimelineScope,exportedAt:number){
    const bound=this.scopeFor(messageId);
    if(bound.key!==scope.key||bound.name!==scope.name)throw Error('项目身份已变化，请重新打开项目记忆卡。');
    const prior=this.db.prepare('SELECT role,text FROM steward_message WHERE id<? ORDER BY id DESC LIMIT 1').get(messageId);
    return buildEvidenceExport(this.view(scope.key,bound.name),{question:prior?.role==='user'?String(prior.text):undefined,exportedAt});
  }
  private linkLabels(messageId:number,projectKey:string,title:string){
    const row=this.db.prepare('SELECT target FROM steward_message WHERE id=?').get(messageId),raw=row?.target;
    if(typeof raw!=='string')return [];
    const value=JSON.parse(raw),links=(Array.isArray(value)?value:[value]) as {ref:SessionRef;title:string}[];
    return links.map(l=>{
      const r=l.ref,bound=this.workspace.prepare('SELECT item_id FROM work_item_session WHERE origin=? AND profile=? AND native_id=?')
        .all(r.provider,r.profile,r.nativeId).some(i=>key('item:'+i.item_id)===projectKey);
      return PROVIDER_NAMES[r.provider]+' · '+l.title+'（'+(bound?'已绑定项目':normalize(l.title).includes(normalize(title))?'名称线索关联':'相关检索线索')+'）';
    });
  }
  explicitOwner(scope:TimelineScope){
    const o=this.ledger.view(scope.key).owner;return o?.evidence.kind==='workspace'?this.works.refFor(o.evidence):null;
  }
  watched(){
    return this.db.prepare('SELECT project_key,title FROM steward_timeline_answer GROUP BY project_key,title ORDER BY MAX(message_id) DESC LIMIT 6').all()
      .map(r=>({key:String(r.project_key),name:String(r.title)}));
  }
  protectedKeys(){return new Set(this.db.prepare('SELECT DISTINCT project_key FROM steward_timeline_answer').all().map(r=>String(r.project_key)));}
  protectedNames(){return new Set(this.db.prepare('SELECT DISTINCT title FROM steward_timeline_answer').all().map(r=>normalize(String(r.title))));}
  redactPortfolio(map:Portfolio):Portfolio{
    const guarded=this.protectedKeys();
    return {...map,projects:map.projects.map(p=>guarded.has(key(p.id))?{...p,progress:'',
      facts:p.facts.filter(f=>f.facet!=='progress'),localEvidence:[{source:'项目记忆',text:'负责人和进展请查看可纠错的项目记忆卡。'}]}:p)};
  }
  hasItem(id:string){return !!this.db.prepare('SELECT 1 FROM steward_timeline_answer WHERE project_key=? LIMIT 1').get(key('item:'+id));}
  followup(){
    const r=this.db.prepare('SELECT title FROM steward_timeline_answer WHERE message_id=(SELECT MAX(id) FROM steward_message)').get();return r?String(r.title):null;
  }
  redactSnapshot(snap:FlowSnapshot){
    const keys=this.protectedKeys();if(!keys.size)return snap;
    return {...snap,lanes:snap.lanes.map(l=>({...l,projects:l.projects.map(p=>keys.has(key(p.itemId?'item:'+p.itemId:p.canonicalId??p.id))?{...p,progress:'',takeover:null}:p)}))};
  }
  async refresh(scope:TimelineScope,limit:number){
    if(scope.itemId)this.works.sync(scope.itemId,scope.key,this.ledger);
    this.registry.sync(scope.name,scope.key,this.ledger);
    const active=this.jobs.get(scope.key);if(active)return active;
    const pending=this.learning().rebuildProjectHistory(scope.name,scope.sessions,c=>{
      return this.ledger.ingest({...c,project:scope.key,mode:'candidate'});
    },limit);
    this.jobs.set(scope.key,pending);
    try{const status=await pending;this.coverage.set(scope.key,status);this.coverageGrants.set(scope.key,this.grants());return status;}finally{this.jobs.delete(scope.key);}
  }
  private grants(){
    // Account rotation/disable/unavailability can precede grant-row cleanup. Don't export an old cohort
    // in the meantime. Only the opaque signature is held in process; account and directory never leave it.
    const accounts=this.sources().map(s=>[s.provider,s.profile,s.root,
      this.workspace.prepare('SELECT active_profile,status,enabled FROM index_source WHERE provider=? AND configured_profile=?').get(s.provider,s.profile)??null,
      this.workspace.prepare('SELECT value FROM workspace_meta WHERE key=?').get(sourceConsentGenerationKey(s.provider))?.value??null]);
    return key(JSON.stringify([this.db.prepare("SELECT key FROM steward_learn_grant ORDER BY key").all(),accounts]));
  }
  view(k:string,title:string):ProjectTimelineView {
    const s=this.ledger.view(k),cov=this.coverage.get(k);
    const unknown=s.history.filter(c=>c.effectiveAt===null&&c.relation!=='previous');
    const live=cov?this.learning().status():null,permitted=live?.permitted??[];
    const valid=cov&&live?.enabled===cov.enabled&&this.coverageGrants.get(k)===this.grants(),configured=this.sources();
    return {project:title,owner:s.owner&&claim(s.owner),previousOwners:s.previousOwners.map(claim),progress:s.progress&&claim(s.progress),
      undated:unknown.map(claim),candidates:s.candidates.map(claim),conflicts:s.conflicts.map(claim),...(cov?{reconstruction:{...(valid?cov:{enabled:live?.enabled??false,eligible:0,complete:0,partial:0,pending:0,scanned:0,claims:0}),
        permittedSources:configured.filter(s=>permitted.includes(s.provider)).map(s=>PROVIDER_NAMES[s.provider]),
        availableSources:configured.filter(s=>!metadataOnly(s.provider)).length,
        ungrantedBodySources:configured.filter(s=>!metadataOnly(s.provider)&&!permitted.includes(s.provider)).map(s=>PROVIDER_NAMES[s.provider]),
        metadataOnlySources:configured.filter(s=>metadataOnly(s.provider)).map(s=>PROVIDER_NAMES[s.provider])}}:{})};
  }
  annotate(messages:StewardMessage[]):StewardMessage[] {
    const views=new Map<string,ProjectTimelineView>();
    return messages.map(m=>{
      if(m.role!=='assistant')return m;
      const r=this.db.prepare('SELECT project_key,title FROM steward_timeline_answer WHERE message_id=?').get(m.id);
      if(!r)return m;
      const k=String(r.project_key),v=views.get(k)??this.view(k,String(r.title));views.set(k,v);
      const line=timelineAnswer(v);
      const historical=v.candidates.length?'\n旧记录中有 '+v.candidates.length+' 条待核实线索，点下方候选可对照原话、确认或纠错。':'';
      const linksOkay=(m.suggestion||m.suggestions)&&this.allowLinks(m.id);
      const clues=linksOkay?this.linkLabels(m.id,k,String(r.title)):[];
      return {...m,...(!linksOkay?{suggestion:undefined,suggestions:undefined}:{}),text:m.text+'\n'+line+historical+
        (clues.length?'\n相关会话（仅供定位，不代表接手）：'+clues.join('；'):''),timeline:v};
    });
  }
  sourceFor(scope:TimelineScope,id:number){
    const v=this.view(scope.key,scope.name);
    if(![v.owner,v.progress,...v.previousOwners,...v.candidates,...v.conflicts,...(v.undated??[])].some(c=>c?.id===id))return null;
    const e=this.ledger.evidence(id);return e?.kind==='session'?e.ref:null;
  }
  change(cmd:Extract<TimelineCommand,{op:'timeline-edit'|'timeline-declare'}>,scope:TimelineScope){
    if(cmd.op==='timeline-declare'){
      const v=this.ledger.view(scope.key);if(v[cmd.facet]||v.conflicts.some(c=>c.facet===cmd.facet))throw Error('结论已变化。请在最新的结论上纠错。');
      this.ledger.declare({project:scope.key,facet:cmd.facet,value:cmd.value});return;
    }
    const v=this.view(scope.key,scope.name);
    if(![v.owner,v.progress,...v.previousOwners,...v.candidates,...v.conflicts,...(v.undated??[])].some(c=>c?.id===cmd.claimId))
      throw Error('这条依据已过期或不属于当前项目。');
    this.ledger.review({id:cmd.claimId,action:cmd.action,...('value'in cmd?{value:cmd.value}:{}),...('effectiveAt'in cmd?{effectiveAt:cmd.effectiveAt}:{})});
  }
}
