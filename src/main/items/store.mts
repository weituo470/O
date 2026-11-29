import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { TRACK_NAMES } from '../../shared/desktop.js';
import type { ItemFields, ItemSession, SessionRef, Track, WorkItem } from '../../shared/desktop.js';
import { normalizeTitle } from '../index/store.mjs';
import { record } from '../sources/contracts.mjs';

const providers = new Set(['codex', 'dsh', 'grokbot','antigravity','claude']);
export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(v);

function fail(): never { throw new Error('Invalid item request'); }
function id(value: unknown) { return isUuid(value) ? value : fail(); }
function text(value: unknown, max: number, required = false) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (required && !value.trim())) fail();
  return value.trim();
}
function track(value: unknown): Track {
  if (typeof value !== 'string' || !Object.hasOwn(TRACK_NAMES, value)) fail();
  return value as Track;
}
function fields(value: unknown): ItemFields {
  const input = record(value);
  if (!input || !Array.isArray(input.tracks) || input.tracks.length < 1 || input.tracks.length > 3) fail();
  return {
    name: text(input.name, 120, true),
    intent: text(input.intent, 4000),
    progress: text(input.progress, 4000),
    ...(Object.hasOwn(input,'nextStep') ? {nextStep:text(input.nextStep,4000)} : {}),
    ...(Object.hasOwn(input,'blocker') ? {blocker:text(input.blocker,4000)} : {}),
    tracks: [...new Set(input.tracks.map(track))],
  };
}
export function validatedRef(value: unknown): SessionRef {
  const r = record(value);
  if (!r || typeof r.provider !== 'string' || !providers.has(r.provider)
    || typeof r.profile !== 'string' || !/^[\w:-]{1,100}$/.test(r.profile)
    || typeof r.nativeId !== 'string' || !/^[\w-]{1,180}$/.test(r.nativeId)) fail();
  return { provider: r.provider as SessionRef['provider'], profile: r.profile, nativeId: r.nativeId };
}
function sessionRef(row: Record<string, unknown>): SessionRef {
  return { provider: row.origin as SessionRef['provider'], profile: String(row.profile), nativeId: String(row.native_id) };
}

const sameSession = `s.origin=b.origin AND s.profile=b.profile AND s.native_id=b.native_id`;
const sourceJoin = `p.provider=s.origin AND p.configured_profile=s.configured_profile`;
const bindingColumns = `s.origin,s.profile,s.native_id,s.title,s.updated_at,s.visibility,
  p.status AS source_status, p.active_profile, s.last_seen,p.last_scan,
  s.configured_profile,s.cwd,s.resume_kind,p.enabled,s.archived,s.compressed`;

export type TakeoverLocation = SessionRef & {
  updatedAt?: string | null;
  title: string | null;
  configuredProfile: string | null;
  cwd: string | null;
  stale: boolean;
  inactive: boolean;
  canResume: boolean;
};

export class ItemStore {
  private readonly item;
  private readonly listItems;
  private readonly itemTracks;
  private readonly itemSessions;
  private readonly itemTakeover;
  private readonly itemRelated;
  private readonly itemNotes;

  constructor(private readonly db: DatabaseSync) {
    this.item = db.prepare('SELECT * FROM work_item WHERE id=?');
    this.listItems = db.prepare(`SELECT i.* FROM work_item i
      WHERE (?='' OR instr(i.search_name,?)>0 OR EXISTS(
        SELECT 1 FROM work_item_note n WHERE n.item_id=i.id AND instr(n.search_text,?)>0))
      AND (? IS NULL OR EXISTS(SELECT 1 FROM work_item_track t WHERE t.item_id=i.id AND t.track=?))
      AND (?=0 OR i.at_hand=1)
      ORDER BY i.updated_at DESC, i.id`);
    this.itemTracks = db.prepare('SELECT track FROM work_item_track WHERE item_id=? ORDER BY track');
    this.itemSessions = db.prepare(`SELECT ${bindingColumns} FROM work_item_session b
      JOIN session_directory s ON ${sameSession} LEFT JOIN index_source p ON ${sourceJoin}
      WHERE b.item_id=? ORDER BY s.updated_at DESC, s.origin, s.profile, s.native_id`);
    this.itemTakeover = db.prepare(`SELECT ${bindingColumns} FROM work_item_takeover b
      JOIN session_directory s ON ${sameSession} LEFT JOIN index_source p ON ${sourceJoin}
      WHERE b.item_id=?`);
    this.itemRelated = db.prepare(`SELECT i.id,i.name FROM work_item_link l
      JOIN work_item i ON i.id=CASE WHEN l.first_id=? THEN l.second_id ELSE l.first_id END
      WHERE l.first_id=? OR l.second_id=? ORDER BY i.name,i.id`);
    this.itemNotes = db.prepare('SELECT * FROM work_item_note WHERE item_id=? ORDER BY rowid DESC');
  }

