import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import electron from 'electron';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';
import { IndexReader, scanIntoIndex, normalizeTitle } from '../dist/desktop/main/index/store.mjs';
import { RefreshLoop } from '../dist/desktop/main/index/refresh.mjs';
import { createFixture, ids, sensitive } from './fixtures/m1.mjs';
import { localIO } from '../dist/desktop/main/sources/disk.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dataPath = (f) => join(dirname(f.configs[0].root), 'all-index.sqlite');
const rowCount = (db) => Number(db.prepare('SELECT COUNT(*) AS n FROM session_directory').get().n);
const snapshot = (db) => [
  ...db.prepare('SELECT file_key,fingerprint FROM index_file_projection ORDER BY file_key').all(),
  ...db.prepare('SELECT committed_at,file_reads,cache_hits FROM index_scan').all(),
];

test('A07: persistent file projections, append/new session, dedup and cold recovery after aborted commit', (t) => {
  const f = createFixture();
  const path = dataPath(f);
  // Seed a real M0-format database before migrating, rather than testing only an empty DB.
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
    INSERT INTO workspace_meta VALUES('kept','m0-value');
    CREATE TABLE session_directory(origin TEXT NOT NULL,profile TEXT NOT NULL,native_id TEXT NOT NULL,
      PRIMARY KEY(origin,profile,native_id)) STRICT;`);
  old.close();
  let db = openWorkspace(path);
  const reads = [];
  const io = { ...localIO, read(path, limit) { reads.push(path); return localIO.read(path, limit); } };
  try {
    assert.equal(db.prepare("SELECT value FROM workspace_meta WHERE key='kept'").get().value, 'm0-value');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8);
    assert.equal(scanIntoIndex(db, f.configs, { io }).observedSessions, 6);
    assert.equal(rowCount(db), 6);
    const original = snapshot(db);
    db.close();
    const c3 = '55555555-5555-4555-8555-555555555555';
    appendFileSync(f.c1, f.jsonl({ type: 'event_msg', timestamp: f.at(14), payload: { type: 'task_complete' } }));
    const c3File = f.put(join(dirname(f.c1), `rollout-2026-11-21T08-05-02-${c3}.jsonl`),
      f.jsonl({ type: 'session_meta', payload: { id: c3, cwd: f.fixtureCwd, timestamp: f.at(8) } }));
    const request = f.put(join(dirname(path), 'crash-request.json'), JSON.stringify({ path, configs: f.configs }));
    const crash = spawnSync(process.execPath, ['tests/m2-crash.mjs', request], { cwd: root, encoding: 'utf8', timeout: 20_000 });
    assert.ifError(crash.error);
    assert.equal(crash.status, 86, crash.stderr);
    db = openWorkspace(path);
    assert.equal(rowCount(db), 6);
    assert.deepEqual(snapshot(db), original);
    reads.length = 0;
    const updated = scanIntoIndex(db, f.configs, { io });
    assert.deepEqual([...reads].sort(), [f.c1, c3File].sort());
    assert.equal(updated.bodyReads, 2);
    assert.equal(rowCount(db), 7);
    assert.equal(new IndexReader(db).search('正在进行')[0].updatedAt, f.at(14));
    db.close();
    db = openWorkspace(path);
    reads.length = 0;
    assert.equal(scanIntoIndex(db, f.configs, { io }).bodyReads, 0);
    assert.deepEqual(reads, []);
    assert.equal(rowCount(db), 7);
    const persisted = [
      ...db.prepare('SELECT * FROM index_file_projection').all(),
      ...db.prepare('SELECT * FROM session_directory').all(),
      ...db.prepare('SELECT * FROM index_source').all(),
    ];
    for (const marker of Object.values(sensitive)) assert.equal(JSON.stringify(persisted).includes(marker), false);
  } finally {
    if (db.isOpen) db.close();
  }
  t.diagnostic('6 → 7; exactly 2 changed/new files opened, 0 unchanged reads; killed before COMMIT, previous index/cache/scan cursor recovered');
});

test('A08: partial lines, replacement/truncation, disconnected source and account separation', (t) => {
  const f = createFixture();
  const path = dataPath(f);
  const db = openWorkspace(path);
  try {
    const reader = new IndexReader(db);
    const read = () => scanIntoIndex(db, f.configs);
    read();
    // M3 will add takeover; this FK canary proves refresh never deletes selected rows.
    db.exec(`CREATE TABLE test_selection (origin TEXT, profile TEXT, native_id TEXT,
      FOREIGN KEY(origin,profile,native_id) REFERENCES session_directory(origin,profile,native_id));`);
    db.prepare('INSERT INTO test_selection VALUES (?,?,?)').run('dsh', 'fixtures', ids.d1);
    const latest = () => reader.search('第二帧')[0]?.updatedAt;
    assert.equal(latest(), f.at(13));
    const log = join(f.d2, 'session.v4.jsonl');
    const d2Time = () => reader.search('').find((row) => row.provider === 'dsh' && row.nativeId === ids.d2)?.updatedAt;
    const event = f.jsonl(f.dshActivity(15, 1));
    appendFileSync(log, event.slice(0, 30));
    assert.equal(read().bodyReads, 1);
    assert.equal(d2Time(), f.at(11));
    assert.ok(reader.status().details.find((s) => s.provider === 'dsh').issues.some((i) => i.code === 'incomplete_log'));
    appendFileSync(log, event.slice(30));
    assert.equal(read().bodyReads, 1);
    assert.equal(d2Time(), f.at(15));
    assert.equal(read().bodyReads, 0);
    const replacement = f.jsonl(f.dshHeader(ids.d2, 4, 8), f.dshActivity(9, 0));
    f.put(log, replacement); // same path, shorter valid log
    assert.equal(read().bodyReads, 1);
    assert.equal(d2Time(), f.at(9));
    const beside = f.put(log + '.new', f.jsonl(f.dshHeader(ids.d2, 4, 8), f.dshActivity(10, 0)));
    renameSync(beside, log); // same path, new file identity
    assert.equal(read().bodyReads, 1);
    assert.equal(d2Time(), f.at(10));
    const dshRoot = f.configs[1].root;
    const offline = dshRoot + '-offline';
    renameSync(dshRoot, offline);
    read();
    assert.equal(reader.status().details.find((s) => s.provider === 'dsh').status, 'unavailable');
    assert.equal(rowCount(db), 6);
    assert.equal(latest(), f.at(13));
    assert.equal(reader.search('第二帧')[0].stale, true);
    assert.equal(db.prepare('SELECT native_id FROM test_selection').get().native_id, ids.d1);
    renameSync(offline, dshRoot);
    read();
    assert.equal(reader.status().details.find((s) => s.provider === 'dsh').status, 'ready');
    assert.equal(reader.search('第二帧')[0].stale, false);

    const previous = reader.search('').filter((r) => r.provider === 'grokbot');
    f.put(f.marker, f.envelope('other'));
    read();
    const switched = reader.search('').filter((r) => r.provider === 'grokbot');
    assert.deepEqual(switched.map((r) => r.nativeId), ['not-selected']);
    assert.notEqual(switched[0].profile, previous[0].profile);
    assert.equal(rowCount(db), 7, 'prior-account records retained, but not shown under current account');
  } finally { db.close(); }
  t.diagnostic('half-line completion advances once; same-path truncation and replacement detected; offline source retained/stale; Grok accounts not mixed');
});

test('hand index takes 50 globally latest authorized sessions before truncating; equal and unknown times have stable positions', t => {
  const db=openWorkspace(':memory:');t.after(()=>db.close());
  const source=db.prepare("INSERT INTO index_source VALUES (?,'local','active','ready','local-log-files',100,'{}','[]',?)");
  for(const provider of ['codex','dsh','claude'])source.run(provider,1);
  source.run('antigravity',0);
  const put=db.prepare(`INSERT INTO session_directory
    (origin,profile,native_id,configured_profile,title,search_title,updated_at,visibility,last_seen,archived)
    VALUES(?,?,?,'local','test','test',?,'local-log',?,?)`);
  const start=Date.UTC(2026,9,1);
  const providers=['dsh','codex','claude'];
  const id=i=>'fixture-'+String(i).padStart(2,'0');
  for(let i=0;i<70;i++)put.run(providers[i%3],'active',id(i),new Date(start+i*60000).toISOString(),i===23?90:100,i===25?1:0);
  put.run('codex','former','hidden-account','2090-01-01T00:00:00Z',100,0);
  put.run('antigravity','active','hidden-source','2090-01-01T00:00:00Z',100,0);
  put.run('codex','active','probe-old-zone','2026-10-01T08:00:00+08:00',100,0);
  put.run('dsh','active','probe-new-zone','2026-10-01T00:30:00-01:00',100,0);
  put.run('dsh','active','probe-bad','unknown',100,0);
  put.run('claude','active','probe-null',null,100,0);
  put.run('claude','active','probe-tied','2026-10-01T01:30:00Z',100,0);
  const reader=new IndexReader(db);
  const expected=['probe-tied','probe-new-zone',...Array.from({length:48},(_,i)=>id(69-i))];
  const rows=reader.search('');
  assert.deepEqual(rows.map(s=>s.nativeId),expected);
  assert.equal(rows[0].updatedAt,rows[1].updatedAt);
  assert.deepEqual(reader.search('test').map(s=>s.nativeId),expected);
  assert.equal(rows.find(s=>s.nativeId===id(23)).stale,true,'preserves previous-index status');
  assert.equal(rows.find(s=>s.nativeId===id(25)).archived,true,'preserves archive status');
  const probes=reader.search('probe-');
  assert.deepEqual(probes.map(s=>s.nativeId),['probe-tied','probe-new-zone','probe-old-zone','probe-null','probe-bad']);
  assert.deepEqual(probes.slice(-2).map(s=>s.updatedAt),[null,null]);
  assert.deepEqual(reader.search('hidden-'),[]);
});

test('A09: 3,000 indexed titles survive reopen and meet the ten-query latency gate', async (t) => {
  const f = createFixture();
  const path = dataPath(f);
  const count = 3000;
  let db = openWorkspace(path);
  db.exec(`BEGIN; INSERT INTO index_source(provider,configured_profile,active_profile,status,scope,last_scan,files,issues) VALUES
    ('codex','perf','perf','ready','local-log-files',100,'{}','[]');`);
  const put = db.prepare(`INSERT INTO session_directory
    (origin,profile,native_id,configured_profile,title,search_title,updated_at,visibility,last_seen)
    VALUES ('codex','perf',?,'perf',?,?,?,'local-log',100)`);
  let seed = 42;
  const titles = Array.from({ length: count }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const id = `case-${String(i).padStart(5, '0')}`;
    const title = `项目 ${seed.toString(36)} #${String(i).padStart(5, '0')}%_`;
    put.run(id, title, normalizeTitle(title), f.at(8));
    return { id, query: title.split(' ')[2] };
  });
  db.exec('COMMIT');
  db.close();
  db = openWorkspace(path);
  try {
    const reader = new IndexReader(db);
    assert.equal(reader.status().sessions, count);
    const timings = [0, 17, 111, 290, 512, 800, 1234, 1800, 2255, 2999].map((i) => {
      const before = performance.now();
      const result = reader.search(titles[i].query);
      const elapsed = performance.now() - before;
      assert.deepEqual(result.map((row) => row.nativeId), [titles[i].id]);
      return elapsed;
    });
    assert.ok(timings.filter((ms) => ms <= 300).length >= 9);
    t.diagnostic('title lookup ms: ' + timings.map((value) => value.toFixed(2)).join(', '));
    assert.equal(reader.search('项目').length, 50, 'bounded result set');
    assert.equal(reader.search('no such title').length, 0);

    // Check the scheduler contract separately from the real-window integration.
    const loop = new RefreshLoop(path, f.configs);
    let foreground = false;
    loop.activate(() => foreground, 50);
    await loop.refresh();
    const first = reader.status().lastRefresh;
    await new Promise((done) => setTimeout(done, 120));
    assert.equal(reader.status().lastRefresh, first);
    foreground = true;
    try {
      for (let i = 0; i < 40 && reader.status().lastRefresh === first; i++) {
        await new Promise((done) => setTimeout(done, 40));
      }
      assert.ok(reader.status().lastRefresh > first);
    } finally { loop.stop(); }
  } finally { db.close(); }
});

