import type { DatabaseSync } from 'node:sqlite';
import type { SourceConfig } from '../sources/contracts.mjs';
import { inventory } from '../sources/inventory.mjs';
import { localIO } from '../sources/disk.mjs';
import type { Projection, ProjectionOwner, ScanIO } from '../sources/disk.mjs';
import type { IndexedSession, SourceStatus } from '../../shared/desktop.js';
import { sessionFingerprinter } from '../items/tombstones.mjs';

export const normalizeTitle = (value: string) => value.normalize('NFKC').toLowerCase().trim();

export function scanIntoIndex(db: DatabaseSync, sources: readonly SourceConfig[], options: {
  io?: ScanIO;
  now?: () => number;
  afterScan?: () => void;
  beforeCommit?: () => void; // test seam for simulating interrupted writes
} = {}) {
  const previous = db.prepare('SELECT projection FROM index_file_projection WHERE file_key = ? AND fingerprint = ?');
  const pending = new Map<string, [string, Projection, ProjectionOwner]>();
  let bodyReads = 0;
  let cacheHits = 0;
  const io = options.io ?? localIO;
  const result = inventory(sources, {
    ...io,
    read(path, limit) { bodyReads++; return io.read(path, limit); },
  }, {
    get(key, fingerprint) {
      const row = previous.get(key, fingerprint);
      if (!row) return undefined;
      const raw = JSON.parse(String(row.projection)) as Projection;
      cacheHits++;
      return raw;
    },
    set(key, fingerprint, projection, owner) { pending.set(key, [fingerprint, projection, owner]); },
  });
  options.afterScan?.();
  let observedSessions = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    // Re-read under the write lock: the owner may have approved a review
    // while this worker was outside SQLite scanning the source.
    const tombstones = new Set(db.prepare('SELECT fingerprint FROM forgotten_session').all().map((r) => r.fingerprint));
    const fingerprintOf = sessionFingerprinter(db);
    const forgotten = (provider: string, profile: string, id: string) =>
      tombstones.size > 0 && tombstones.has(fingerprintOf(provider, profile, id));
    function sanitize(projection: Projection, owner: ProjectionOwner): Projection {
      if (!tombstones.size || !projection.ok) return projection;
      if (owner.tag === 'codex-titles-1') {
        const val = projection.value as { partial: boolean; titles: [string, unknown][] };
        return { ok: true, value: {
          partial: val.partial,
          titles: val.titles.filter(([nativeId]) => !forgotten(owner.provider, owner.profile, nativeId)),
        } };
      }
      if (owner.tag === 'grok-account-1') return projection; // only the account digest
      if(owner.tag==='claude-desktop-export-v1'){
        const v=projection.value as {rows:{nativeId:string}[];invalid:boolean;limited:boolean};
        return {ok:true,value:{...v,rows:v.rows.filter(r=>!forgotten(owner.provider,owner.profile,r.nativeId))}};
      }
      if (owner.tag === 'codex-log-1' || owner.tag==='codex-large-header-1' || owner.tag === 'dsh-log-1' || owner.tag === 'grok-replica-1') {
        const v = projection.value as { nativeId: string; profile?: string };
        return forgotten(owner.provider, v.profile ?? owner.profile, v.nativeId)
          ? { ok: false, code: 'forgotten' } : projection;
      }
      // Do not retain a future projector's output until its tombstone policy is implemented.
      return { ok: false, code: 'unknown_projection' };
    }
    const lastScan = db.prepare('SELECT committed_at FROM index_scan WHERE singleton=1').get();
    const now = Math.max((options.now ?? Date.now)(), Number(lastScan?.committed_at ?? 0) + 1);
    const cacheFile = db.prepare(`INSERT INTO index_file_projection VALUES (?,?,?)
      ON CONFLICT(file_key) DO UPDATE SET fingerprint=excluded.fingerprint,projection=excluded.projection`);
    for (const [key, [fingerprint, projection, owner]] of pending) {
      cacheFile.run(key, fingerprint, JSON.stringify(sanitize(projection, owner)));
    }
    const putSource = db.prepare(`INSERT INTO index_source
      (provider,configured_profile,active_profile,status,scope,last_scan,files,issues)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(provider,configured_profile) DO UPDATE SET
      active_profile=coalesce(excluded.active_profile,index_source.active_profile),enabled=1,
      status=excluded.status,scope=excluded.scope,last_scan=excluded.last_scan,files=excluded.files,issues=excluded.issues`);
    const putSession = db.prepare(`INSERT INTO session_directory
      (origin,profile,native_id,configured_profile,title,search_title,cwd,updated_at,archived,visibility,resume_kind,last_seen,compressed)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(origin,profile,native_id) DO UPDATE SET
      configured_profile=excluded.configured_profile,title=excluded.title,search_title=excluded.search_title,
      cwd=excluded.cwd,updated_at=excluded.updated_at,archived=excluded.archived,visibility=excluded.visibility,
      resume_kind=excluded.resume_kind,last_seen=excluded.last_seen,compressed=excluded.compressed`);
    for (const report of result.reports) {
      putSource.run(report.provider, report.configuredProfile, report.activeProfile, report.status,
        report.scope, now, JSON.stringify(report.files), JSON.stringify(report.issues));
      for (const s of report.sessions) {
        if (forgotten(s.provider, s.profile, s.nativeId)) continue;
        observedSessions++;
        putSession.run(s.provider, s.profile, s.nativeId, report.configuredProfile, s.title,
          s.title === null ? null : normalizeTitle(s.title), s.cwd, s.updatedAt,
          Number(s.archived), s.visibility, s.resume, now, Number(s.compressed));
      }
    }
    // Counters and the scan cursor become visible with the index, not before it.
    db.prepare(`INSERT INTO index_scan VALUES (1,?,?,?) ON CONFLICT(singleton) DO UPDATE
      SET committed_at=excluded.committed_at,file_reads=excluded.file_reads,cache_hits=excluded.cache_hits`)
      .run(now, bodyReads, cacheHits);
    options.beforeCommit?.();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { bodyReads, cacheHits, observedSessions };
}

