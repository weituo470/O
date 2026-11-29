import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';

export function openWorkspace(path: string) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 2000; PRAGMA foreign_keys = ON;');
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (version > 8) throw new Error('Workspace schema is newer than this O version');
    if (version === 0) {
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS workspace_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS session_directory (
        origin TEXT NOT NULL,
        profile TEXT NOT NULL,
        native_id TEXT NOT NULL,
        PRIMARY KEY (origin, profile, native_id)
      ) STRICT;
      ALTER TABLE session_directory ADD COLUMN configured_profile TEXT;
      ALTER TABLE session_directory ADD COLUMN title TEXT;
      ALTER TABLE session_directory ADD COLUMN search_title TEXT;
      ALTER TABLE session_directory ADD COLUMN cwd TEXT;
      ALTER TABLE session_directory ADD COLUMN updated_at TEXT;
      ALTER TABLE session_directory ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE session_directory ADD COLUMN visibility TEXT;
      ALTER TABLE session_directory ADD COLUMN resume_kind TEXT;
      ALTER TABLE session_directory ADD COLUMN last_seen INTEGER;
      CREATE INDEX session_by_source ON session_directory(origin, configured_profile, profile);
      CREATE INDEX session_by_recent ON session_directory(updated_at DESC,origin,profile,native_id);
      CREATE TABLE index_source (
        provider TEXT NOT NULL,
        configured_profile TEXT NOT NULL,
        active_profile TEXT,
        status TEXT NOT NULL,
        scope TEXT NOT NULL,
        last_scan INTEGER NOT NULL,
        files TEXT NOT NULL,
        issues TEXT NOT NULL,
        PRIMARY KEY (provider, configured_profile)
      ) STRICT;
      CREATE TABLE index_file_projection (
        file_key TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        projection TEXT NOT NULL
      ) STRICT;
      CREATE TABLE index_scan (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        committed_at INTEGER NOT NULL,
        file_reads INTEGER NOT NULL,
        cache_hits INTEGER NOT NULL
      ) STRICT;
      PRAGMA user_version = 1;
      COMMIT;`);
    }
    if (version < 2) {
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE work_item (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          search_name TEXT NOT NULL,
          intent TEXT NOT NULL,
          confirmed_progress TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE work_item_track (
          item_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
          track TEXT NOT NULL CHECK(track IN ('life','software','metacognition')),
          PRIMARY KEY(item_id,track)
        ) STRICT;
        CREATE INDEX work_item_by_track ON work_item_track(track,item_id);
        CREATE TABLE work_item_session (
          item_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
          origin TEXT NOT NULL,
          profile TEXT NOT NULL,
          native_id TEXT NOT NULL,
          PRIMARY KEY(item_id,origin,profile,native_id),
          FOREIGN KEY(origin,profile,native_id) REFERENCES session_directory(origin,profile,native_id)
        ) STRICT;
        CREATE TABLE work_item_takeover (
          item_id TEXT PRIMARY KEY,
          origin TEXT NOT NULL,
          profile TEXT NOT NULL,
          native_id TEXT NOT NULL,
          FOREIGN KEY(item_id,origin,profile,native_id)
            REFERENCES work_item_session(item_id,origin,profile,native_id) ON DELETE CASCADE
        ) STRICT;
        CREATE TABLE work_item_link (
          first_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
          second_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
          PRIMARY KEY(first_id,second_id),
          CHECK(first_id < second_id)
        ) STRICT;
        PRAGMA user_version = 2; COMMIT;`);
    }
    if (version < 3) {
      db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE work_item ADD COLUMN at_hand INTEGER NOT NULL DEFAULT 0 CHECK(at_hand IN (0,1));
        ALTER TABLE work_item ADD COLUMN closed INTEGER NOT NULL DEFAULT 0 CHECK(closed IN (0,1));
        CREATE TABLE work_item_note (
          id TEXT PRIMARY KEY,
          item_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
          body TEXT NOT NULL,
          search_text TEXT NOT NULL,
          kept INTEGER NOT NULL CHECK(kept IN (0,1)),
          review TEXT NOT NULL CHECK(review IN ('none','pending','rejected'))
        ) STRICT;
        CREATE INDEX notes_by_item ON work_item_note(item_id);
        CREATE TABLE session_forget_review (
          id TEXT PRIMARY KEY,
          origin TEXT NOT NULL, profile TEXT NOT NULL, native_id TEXT NOT NULL,
          UNIQUE(origin,profile,native_id),
          FOREIGN KEY(origin,profile,native_id) REFERENCES session_directory(origin,profile,native_id) ON DELETE CASCADE
        ) STRICT;
        CREATE TABLE forgotten_session (fingerprint TEXT PRIMARY KEY) STRICT;
        PRAGMA user_version=3; COMMIT;`);
    }
    if (version < 4) {
      db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE index_source ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1));
        ALTER TABLE session_directory ADD COLUMN compressed INTEGER NOT NULL DEFAULT 0 CHECK(compressed IN (0,1));
        CREATE TABLE approved_source (
          provider TEXT NOT NULL CHECK(provider IN ('codex','dsh','grokbot')),
          root_key TEXT NOT NULL,
          root TEXT NOT NULL,
          profile TEXT NOT NULL UNIQUE,
          enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
          PRIMARY KEY(provider,root_key)
        ) STRICT;
        CREATE UNIQUE INDEX approved_one_per_provider ON approved_source(provider) WHERE enabled=1;
        PRAGMA user_version=4; COMMIT;`);
    }
    if (version < 5) {
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE flow_track_override (
          origin TEXT NOT NULL, profile TEXT NOT NULL, native_id TEXT NOT NULL,
          track TEXT NOT NULL CHECK(track IN ('life','software','metacognition','unassigned')),
          PRIMARY KEY(origin,profile,native_id),
          FOREIGN KEY(origin,profile,native_id) REFERENCES session_directory(origin,profile,native_id) ON DELETE CASCADE
        ) STRICT;
        PRAGMA user_version=5; COMMIT;`);
    }
    if(version<6){
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE approved_source_v6 (
          provider TEXT NOT NULL CHECK(provider IN ('codex','dsh','grokbot','antigravity','claude')),
          root_key TEXT NOT NULL, root TEXT NOT NULL, profile TEXT NOT NULL UNIQUE,
          enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
          PRIMARY KEY(provider,root_key)
        ) STRICT;
        INSERT INTO approved_source_v6 SELECT * FROM approved_source;
        DROP TABLE approved_source;
        ALTER TABLE approved_source_v6 RENAME TO approved_source;
        CREATE UNIQUE INDEX approved_one_per_provider ON approved_source(provider) WHERE enabled=1;
        PRAGMA user_version=6; COMMIT;`);
    }
    if(version<7){
      // Keep the original primary lane to make existing single-lane corrections
      // lossless and preserve every composite foreign key / approved forget.
      db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE flow_track_override ADD COLUMN secondary_mask INTEGER NOT NULL DEFAULT 0
          CHECK(secondary_mask BETWEEN 0 AND 7 AND (track != 'unassigned' OR secondary_mask=0));
        PRAGMA user_version=7; COMMIT;`);
    }
    if(version<8){
      db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE work_item ADD COLUMN next_step TEXT NOT NULL DEFAULT '';
        ALTER TABLE work_item ADD COLUMN blocker TEXT NOT NULL DEFAULT '';
        PRAGMA user_version=8; COMMIT;`);
    }
    db.prepare('INSERT OR IGNORE INTO workspace_meta VALUES (?,?)').run('forget-key', randomBytes(32).toString('hex'));
    db.exec('PRAGMA secure_delete = ON');
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
