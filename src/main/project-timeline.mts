import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { PROVIDERS, type SessionRef } from '../shared/desktop.js';

export type TimelineFacet = 'owner' | 'progress';
export type TimelineRelation = 'previous' | 'current' | 'unspecified';
// SQLite can commit several transitions within one clock millisecond. Only the SAME
// authoritative stream may use its own event ordinal to resolve that true tie.
type Sequence={stream:string;order:number};
type Citation = { label: string; quote: string; anchor: string; sequence?:Sequence };
export type TimelineSourceEvidence =
  | (Citation & { kind: 'session'; ref: SessionRef; generation: string })
  | (Citation & { kind: 'workspace'; generation: string });
export type TimelineEvidence = TimelineSourceEvidence | (Citation & { kind: 'user' });
export type TimelineClaim = {
  id:number; project:string; facet:TimelineFacet; value:string; relation:TimelineRelation;
  effectiveAt:number|null; recordedAt:number; state:'accepted'|'candidate'; evidence:TimelineEvidence;
};
export type TimelineObservation = {
  project:string; facet:TimelineFacet; value:string; effectiveAt:number|null; evidence:TimelineSourceEvidence;
  relation?:TimelineRelation; mode?:'candidate'|'recorded';
};
export type TimelineReview = {
  id:number; action:'confirm'|'correct'|'reject'|'transition'; value?:string; effectiveAt?:number|null; note?:string;
};
export type TimelineProjection = {
  project:string; owner:TimelineClaim|null; previousOwners:TimelineClaim[];
  progress:TimelineClaim|null; candidates:TimelineClaim[]; conflicts:TimelineClaim[]; history:TimelineClaim[];
};
type Stored = {
  id:number; project:string; facet:TimelineFacet; value:string; relation:TimelineRelation;
  effective_at:number|null; recorded_at:number; status:'accepted'|'candidate'|'replaced'|'rejected';
  evidence_json:string; origin_key:string; fact_key:string;
  withdrawn_known:number; vetoed:number;
};
const rowQuery=`SELECT c.*, (o.key IS NOT NULL OR f.key IS NOT NULL) AS vetoed
  FROM project_timeline_claim c LEFT JOIN project_timeline_veto o ON o.key=c.origin_key
  LEFT JOIN project_timeline_veto f ON f.key=c.fact_key`;
function bounded(text:unknown,max:number):string {
  if(typeof text!=='string' || !text.trim() || text.trim().length>max || text.includes('\u0000'))
    throw new Error('项目记忆的文字或依据无效');
  return text.trim();
}
function when(value:unknown):number|null {
  if(value===null)return null;
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>8.64e15)throw new Error('项目记忆的时间无效');
  return value;
}
function facet(value:TimelineFacet) {
  if(value!=='owner'&&value!=='progress')throw new Error('未知项目记忆维度');
  return value;
}
function rel(value:TimelineRelation='unspecified') {
  if(!['previous','current','unspecified'].includes(value))throw new Error('未知时间关系');
  return value;
}
function normalized(s:string) {return s.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();}
function hash(...s:unknown[]):string {return createHash('sha256').update(JSON.stringify(s)).digest('hex');}
function external(e:TimelineSourceEvidence):TimelineSourceEvidence {
  const base={label:bounded(e.label,300),quote:bounded(e.quote,2000),anchor:bounded(e.anchor,512),generation:bounded(e.generation,300)};
  if(e.kind==='session'&&PROVIDERS.includes(e.ref?.provider))return {...base,kind:'session',ref:{
    provider:e.ref.provider,profile:bounded(e.ref.profile,512),nativeId:bounded(e.ref.nativeId,512)}};
  if(e.kind==='workspace'){
    const seq=e.sequence;
    if(seq&&(!Number.isSafeInteger(seq.order)||seq.order<1))throw new Error('无效的事件序号');
    return {...base,kind:'workspace',...(seq?{sequence:{stream:bounded(seq.stream,200),order:seq.order}}:{})};
  }
  throw new Error('证据必须来自已接入的来源');
}

