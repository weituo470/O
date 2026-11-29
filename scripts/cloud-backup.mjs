// Local-only transport: upload the sealed bundle, never the key or a live SQLite DB.
// Bundle v1: magic | 12-byte random IV | AES-256-GCM ciphertext | 16-byte tag.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, constants } from 'node:fs';
import { appendFile, copyFile, link, lstat, mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { backup, DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const MAGIC = Buffer.from('ALLBK01\n', 'ascii');
const IV = 12, TAG = 16, HEADER = MAGIC.length + IV;
const optionsFor = { keygen: ['key'], pack: ['db', 'key', 'out'], restore: ['in', 'key', 'out'] };
const required = {
  workspace_meta: ['key','value'], session_directory: ['origin','profile','native_id','compressed'],
  index_source: ['provider','configured_profile','enabled'], index_file_projection: ['file_key','projection'],
  index_scan: ['singleton'], work_item: ['id','intent','confirmed_progress','at_hand','closed'],
  work_item_track: ['item_id','track'], work_item_session: ['item_id','origin','profile','native_id'],
  work_item_takeover: ['item_id','native_id'], work_item_link: ['first_id','second_id'],
  work_item_note: ['id','body','kept','review'], session_forget_review: ['id','native_id'],
  forgotten_session: ['fingerprint'], approved_source: ['provider','root_key','profile','enabled'],
  flow_track_override: ['origin','profile','native_id','track'],
};

function check(db, full) {
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=5000');
  const v=db.prepare('PRAGMA user_version').get().user_version;
  if (![5,6,7,8].includes(v)) throw new Error('Unsupported O schema; expected v5–v8.');
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  const expected={...required};
  if(v>=7)expected.flow_track_override=[...required.flow_track_override,'secondary_mask'];
  if(v>=8)expected.work_item=[...required.work_item,'next_step','blocker'];
  for (const [table, columns] of Object.entries(expected)) {
    if (!tables.has(table)) throw new Error('Not an ALL workspace.');
    const names = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(r => r.name));
    if (columns.some(c => !names.has(c))) throw new Error('Not an ALL workspace.');
  }
  if (!db.prepare("SELECT 1 FROM workspace_meta WHERE key='forget-key' AND length(value)=64 AND value NOT GLOB '*[^0-9a-fA-F]*'").get())
    throw new Error('Missing or invalid ALL workspace metadata.');
  if (full && (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()))
    throw new Error('SQLite integrity or foreign-key check failed.');
}

async function unused(path) {
  try { await lstat(path); }
  catch (e) { if (e.code === 'ENOENT') return; throw e; }
  throw new Error('Destination already exists; refusing to overwrite.');
}
async function unusedDatabase(path) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) await unused(path + suffix);
}
async function getKey(path) {
  const f = await open(path, 'r');
  try {
    const s = await f.stat();
    if (!s.isFile() || s.size !== 32) throw new Error('Expected a 32-byte ALL recovery key file.');
    const key = Buffer.alloc(32);
    if ((await f.read(key, 0, 32, 0)).bytesRead !== 32) throw new Error('Incomplete key file.');
    return key;
  } finally { await f.close(); }
}
async function readAt(f, count, offset) {
  const b = Buffer.alloc(count);
  if ((await f.read(b, 0, count, offset)).bytesRead !== count) throw new Error('Truncated bundle.');
  return b;
}
async function withTemp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'all-sealed-'));
  try { return await fn(dir); }
  finally { await rm(dir, { recursive: true, force: true }); } // private mkdtemp path only
}
async function syncFile(path) {
  const f = await open(path, 'r+');
  try { await f.sync(); } finally { await f.close(); }
}
async function publish(file, out) {
  // Hard-link publication cannot replace an existing file and exposes only complete data.
  try { await link(file, out); }
  catch (e) {
    if (e.code !== 'EXDEV') {
      if (['EPERM','ENOSYS','ENOTSUP','EOPNOTSUPP'].includes(e.code))
        throw new Error('Use a local NTFS staging folder, then copy the completed file to the destination.');
      throw e;
    }
    // Different volume: place verified bytes on that volume, then publish atomically.
    const stage = await mkdtemp(join(dirname(out), '.all-stage-'));
    try {
      const target = join(stage, 'pending');
      await copyFile(file, target, constants.COPYFILE_EXCL);
      await syncFile(target);
      await link(target, out);
    } finally { await rm(stage, { recursive: true, force: true }); }
  }
}
function verifySQLite(file) {
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try { check(db, true); } finally { db.close(); }
}

