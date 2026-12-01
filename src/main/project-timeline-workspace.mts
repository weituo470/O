import { createHash,randomUUID } from 'node:crypto';
import {resolve} from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { PROVIDER_NAMES,type Provider,type SessionRef } from '../shared/desktop.js';
import { sessionFingerprinter } from './items/tombstones.mjs';
import type { SourceConfig } from './sources/contracts.mjs';
import { sourceConsentGenerationKey } from './sources/permissions.mjs';
import type { ProjectTimeline, TimelineEvidence, TimelineFacet, TimelineSourceEvidence } from './project-timeline.mjs';

type Event={id:number;item_id:string;facet:TimelineFacet;stamp:number;seed:number;text_body:string|null;origin:Provider|null;
  profile:string|null;native_id:string|null;configured:string|null;grant_id:string|null;root_key:string|null};
const visibleText=(value:string,max:number)=>{
  const s=value.replace(/[\p{Cc}\p{Cf}]+/gu,' ').trim();
  return s.length>max?s.slice(0,max-1)+'…':s;
};
const grantSql=(provider:string)=>`COALESCE((SELECT value FROM workspace_meta WHERE key='source-consent-generation:v1:'||${provider}),'legacy')`;
const stampSql="CAST(round(unixepoch('subsec')*1000) AS INTEGER)";
const cols='(item_id,facet,stamp,seed,text_body,origin,profile,native_id,configured,grant_id,root_key)';
const progress=(item:string,value:string,seed:number)=>
  `INSERT INTO timeline_workspace_event${cols} SELECT ${item},'progress',${stampSql},${seed},substr(${value},1,4000),NULL,NULL,NULL,NULL,NULL,NULL`;
const owner=(alias:string,seed:number)=>{
  const conf=`(SELECT configured_profile FROM session_directory
    WHERE origin=${alias}.origin AND profile=${alias}.profile AND native_id=${alias}.native_id)`;
  return `INSERT INTO timeline_workspace_event${cols} SELECT ${alias}.item_id,'owner',${stampSql},${seed},NULL,
    ${alias}.origin,${alias}.profile,${alias}.native_id,${conf},${grantSql(alias+'.origin')},
    (SELECT root_key FROM approved_source WHERE provider=${alias}.origin AND profile=${conf} AND enabled=1)`;
};
const journal='timeline-workspace-journal-v1';
/** Triggers record *field changes*, in the same transaction that commits them. They never
 * open a chat, require a user-defined SQLite function, or use generic item/dir update time. */