test('A09 desktop integration: real Electron keeps tray usable during worker refresh; UI searches and refreshes', (t) => {
  const f = createFixture();
  const data = join(dirname(f.configs[0].root), 'desktop-workspace');
  const home = join(data, 'synthetic-home');
  for (const p of [home, join(home, 'Roaming'), join(home, 'Local')]) mkdirSync(p, { recursive: true });
  const env = {
    SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR, COMSPEC: process.env.COMSPEC,
    APPDATA: join(home, 'Roaming'), LOCALAPPDATA: join(home, 'Local'),
    USERPROFILE: home, HOME: home, TMP: home, TEMP: home,
    ALL_M2_DATA: data,
    ALL_QA_SCREENSHOT: process.env.ALL_QA_SCREENSHOT,
  };
  const child = spawnSync(electron, [join(root, 'tests/m2-desktop.mjs')], {
    cwd: root, env, encoding: 'utf8', timeout: 40_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const result = JSON.parse(readFileSync(join(data, 'result.json'), 'utf8'));
  assert.deepEqual(result.ui, { matched: true, refreshed: true });
  assert.equal(result.trayDuringRefresh, true);
  assert.equal(result.total, 426);
  if (process.env.ALL_QA_SCREENSHOT === '1') copyFileSync(join(data, 'window.png'), join(root, '.local', 'm2-window.png'));
  t.diagnostic(`Electron ${result.electron}; 426 synthetic sessions; renderer-only query/refresh and tray passed`);
});