// Only configured active profiles are shown. Previous account rows stay anchored
// for later user decisions, but never mix into the currently selected Grok account.
const joinActive = `FROM session_directory s JOIN index_source p ON
  p.provider=s.origin AND p.configured_profile=s.configured_profile AND p.active_profile=s.profile AND p.enabled=1`;

export class IndexReader {
  private readonly find;
  private readonly getSnapshot;

  constructor(private db: DatabaseSync) {
    // Rank the whole authorized result set before taking the page. Current
    // adapters emit UTC ISO strings; normalize offset or invalid legacy values
    // as well, so lexical order never promotes an older or unknown activity.
    this.find = db.prepare(`SELECT s.origin,s.profile,s.native_id,s.title,
      strftime('%Y-%m-%dT%H:%M:%fZ',s.updated_at) AS utc_activity,s.visibility,s.archived,s.compressed,
      s.last_seen,p.last_scan,p.status as source_status ${joinActive}
      WHERE (? = '' OR instr(s.search_title, ?) > 0 OR instr(lower(s.native_id), ?) > 0)
      ORDER BY utc_activity DESC NULLS LAST,s.origin,s.profile,s.native_id LIMIT 50`);
    // One read snapshot, even when the worker commits during a status request.
    this.getSnapshot = db.prepare(`SELECT
      (SELECT json_group_array(json_object('provider',provider,'profile',configured_profile,
        'status',status,'scope',scope,'lastScan',last_scan,'issues',json(issues),'files',json(files),
        'observed',(SELECT COUNT(*) FROM session_directory d WHERE d.origin=q.provider
          AND d.configured_profile=q.configured_profile AND d.profile=q.active_profile AND d.last_seen=q.last_scan)))
        FROM (SELECT * FROM index_source WHERE enabled=1 ORDER BY provider,configured_profile) q) AS details,
      (SELECT COUNT(*) ${joinActive}) AS sessions,
      (SELECT committed_at FROM index_scan WHERE singleton=1) AS last_refresh`);
  }

  search(title: string): IndexedSession[] {
    const query = normalizeTitle(title);
    return this.find.all(query, query, query).map((row) => ({
      provider: row.origin as IndexedSession['provider'],
      profile: String(row.profile),
      nativeId: String(row.native_id),
      title: row.title === null ? null : String(row.title),
      updatedAt: row.utc_activity === null ? null : String(row.utc_activity),
      visibility: row.visibility as IndexedSession['visibility'],
      stale: row.source_status === 'unavailable' || row.last_seen !== row.last_scan,
      archived: row.archived === 1,
      compressed: row.compressed === 1,
    }));
  }

  /** Only after separate artifact consent. Search must not be restricted to the
   * global Hand page (which has other providers and a 50-row cap). */
  artifactSessions():IndexedSession[] {
    return this.db.prepare(`SELECT s.profile,s.native_id,s.title,s.updated_at,s.visibility,s.archived,s.compressed
      ${joinActive} WHERE s.origin='antigravity' AND s.last_seen=p.last_scan AND p.status IN ('ready','partial')
      ORDER BY julianday(s.updated_at) DESC NULLS LAST,s.native_id LIMIT 2501`).all().map(row=>({
      provider:'antigravity',profile:String(row.profile),nativeId:String(row.native_id),
      title:row.title===null?null:String(row.title),updatedAt:row.updated_at===null?null:String(row.updated_at),
      visibility:row.visibility as IndexedSession['visibility'],archived:row.archived===1,compressed:row.compressed===1,stale:false,
    }));
  }
  status() {
    const row = this.getSnapshot.get()!;
    return {
      details: JSON.parse(String(row.details)) as SourceStatus[],
      sessions: Number(row.sessions),
      lastRefresh: row.last_refresh === null ? null : Number(row.last_refresh),
    };
  }
}