export class WorkspaceTimeline {
  private fingerprint:ReturnType<typeof sessionFingerprinter>;
  private readonly instance:string;
  constructor(private db:DatabaseSync,private getSources:()=>readonly SourceConfig[],readOnly=false) {
    this.fingerprint=sessionFingerprinter(db);
    if(readOnly){
      if(db.prepare('PRAGMA query_only').get()?.query_only!==1)throw Error('工作区查询必须以只读模式打开。');
      this.instance=String(db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(journal)?.value??'');
      return;
    }
    db.exec('SAVEPOINT workspace_timeline_setup');
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS timeline_workspace_event (
          id INTEGER PRIMARY KEY AUTOINCREMENT, item_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
          facet TEXT NOT NULL, stamp INTEGER NOT NULL, seed INTEGER NOT NULL, text_body TEXT,
          origin TEXT, profile TEXT, native_id TEXT, configured TEXT, grant_id TEXT,root_key TEXT
        );
        CREATE INDEX IF NOT EXISTS timeline_workspace_events_item ON timeline_workspace_event(item_id,id);
        CREATE TRIGGER IF NOT EXISTS o_timeline_progress_insert AFTER INSERT ON work_item
          WHEN trim(NEW.confirmed_progress)<>'' BEGIN ${progress('NEW.id','NEW.confirmed_progress',0)}; END;
        CREATE TRIGGER IF NOT EXISTS o_timeline_progress_update AFTER UPDATE OF confirmed_progress ON work_item
          WHEN trim(OLD.confirmed_progress)<>trim(NEW.confirmed_progress)
          BEGIN ${progress('NEW.id','NEW.confirmed_progress',0)}; END;
        CREATE TRIGGER IF NOT EXISTS o_timeline_take_insert AFTER INSERT ON work_item_takeover
          BEGIN ${owner('NEW',0)}; END;
        CREATE TRIGGER IF NOT EXISTS o_timeline_take_update AFTER UPDATE ON work_item_takeover
          WHEN OLD.origin<>NEW.origin OR OLD.profile<>NEW.profile OR OLD.native_id<>NEW.native_id
          BEGIN ${owner('NEW',0)}; END;
        CREATE TRIGGER IF NOT EXISTS o_timeline_take_delete AFTER DELETE ON work_item_takeover
          WHEN EXISTS(SELECT 1 FROM work_item WHERE id=OLD.item_id)
          BEGIN INSERT INTO timeline_workspace_event(item_id,facet,stamp,seed) VALUES(OLD.item_id,'owner',${stampSql},0); END;
      `);
      if(!db.prepare('SELECT 1 FROM workspace_meta WHERE key=?').get(journal)){
        db.exec(progress('w.id','w.confirmed_progress',1)+" FROM work_item w WHERE trim(w.confirmed_progress)<>''");
        db.exec(owner('w',1)+' FROM work_item_takeover w');
        db.prepare('INSERT INTO workspace_meta(key,value) VALUES(?,?)').run(journal,randomUUID());
      }
      this.instance=String(db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(journal)!.value);
      db.exec('RELEASE workspace_timeline_setup');
    }catch(err){db.exec('ROLLBACK TO workspace_timeline_setup; RELEASE workspace_timeline_setup');throw err;}
  }
  private live(r:Event):{title:string}|null {
    if(r.facet!=='owner'||!r.origin||!Object.hasOwn(PROVIDER_NAMES,r.origin)||!r.profile||!r.native_id||!r.configured)return null;
    const sources=this.getSources(),s=sources.find(c=>c.provider===r.origin&&c.profile===r.configured);
    if(!s)return null;
    const gen=this.db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(sourceConsentGenerationKey(r.origin))?.value??'legacy';
    if(gen!==r.grant_id)return null;
    if(r.root_key!==null){
      const root=this.db.prepare('SELECT root FROM approved_source WHERE provider=? AND profile=? AND root_key=? AND enabled=1')
        .get(r.origin,r.configured,r.root_key)?.root;
      const fold=(v:string)=>process.platform==='win32'?resolve(v).toLowerCase():resolve(v);
      if(typeof root!=='string'||fold(root)!==fold(s.root))return null;
    }
    const row=this.db.prepare(`SELECT s.title FROM session_directory s JOIN index_source p ON p.provider=s.origin AND p.configured_profile=s.configured_profile
      JOIN work_item_session b ON b.origin=s.origin AND b.profile=s.profile AND b.native_id=s.native_id
      WHERE b.item_id=? AND s.origin=? AND s.profile=? AND s.native_id=? AND s.configured_profile=? AND s.archived=0 AND
      p.enabled=1 AND p.active_profile=s.profile AND p.status IN ('ready','partial') AND s.last_seen=p.last_scan`)
      .get(r.item_id,r.origin,r.profile,r.native_id,r.configured);
    if(!row||this.db.prepare('SELECT 1 FROM forgotten_session WHERE fingerprint=?')
      .get(this.fingerprint(r.origin,r.profile,r.native_id)))return null;
    return {title:typeof row.title==='string'?visibleText(row.title,72):''};
  }
  private witness(e:TimelineEvidence):Event|null {
    if(e.kind!=='workspace')return null;
    const prefix='workspace-event:'+this.instance+':',n=e.anchor.startsWith(prefix)?e.anchor.slice(prefix.length):'';
    if(!/^[1-9]\d{0,14}$/u.test(n))return null;
    const r=this.db.prepare('SELECT e.* FROM timeline_workspace_event e JOIN work_item w ON w.id=e.item_id WHERE e.id=?')
      .get(Number(n)) as Event|undefined;
    return r&&(r.grant_id??'workspace')===e.generation?r:null;
  }
  /** Only for workspace-derived evidence. The caller routes other kinds to their own consent check. */
  visible(e:TimelineEvidence):boolean {
    try{const r=this.witness(e);return !!r&&(r.facet==='progress'?!!r.text_body?.trim():!!this.live(r));}catch{return false;}
  }
  refFor(e:TimelineEvidence):SessionRef|null {
    try{const r=this.witness(e);return r?.origin&&r.profile&&r.native_id&&this.live(r)
      ?{provider:r.origin,profile:r.profile,nativeId:r.native_id}:null;}catch{return null;}
  }
  sync(itemId:string,ledgerProjectKey:string,ledger:ProjectTimeline):void {
    // No journal yet means a first-start migration has not happened. Fail closed instead of dropping an existing item.
    if(!this.instance)throw Error('本机事项日志尚未初始化，不能证明历史完整。');
    const rows=this.db.prepare('SELECT e.* FROM timeline_workspace_event e JOIN work_item w ON w.id=e.item_id WHERE w.id=? ORDER BY e.id')
      .all(itemId) as Event[];
    for(const r of rows){
      const seq={stream:createHash('sha256').update(JSON.stringify(['work-item',r.item_id,r.facet])).digest('hex'),order:r.id};
      // This is only a non-content cutoff. If the field was cleared, or its newly
      // selected session became inaccessible before first sync, do not resurrect its predecessor.
      ledger.boundary(ledgerProjectKey,r.facet,r.stamp,seq);
      let value='',quote='';
      const observation=r.seed?'首次观察时档案仍记载':'档案变更时记载';
      if(r.facet==='progress'){
        value=visibleText(r.text_body??'',1100);if(!value)continue;
        quote=observation+'的已确认进展：'+value+(r.seed?'（首次观察时间，不是任务完成时间。）':'');
      }else{
        const session=this.live(r);if(!session||!r.origin||!r.native_id)continue;
        const id=visibleText(r.native_id,160);
        value=PROVIDER_NAMES[r.origin]+(session.title?' · '+session.title:'')+'（'+(id.length>16?id.slice(0,8)+'…'+id.slice(-6):id)+'）';
        quote=observation+'的指定接手：'+PROVIDER_NAMES[r.origin]+'，会话编号 '+id+ (r.seed?'。此时间是首次观察时间，不是交接发生时间。':'。');
      }
      const evidence:TimelineSourceEvidence={kind:'workspace',label:'事项档案 · '+(r.facet==='owner'?'指定接手会话':'已确认进展'),
        quote,anchor:'workspace-event:'+this.instance+':'+r.id,generation:r.grant_id??'workspace',sequence:seq};
      ledger.ingest({project:ledgerProjectKey,facet:r.facet,value,relation:'current',effectiveAt:r.stamp,evidence,mode:'recorded'});
    }
  }
}
