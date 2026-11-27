import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Review } from '../../shared/desktop.js';
import { record } from '../sources/contracts.mjs';
import { isUuid, validatedRef } from './store.mjs';
import { sessionFingerprinter } from './tombstones.mjs';

const versionOf = (payload: unknown) => createHash('sha256').update(JSON.stringify(payload)).digest('hex');

export class ReviewStore {
  constructor(private readonly db: DatabaseSync) {}

  list(): Review[] {
    const notes = this.db.prepare(`SELECT n.id,n.body,i.id AS item_id,i.name FROM work_item_note n
      JOIN work_item i ON i.id=n.item_id WHERE n.review='pending' AND n.kept=0 AND i.closed=1 ORDER BY n.rowid`).all();
    const entries = this.db.prepare(`SELECT r.id,s.origin,s.profile,s.native_id,
      CASE WHEN p.enabled=1 AND p.active_profile=s.profile THEN s.title END AS title
      FROM session_forget_review r JOIN session_directory s USING(origin,profile,native_id)
      LEFT JOIN index_source p ON p.provider=s.origin AND p.configured_profile=s.configured_profile ORDER BY r.rowid`).all();
    const bindings = this.db.prepare(`SELECT i.id,i.name,EXISTS(SELECT 1 FROM work_item_takeover t
      WHERE t.item_id=i.id AND t.origin=b.origin AND t.profile=b.profile AND t.native_id=b.native_id) AS takeover
      FROM work_item_session b JOIN work_item i ON i.id=b.item_id
      WHERE b.origin=? AND b.profile=? AND b.native_id=? ORDER BY i.id`);
    return [
      ...notes.map((n): Review => {
        const affected = [{ itemId: String(n.item_id), name: String(n.name), takeover: false }];
        return { id: String(n.id), kind: 'note', label: String(n.body), version: versionOf([n.id, affected]),
          reason: '事项已关闭，这条临时笔记未标为保留。', affected };
      }),
      ...entries.map((n): Review => {
        const affected = bindings.all(n.origin!, n.profile!, n.native_id!).map((r) => ({
          itemId: String(r.id), name: String(r.name), takeover: r.takeover === 1,
        }));
        return { id: String(n.id), kind: 'session', label: typeof n.title === 'string' ? n.title : '会话入口',
          version: versionOf([n.id, affected]), reason: '你提议忘记这个会话入口。', affected };
      }),
    ];
  }

  execute(input: unknown) {
    const req = record(input);
    if (!req) throw new Error('Invalid review request');
    if (req.op === 'list') return this.list();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (req.op === 'propose') {
        const ref = validatedRef(req.session);
        this.db.prepare('INSERT OR IGNORE INTO session_forget_review VALUES (?,?,?,?)')
          .run(randomUUID(), ref.provider, ref.profile, ref.nativeId);
      } else {
        if ((req.op !== 'approve' && req.op !== 'reject') || !isUuid(req.id)
          || (req.kind !== 'note' && req.kind !== 'session')) throw new Error('Invalid review decision');
        const row = this.list().find((r) => r.id === req.id && r.kind === req.kind);
        if (!row || row.version !== req.version) throw new Error('Review changed');
        if (row.kind === 'note') {
          this.db.prepare(req.op === 'approve' ? 'DELETE FROM work_item_note WHERE id=?'
            : "UPDATE work_item_note SET review='rejected' WHERE id=?").run(row.id);
        } else if (req.op === 'reject') {
          this.db.prepare('DELETE FROM session_forget_review WHERE id=?').run(row.id);
        } else {
          const ref = this.db.prepare('SELECT origin,profile,native_id FROM session_forget_review WHERE id=?').get(row.id)!;
          const [origin, profile, native] = [String(ref.origin), String(ref.profile), String(ref.native_id)];
          this.db.prepare('INSERT OR IGNORE INTO forgotten_session VALUES (?)').run(sessionFingerprinter(this.db)(origin, profile, native));
          this.db.prepare('DELETE FROM work_item_session WHERE origin=? AND profile=? AND native_id=?').run(origin, profile, native);
          this.db.prepare('DELETE FROM session_directory WHERE origin=? AND profile=? AND native_id=?').run(origin, profile, native);
          // The title projection may include multiple IDs. Purge old projections
          // once; future scans re-cache only filtered metadata in the same transaction.
          this.db.exec('DELETE FROM index_file_projection;');
        }
      }
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    return this.list();
  }
}
