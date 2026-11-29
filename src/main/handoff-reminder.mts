import type {DatabaseSync} from 'node:sqlite';
import type {SessionRef} from '../shared/desktop.js';
import type {SourceConfig} from './sources/contracts.mjs';
import {sessionFingerprinter} from './items/tombstones.mjs';

export type SeenTakeover={itemId:string;ref:SessionRef;at:number};

// Keep at most the three designated handoffs actually shown. A timestamp means activity, never progress.
export class HandoffReminder{
  private readonly lookup;private readonly entries;private readonly tomb;private readonly fp;
  constructor(private db:DatabaseSync,private sources:()=>readonly SourceConfig[],private now=Date.now){
    db.exec(`CREATE TABLE IF NOT EXISTS handoff_seen_v1(item TEXT PRIMARY KEY REFERENCES work_item_takeover(item_id) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
      CREATE TRIGGER IF NOT EXISTS handoff_switched_v1 AFTER UPDATE ON work_item_takeover
        WHEN OLD.origin<>NEW.origin OR OLD.profile<>NEW.profile OR OLD.native_id<>NEW.native_id
        BEGIN DELETE FROM handoff_seen_v1 WHERE item=OLD.item_id; END;
      CREATE TRIGGER IF NOT EXISTS handoff_closed_v1 AFTER UPDATE OF closed ON work_item WHEN NEW.closed=1
        BEGIN DELETE FROM handoff_seen_v1 WHERE item=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS handoff_archived_v1 AFTER UPDATE OF archived ON session_directory WHEN NEW.archived=1 AND OLD.archived<>1
        BEGIN DELETE FROM handoff_seen_v1 WHERE EXISTS(SELECT 1 FROM work_item_takeover t WHERE t.item_id=handoff_seen_v1.item
          AND t.origin=NEW.origin AND t.profile=NEW.profile AND t.native_id=NEW.native_id); END;
      CREATE TRIGGER IF NOT EXISTS handoff_source_v1 AFTER UPDATE ON index_source WHEN OLD.active_profile IS NOT NEW.active_profile
          OR NEW.enabled=0 OR NEW.status='unavailable'
        BEGIN DELETE FROM handoff_seen_v1 WHERE EXISTS(SELECT 1 FROM work_item_takeover t WHERE t.item_id=handoff_seen_v1.item
          AND t.origin=OLD.provider AND t.profile=OLD.active_profile); END;
      CREATE TRIGGER IF NOT EXISTS handoff_forgotten_v1 AFTER INSERT ON forgotten_session
        BEGIN DELETE FROM handoff_seen_v1 WHERE fingerprint=NEW.fingerprint; END;`);
    this.fp=sessionFingerprinter(db);
    this.lookup=db.prepare(`SELECT t.origin,t.profile,t.native_id,s.updated_at,s.configured_profile
      FROM work_item_takeover t JOIN work_item i ON t.item_id=i.id
      JOIN session_directory s USING(origin,profile,native_id)
      JOIN index_source p ON p.provider=t.origin AND p.configured_profile=s.configured_profile
        AND p.active_profile=t.profile AND p.enabled=1 AND p.status IN('ready','partial') AND p.last_scan=s.last_seen
      WHERE t.item_id=? AND i.closed=0 AND s.archived=0`);
    this.tomb=db.prepare('SELECT 1 FROM forgotten_session WHERE fingerprint=?');
    this.entries=db.prepare('SELECT item,fingerprint,at FROM handoff_seen_v1 LIMIT 3');
  }
  private live(item:string,fp:string,grants:readonly SourceConfig[]){
    const r=this.lookup.get(item);if(!r||typeof r.updated_at!=='string'||this.tomb.get(fp))return 0;
    if(!grants.some(s=>s.provider===r.origin&&s.profile===r.configured_profile)||
      fp!==this.fp(String(r.origin),String(r.profile),String(r.native_id)))return 0;
    const at=Date.parse(r.updated_at);return Number.isFinite(at)&&at>0&&at<=this.now()?at:0;
  }
  updated(){
    const rows=this.entries.all();if(!rows.length)return false;
    const grants=this.sources();return rows.some(r=>this.live(String(r.item),String(r.fingerprint),grants)>Number(r.at));
  }
  seen(reported:readonly SeenTakeover[]){
    this.db.exec('SAVEPOINT ack_handoff_baseline');
    try{
      const old=this.entries.all(),grants=this.sources();
      this.db.prepare('DELETE FROM handoff_seen_v1').run();
      const put=this.db.prepare('INSERT OR IGNORE INTO handoff_seen_v1 VALUES(?,?,?)');
      for(const s of reported.slice(0,3)){
        const fp=this.fp(s.ref.provider,s.ref.profile,s.ref.nativeId);
        // If the workspace changed while the brief was rendering, don't guess at continuity.
        if(!s.at||this.live(s.itemId,fp,grants)!==s.at)continue;
        const oldAt=Number(old.find(r=>r.item===s.itemId&&r.fingerprint===fp)?.at??0);
        put.run(s.itemId,fp,Math.max(s.at,oldAt));
      }
      this.db.exec('RELEASE ack_handoff_baseline');
    }catch(e){this.db.exec('ROLLBACK TO ack_handoff_baseline; RELEASE ack_handoff_baseline');throw e;}
  }
}