// These are *events*, not an LLM summary cache. In particular, import time does not determine
// which owner is current. A correction amends an event; a real handoff adds a distinct event.
export class ProjectTimeline {
  private clock:()=>number;
  constructor(private db:DatabaseSync, private visible:(e:TimelineEvidence)=>boolean, clock?:()=>number) {
    // SQLite's Win32 wall clock and V8's Date.now can round opposite ways at a
    // millisecond boundary. A committed desktop event must be visible immediately.
    const sqlNow=db.prepare("SELECT cast(round(unixepoch('subsec')*1000) AS INTEGER) AS t");
    this.clock=clock??(()=>Math.max(Date.now(),Number(sqlNow.get()?.t)));
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_timeline_claim (
        id INTEGER PRIMARY KEY, project TEXT NOT NULL, project_key TEXT NOT NULL, facet TEXT NOT NULL,
        value TEXT NOT NULL, relation TEXT NOT NULL, effective_at INTEGER, recorded_at INTEGER NOT NULL,
        status TEXT NOT NULL, evidence_json TEXT NOT NULL, origin_key TEXT NOT NULL, fact_key TEXT NOT NULL,
        import_key TEXT UNIQUE, supersedes INTEGER, withdrawn_known INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_project_timeline_project
        ON project_timeline_claim(project_key,facet,effective_at);
      CREATE TABLE IF NOT EXISTS project_timeline_veto (key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS project_timeline_boundary (
        project_key TEXT NOT NULL,facet TEXT NOT NULL,stream TEXT NOT NULL,ordinal INTEGER NOT NULL,
        effective_at INTEGER NOT NULL,PRIMARY KEY(project_key,facet,stream,ordinal)
      );
      CREATE INDEX IF NOT EXISTS idx_project_timeline_boundary_head
        ON project_timeline_boundary(project_key,facet,effective_at DESC,ordinal DESC);
      CREATE TABLE IF NOT EXISTS project_timeline_decision (
        id INTEGER PRIMARY KEY, claim_id INTEGER NOT NULL, replacement_id INTEGER,
        action TEXT NOT NULL, recorded_at INTEGER NOT NULL
      );
    `);
  }
  private allowed(e:TimelineEvidence) {
    if(e.kind==='user')return true;
    try{return this.visible(e)===true;}catch{return false;}
  }
  private tx<T>(f:()=>T):T {
    this.db.exec('SAVEPOINT project_timeline_write');
    try {const result=f(); this.db.exec('RELEASE project_timeline_write'); return result;}
    catch(error){this.db.exec('ROLLBACK TO project_timeline_write; RELEASE project_timeline_write');throw error;}
  }
  private veto(key:string) {return !!this.db.prepare('SELECT 1 FROM project_timeline_veto WHERE key=?').get(key);}
  private active(r:Stored) {
    return (r.status==='accepted'||r.status==='candidate') &&
      (!r.vetoed||JSON.parse(r.evidence_json).kind==='user');
  }
  private get(id:number):Stored|undefined {
    if(!Number.isSafeInteger(id)||id<=0)return undefined;
    return this.db.prepare(rowQuery+' WHERE c.id=?').get(id) as Stored|undefined;
  }
  private now():number {const t=when(this.clock());if(t===null)throw new Error('无法读取本机时间');return t;}
  private insert(project:string,f:TimelineFacet,value:string,relation:TimelineRelation,t:number|null,
    evidence:TimelineEvidence,state:'accepted'|'candidate',origin:string,fact:string,importKey:string|null,parent:number|null) {
    return Number(this.db.prepare(`INSERT INTO project_timeline_claim
      (project,project_key,facet,value,relation,effective_at,recorded_at,status,evidence_json,origin_key,fact_key,import_key,supersedes)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(project,normalized(project),f,value,relation,t,this.now(),state,JSON.stringify(evidence),
        origin,fact,importKey,parent).lastInsertRowid);
  }
  private factKey(project:string,f:TimelineFacet,v:string,t:number|null,relation:TimelineRelation) {
    return hash('fact',normalized(project),f,normalized(v),t,relation==='previous'?'previous':'as-of');
  }
  ingest(item:TimelineObservation):number|null {
    const p=bounded(item.project,300), f=facet(item.facet), v=bounded(item.value,1500), t=when(item.effectiveAt),
      e=external(item.evidence), role=rel(item.relation);
    if(!this.allowed(e))return null;
    // Workspace anchors must identify the source record as well as its section; titles are mutable.
    const origin=hash('origin',normalized(p),f,e.kind,e.kind==='session'?[e.ref.provider,e.ref.profile,e.ref.nativeId]:null,e.anchor);
    const fact=this.factKey(p,f,v,t,role), key=hash(origin,e.generation);
    return this.tx(()=>{
      if(this.veto(origin)||this.veto(fact))return null;
      const old=this.db.prepare('SELECT id,status FROM project_timeline_claim WHERE import_key=?').get(key);
      if(old)return old.status==='accepted'||old.status==='candidate'?Number(old.id):null;
      // "workspace" also covers the local steward's old chat and registry hints.
      // Their storage location does not make a historical candidate authoritative.
      const state=e.kind==='workspace'&&!/^(?:history|registry):/u.test(e.generation)&&item.mode==='recorded'?'accepted':'candidate';
      return this.insert(p,f,v,role,t,e,state,origin,fact,key,null);
    });
  }
  // A workspace event can unset a field or switch it to an inaccessible account. No
  // value, title, account or original citation needs to be persisted in this boundary.
  boundary(project:string,f:TimelineFacet,t:number,seq:Sequence) {
    if(when(t)===null||!Number.isSafeInteger(seq.order)||seq.order<1)throw new Error('无效的项目变更');
    this.db.prepare('INSERT OR IGNORE INTO project_timeline_boundary VALUES(?,?,?,?,?)').run(
      normalized(bounded(project,300)),facet(f),bounded(seq.stream,200),seq.order,t);
  }
  private user(p:string,f:TimelineFacet,v:string,t:number|null,role:TimelineRelation,note:string|undefined,label:string,parent:number|null,sequence?:Sequence) {
    const key=randomUUID(), evidence:TimelineEvidence={
      kind:'user',label,quote:note?.trim()?v+' · '+bounded(note,420):v,anchor:'user:'+key,...(sequence?{sequence}:{})
    };
    return this.insert(p,f,v,role,t,evidence,'accepted',key,this.factKey(p,f,v,t,role),null,parent);
  }
  declare(item:{project:string;facet:TimelineFacet;value:string;effectiveAt?:number|null;note?:string}):number {
    return this.tx(()=>this.user(bounded(item.project,300),facet(item.facet),bounded(item.value,1500),
      item.effectiveAt===undefined?this.now():when(item.effectiveAt),'current',item.note,'你的项目记录',null));
  }
  review(command:TimelineReview):number {
    return this.tx(()=>{
      const r=this.get(command.id);
      if(!r||!this.active(r)||!this.allowed(JSON.parse(r.evidence_json)))throw new Error('这条记忆已更新或来源不再可用，请刷新');
      let replacement:number|null=null;
      if(command.action==='confirm') {
        if(r.status!=='candidate')throw new Error('这不是待确认记录');
        // Confirmation of an imported quote is not an independently authored fact. It keeps
        // its source + grant and disappears on revocation, including on a subsequent restart.
        this.db.prepare("UPDATE project_timeline_claim SET status='accepted' WHERE id=?").run(r.id);
      }else if(command.action==='reject'||command.action==='correct') {
        if(command.action==='correct'){
          const v=bounded(command.value,1500),t=command.effectiveAt===undefined?r.effective_at:when(command.effectiveAt);
          if(v===r.value&&t===r.effective_at)throw new Error('更正内容没有变化');
          replacement=this.user(r.project,r.facet,v,t,r.relation,command.note,'你的纠错记录',r.id,JSON.parse(r.evidence_json).sequence);
        }
        for(const key of [r.origin_key,r.fact_key])this.db.prepare('INSERT OR IGNORE INTO project_timeline_veto VALUES(?)').run(key);
        // A pre-existing duplicate independent assertion at exactly the same event
        // time must also stop answering. Future, deliberately authored declarations
        // are separate events and are still possible.
        this.db.prepare(`UPDATE project_timeline_claim SET
          withdrawn_known=CASE WHEN status='accepted' AND ?=1 THEN 1 ELSE 0 END,status=?
          WHERE fact_key=? AND status IN ('accepted','candidate') AND id<>?`)
          .run(replacement===null?1:0,replacement===null?'rejected':'replaced',r.fact_key,replacement??-1);
      }else if(command.action==='transition') {
        const head=this.view(r.project)[r.facet==='owner'?'owner':'progress'];
        if(r.status!=='accepted'||!head||head.id!==r.id)throw new Error('请从当前已确认记录创建新进展或交接');
        const t=command.effectiveAt===undefined?this.now():when(command.effectiveAt);
        if(t===null||r.effective_at===null||t<=r.effective_at)throw new Error('变更时间应晚于上次已知记录');
        replacement=this.user(r.project,r.facet,bounded(command.value,1500),t,'current',command.note,'你记录的变更',r.id);
      }else throw new Error('未知项目记忆操作');
      this.db.prepare('INSERT INTO project_timeline_decision(claim_id,replacement_id,action,recorded_at) VALUES(?,?,?,?)')
        .run(r.id,replacement,command.action,this.now());
      return replacement??r.id;
    });
  }
  evidence(id:number):TimelineEvidence|null {
    const row=this.get(id);
    if(!row||!this.active(row))return null;
    const evidence:TimelineEvidence=JSON.parse(row.evidence_json);
    return this.allowed(evidence)?evidence:null;
  }
  view(project:string,asOf:number=this.now()):TimelineProjection {
    const p=bounded(project,300); if(when(asOf)===null)throw new Error('无效的查询时间');
    const result:TimelineProjection={project:p,owner:null,previousOwners:[],progress:null,candidates:[],conflicts:[],history:[]};
    const rows=this.db.prepare(rowQuery+` WHERE c.project_key=?
      AND (c.effective_at IS NULL OR c.effective_at<=?) ORDER BY c.effective_at DESC,c.id DESC`).all(normalized(p),asOf) as Stored[];
    const gap:Record<TimelineFacet,number>={owner:-1,progress:-1};
    for(const r of rows){
      const e:TimelineEvidence=JSON.parse(r.evidence_json);
      // Do not return revoked data, nor silently promote a superseded owner to current just
      // because the newer fact is no longer visible. Gaps themselves disclose no source facts.
      const allowed=this.allowed(e);
      if((r.withdrawn_known===1||(r.status==='accepted'&&!allowed))&&r.relation!=='previous'&&r.effective_at!==null){
        gap[r.facet]=Math.max(gap[r.facet],r.effective_at);
      }
      if(!this.active(r)||!allowed)continue;
      const claim:TimelineClaim={id:r.id,project:r.project,facet:r.facet,relation:r.relation,value:r.value,
        effectiveAt:r.effective_at,recordedAt:r.recorded_at,state:r.status as 'accepted'|'candidate',evidence:e};
      (claim.state==='accepted'?result.history:result.candidates).push(claim);
    }
    for(const f of ['owner','progress'] as const) {
      const barriers=this.db.prepare(`SELECT stream,ordinal,effective_at FROM project_timeline_boundary
        WHERE project_key=? AND facet=? AND effective_at<=? ORDER BY effective_at DESC,ordinal DESC LIMIT 1`)
        .get(normalized(p),f,asOf);
      const fresh=(c:TimelineClaim)=>!barriers||c.effectiveAt!>Number(barriers.effective_at)||
        (c.effectiveAt===barriers.effective_at&&(!c.evidence.sequence||c.evidence.sequence.stream!==barriers.stream||
          c.evidence.sequence.order>=Number(barriers.ordinal)));
      const items=result.history.filter(c=>c.facet===f&&c.relation!=='previous'&&c.effectiveAt!==null);
      // Never use row insertion/import order to break contradictions at the same event time.
      const groups=new Map<number,TimelineClaim[]>();
      for(const c of items){const t=c.effectiveAt!, group=groups.get(t)??[];group.push(c);groups.set(t,group);}
      let first=true;
      for(const [t,group] of groups){
        const latest=new Map<string,number>();
        for(const c of group){const s=c.evidence.sequence;if(s)latest.set(s.stream,Math.max(latest.get(s.stream)??0,s.order));}
        const latestStage=group.filter(c=>!c.evidence.sequence||latest.get(c.evidence.sequence.stream)===c.evidence.sequence.order);
        const distinct=new Set(latestStage.map(c=>normalized(c.value)));
        if(distinct.size>1)result.conflicts.push(...latestStage);
        else if(first&&t>=gap[f]&&latestStage.some(fresh))result[f]=latestStage.find(fresh)!;
        else if(f==='owner')result.previousOwners.push(latestStage[0]);
        if(f==='owner'&&latestStage.length!==group.length){
          const stageIds=new Set(latestStage.map(c=>c.id));result.previousOwners.push(...group.filter(c=>!stageIds.has(c.id))
            .sort((a,b)=>(b.evidence.sequence?.order??0)-(a.evidence.sequence?.order??0)));
        }
        first=false;
      }
    }
    result.previousOwners.push(...result.history.filter(c=>c.facet==='owner'&&c.relation==='previous'));
    result.previousOwners.sort((a,b)=>(b.effectiveAt??-1)-(a.effectiveAt??-1));
    // A series of observations of the same owner is not a series of handoffs.
    result.previousOwners=result.previousOwners.filter((c,i,a)=>(i>0?normalized(a[i-1].value):
      result.owner?normalized(result.owner.value):null)!==normalized(c.value));
    return result;
  }
}