export async function keygen(path) {
  // The key is never accepted on the command line or printed.
  const bytes = randomBytes(32);
  try {
    await unused(path);
    await withTemp(async dir => {
      const tmp = join(dir, 'recovery.key');
      await writeFile(tmp, bytes, { mode: 0o600, flag: 'wx', flush: true });
      await publish(tmp, path);
    });
  } finally { bytes.fill(0); }
}

export async function pack(dbPath, keyPath, out) {
  await unused(out);
  if (!(await stat(dbPath)).isFile()) throw new Error('Input is not a workspace file.');
  const key = await getKey(keyPath);
  try {
    await withTemp(async dir => {
      const snap = join(dir, 'snapshot.db'), sealed = join(dir, 'sealed');
      const db = new DatabaseSync(dbPath, { readOnly: true, allowExtension: false });
      try { check(db, false); await backup(db, snap); } finally { db.close(); }
      verifySQLite(snap);
      const header = Buffer.concat([MAGIC, randomBytes(IV)]);
      const cipher = createCipheriv('aes-256-gcm', key, header.subarray(MAGIC.length));
      cipher.setAAD(header);
      await writeFile(sealed, header, { flag: 'wx', mode: 0o600 });
      await pipeline(createReadStream(snap), cipher, createWriteStream(sealed, { flags: 'a' }));
      await appendFile(sealed, cipher.getAuthTag());
      await syncFile(sealed);
      await publish(sealed, out);
    });
  } finally { key.fill(0); }
}

export async function restore(input, keyPath, out) {
  await unusedDatabase(out);
  const key = await getKey(keyPath);
  try {
    await withTemp(async dir => {
      const snap = join(dir, 'verified.db');
      const f = await open(input, 'r');
      try {
        const s = await f.stat();
        if (!s.isFile() || s.size <= HEADER + TAG) throw new Error('Incomplete ALL bundle.');
        const header = await readAt(f, HEADER, 0);
        if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Unknown ALL backup format.');
        const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length));
        decipher.setAAD(header);
        decipher.setAuthTag(await readAt(f, TAG, s.size - TAG));
        // A failed GCM stream may yield unverified chunks: never publish this file until final() succeeds.
        await pipeline(f.createReadStream({ start: HEADER, end: s.size - TAG - 1, autoClose: false }),
          decipher, createWriteStream(snap, { flags: 'wx', mode: 0o600 }));
      } finally { await f.close(); }
      verifySQLite(snap);
      await syncFile(snap);
      await unusedDatabase(out);
      await publish(snap, out);
    });
  } finally { key.fill(0); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const cmd = process.argv[2], fields = Object.hasOwn(optionsFor, cmd) && optionsFor[cmd];
    if (!fields) throw new Error('Usage: keygen --key FILE | pack --db DB --key FILE --out BUNDLE | restore --in BUNDLE --key FILE --out NEW_DB');
    const { values } = parseArgs({ args: process.argv.slice(3), options: Object.fromEntries(fields.map(k => [k, { type: 'string' }])) });
    if (fields.some(k => !values[k])) throw new Error('Missing required path option.');
    if (cmd === 'keygen') await keygen(values.key);
    else if (cmd === 'pack') await pack(values.db, values.key, values.out);
    else await restore(values.in, values.key, values.out);
    console.log(cmd === 'keygen' ? 'Recovery key created locally.' : 'OK: ALL bundle v1 / SQLite schema v5–v8 / ' + cmd);
  } catch (e) { console.error('ALL backup failed:', e.message); process.exitCode = 1; }
}
