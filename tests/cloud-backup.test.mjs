import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openWorkspace } from '../src/main/db/workspace.mts';
import { keygen, pack, restore } from '../scripts/cloud-backup.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'all-backup-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const p = f => join(dir, f);
  await keygen(p('key'));
  const db = openWorkspace(p('source'));
  // Keep it open: the recent transaction must come from the WAL, not just the main file.
  db.exec('PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE)');
  db.prepare("INSERT INTO work_item(id,name,search_name,intent,confirmed_progress,updated_at) VALUES('one','demo','demo',?,'done',1)").run('synthetic private sample 2026');
  return { db, p };
}

test('sealed v1 round trip includes committed WAL data, not uncommitted changes', async t => {
  const {db,p} = await fixture(t);
  try {
    assert.ok((await readFile(p('source-wal'))).length > 32);
    db.exec("BEGIN IMMEDIATE; UPDATE work_item SET intent='not committed'");
    await pack(p('source'), p('key'), p('sealed'));
    db.exec('ROLLBACK');
    const bytes = await readFile(p('sealed'));
    assert.equal(bytes.subarray(0,8).toString(), 'ALLBK01\n');
    assert.equal(bytes.includes(Buffer.from('synthetic private sample 2026')), false);
    await restore(p('sealed'), p('key'), p('restored'));
    const loaded = new DatabaseSync(p('restored'), {readOnly: true});
    try {
      assert.equal(loaded.prepare('SELECT intent FROM work_item').get().intent, 'synthetic private sample 2026');
      assert.equal(loaded.prepare('PRAGMA user_version').get().user_version,6);
      assert.equal(loaded.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    } finally { loaded.close(); }
  } finally { db.close(); }
});

test('wrong key, tamper and truncation fail without publishing any plaintext', async t => {
  const {db,p} = await fixture(t);
  try { await pack(p('source'),p('key'),p('sealed')); } finally { db.close(); }
  await keygen(p('other.key'));
  await assert.rejects(restore(p('sealed'),p('other.key'),p('out')));
  await assert.rejects(access(p('out')),{code:'ENOENT'});
  const altered = await readFile(p('sealed'));
  altered[48] ^= 1;
  await writeFile(p('bad'), altered);
  await assert.rejects(restore(p('bad'),p('key'),p('out')));
  await assert.rejects(access(p('out')),{code:'ENOENT'});
  await writeFile(p('bad'), altered.subarray(0,24));
  await assert.rejects(restore(p('bad'),p('key'),p('out')));
  await assert.rejects(access(p('out')),{code:'ENOENT'});
});

test('existing keys, bundles, DBs and SQLite sidecars are preserved', async t => {
  const {db,p} = await fixture(t);
  try { await pack(p('source'),p('key'),p('sealed')); } finally { db.close(); }
  const key = await readFile(p('key')), sealed = await readFile(p('sealed'));
  await assert.rejects(keygen(p('key')), /already exists/);
  await assert.rejects(pack(p('source'),p('key'),p('sealed')), /already exists/);
  await writeFile(p('existing'),'do not replace');
  await assert.rejects(restore(p('sealed'),p('key'),p('existing')), /already exists/);
  await writeFile(p('out-wal'),'stray journal');
  await assert.rejects(restore(p('sealed'),p('key'),p('out')), /already exists/);
  assert.deepEqual(await readFile(p('key')),key);
  assert.deepEqual(await readFile(p('sealed')),sealed);
  assert.equal(await readFile(p('existing'),'utf8'),'do not replace');
  await assert.rejects(access(p('out')),{code:'ENOENT'});
});

test('arbitrary and future-schema SQLite databases and broken references cannot be packed', async t => {
  const {db,p} = await fixture(t);
  try {
    db.exec("PRAGMA foreign_keys=OFF; INSERT INTO work_item_track(item_id,track) VALUES('orphan','life')");
    await assert.rejects(pack(p('source'),p('key'),p('sealed')), /foreign-key/);
    db.exec('PRAGMA user_version=7');
    await assert.rejects(pack(p('source'),p('key'),p('sealed')), /schema/);
  } finally { db.close(); }
  const other = new DatabaseSync(p('other'));
  other.exec('PRAGMA user_version=5; CREATE TABLE fake(x)');
  other.close();
  await assert.rejects(pack(p('other'),p('key'),p('sealed')), /Not an ALL/);
  await assert.rejects(access(p('sealed')),{code:'ENOENT'});
});

test('public CLI works with Unicode and spaced paths, returns non-zero on repeat', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ALL 备份样本-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const p = name => join(dir, name), script = fileURLToPath(new URL('../scripts/cloud-backup.mjs', import.meta.url));
  const run = (...args) => promisify(execFile)(process.execPath, [script, ...args]);
  const db = openWorkspace(p('合成 DB.sqlite')); db.close();
  await run('keygen','--key',p('独立恢复密钥'));
  await run('pack','--db',p('合成 DB.sqlite'),'--key',p('独立恢复密钥'),'--out',p('样本.allbackup'));
  const {stdout} = await run('restore','--in',p('样本.allbackup'),'--key',p('独立恢复密钥'),'--out',p('取回.sqlite'));
  assert.match(stdout,/bundle v1 \/ SQLite schema v5 or v6 \/ restore/);
  await assert.rejects(run('restore','--in',p('样本.allbackup'),'--key',p('独立恢复密钥'),'--out',p('取回.sqlite')),{code:1});
});