  private snapshot<T>(work: () => T) {
    this.db.exec('BEGIN');
    try { const value = work(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private project(row: Record<string, unknown>): WorkItem {
    const itemId = String(row.id);
    const takeover = this.itemTakeover.get(itemId);
    return {
      id: itemId,
      name: String(row.name),
      intent: String(row.intent),
      progress: String(row.confirmed_progress),
      nextStep: String(row.next_step),
      blocker: String(row.blocker),
      updatedAt: Number(row.updated_at),
      atHand: row.at_hand === 1,
      closed: row.closed === 1,
      notes: this.itemNotes.all(itemId).map((n) => ({
        id: String(n.id), body: String(n.body), kept: n.kept === 1, review: n.review as WorkItem['notes'][number]['review'],
      })),
      tracks: this.itemTracks.all(itemId).map((row) => row.track as Track),
      takeover: takeover ? sessionRef(takeover) : null,
      sessions: this.itemSessions.all(itemId).map((row): ItemSession => {
        const inactive = row.enabled === 0 || (row.active_profile !== null && row.active_profile !== row.profile);
        return {
          ...sessionRef(row), inactive, stale: row.source_status === 'unavailable' || row.last_seen !== row.last_scan,
          title: !inactive && typeof row.title === 'string' ? row.title : null,
          updatedAt: !inactive && typeof row.updated_at === 'string' ? row.updated_at : null,
          visibility: row.visibility as ItemSession['visibility'],
          archived: row.archived === 1, compressed: row.compressed === 1,
        };
      }),
      related: this.itemRelated.all(itemId, itemId, itemId).map((r) => ({ id: String(r.id), name: String(r.name) })),
    };
  }
  read(itemId: string) {
    return this.snapshot(() => {
      const row = this.item.get(id(itemId));
      if (!row) throw new Error('Item no longer exists');
      return this.project(row);
    });
  }
  list(query = '', selected: Track | null = null, onlyAtHand = false) {
    const pattern = normalizeTitle(query);
    return this.snapshot(() => this.listItems.all(pattern, pattern, pattern, selected, selected, Number(onlyAtHand)).map((row) => this.project(row)));
  }
  location(itemId: string): TakeoverLocation | null {
    const row = this.itemTakeover.get(id(itemId));
    if (!row) return null;
    return {
      ...sessionRef(row),
      updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
      title: typeof row.title === 'string' ? row.title : null,
      configuredProfile: typeof row.configured_profile === 'string' ? row.configured_profile : null,
      cwd: typeof row.cwd === 'string' ? row.cwd : null,
      stale: row.source_status === null || row.source_status === 'unavailable' || row.last_seen !== row.last_scan,
      inactive: row.enabled === 0 || (row.active_profile !== null && row.active_profile !== row.profile),
      canResume: row.resume_kind === 'codex-thread',
    };
  }

  /** The renderer can submit only these data mutations, not SQL, paths or commands. */
  execute(input: unknown): WorkItem[] {
    const raw = record(input);
    if (!raw) return fail();
    if (raw.op === 'list') return this.list(text(raw.query, 256), raw.track === null ? null : track(raw.track), raw.onlyAtHand === true);
    const itemId = raw.op === 'create' ? randomUUID() : id(raw.id);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (raw.op !== 'create' && !this.item.get(itemId)) throw new Error('Item no longer exists');
      switch (raw.op) {
        case 'create':
        case 'update': {
          const f = fields(raw.fields);
          if (raw.op === 'create') {
            this.db.prepare('INSERT INTO work_item(id,name,search_name,intent,confirmed_progress,next_step,blocker,updated_at) VALUES (?,?,?,?,?,?,?,?)').run(
              itemId, f.name, normalizeTitle(f.name), f.intent, f.progress, f.nextStep??'',f.blocker??'',Date.now());
          } else {
            this.db.prepare('UPDATE work_item SET name=?,search_name=?,intent=?,confirmed_progress=?,next_step=COALESCE(?,next_step),blocker=COALESCE(?,blocker) WHERE id=?')
              .run(f.name, normalizeTitle(f.name), f.intent, f.progress, f.nextStep??null,f.blocker??null,itemId);
            this.db.prepare('DELETE FROM work_item_track WHERE item_id=?').run(itemId);
          }
          const insert = this.db.prepare('INSERT INTO work_item_track VALUES (?,?)');
          for (const value of f.tracks) insert.run(itemId, value);
          break;
        }
        case 'remove': this.db.prepare('DELETE FROM work_item WHERE id=?').run(itemId); break;
        case 'bind': {
          const s = validatedRef(raw.session);
          const active = this.db.prepare(`SELECT 1 FROM session_directory s JOIN index_source p ON ${sourceJoin}
            WHERE s.origin=? AND s.profile=? AND s.native_id=? AND p.active_profile=s.profile AND p.enabled=1`)
            .get(s.provider, s.profile, s.nativeId);
          if (!active) throw new Error('Session not present in an active indexed profile');
          this.db.prepare('INSERT OR IGNORE INTO work_item_session VALUES (?,?,?,?)').run(itemId, s.provider, s.profile, s.nativeId);
          break;
        }
        case 'unbind': {
          const s = validatedRef(raw.session);
          this.db.prepare('DELETE FROM work_item_session WHERE item_id=? AND origin=? AND profile=? AND native_id=?')
            .run(itemId, s.provider, s.profile, s.nativeId);
          break;
        }
        case 'takeover': {
          if (raw.session === null) this.db.prepare('DELETE FROM work_item_takeover WHERE item_id=?').run(itemId);
          else {
            const s = validatedRef(raw.session);
            const target = this.itemSessions.all(itemId).find((r) =>
              r.origin === s.provider && r.profile === s.profile && r.native_id === s.nativeId
              && r.active_profile === s.profile && r.enabled === 1);
            if (!target) throw new Error('Takeover must select a bound session from an active account');
            this.db.prepare(`INSERT INTO work_item_takeover VALUES (?,?,?,?) ON CONFLICT (item_id)
              DO UPDATE SET origin=excluded.origin,profile=excluded.profile,native_id=excluded.native_id`)
              .run(itemId, s.provider, s.profile, s.nativeId);
          }
          break;
        }
        case 'link':
        case 'unlink': {
          const other = id(raw.other);
          if (other === itemId || !this.item.get(other)) fail();
          const [a, b] = [itemId, other].sort();
          if (raw.op === 'link') this.db.prepare('INSERT OR IGNORE INTO work_item_link VALUES (?,?)').run(a, b);
          else this.db.prepare('DELETE FROM work_item_link WHERE first_id=? AND second_id=?').run(a, b);
          break;
        }
        case 'hand':
        case 'closed': {
          if (typeof raw.enabled !== 'boolean') fail();
          if (raw.op === 'hand') {
            if (raw.enabled && this.item.get(itemId)?.closed === 1) throw new Error('Reopen item before pinning');
            this.db.prepare('UPDATE work_item SET at_hand=? WHERE id=?').run(Number(raw.enabled), itemId);
          }
          else if (raw.enabled) {
            this.db.prepare('UPDATE work_item SET closed=1,at_hand=0 WHERE id=?').run(itemId);
            this.db.prepare(`UPDATE work_item_note SET review='pending'
              WHERE item_id=? AND kept=0 AND review='none'`).run(itemId);
          } else {
            this.db.prepare('UPDATE work_item SET closed=0 WHERE id=?').run(itemId);
            this.db.prepare("UPDATE work_item_note SET review='none' WHERE item_id=? AND review='pending'").run(itemId);
          }
          break;
        }
        case 'note': {
          const body = text(raw.body, 4000, true);
          if (typeof raw.kept !== 'boolean') fail();
          const closed = this.item.get(itemId)?.closed === 1;
          this.db.prepare('INSERT INTO work_item_note VALUES (?,?,?,?,?,?)').run(
            randomUUID(), itemId, body, normalizeTitle(body), Number(raw.kept), closed && !raw.kept ? 'pending' : 'none');
          break;
        }
        default: fail();
      }
      if (raw.op !== 'remove') this.db.prepare('UPDATE work_item SET updated_at=? WHERE id=?').run(Date.now(), itemId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return raw.op === 'remove' ? [] : [this.read(itemId)];
  }
}
