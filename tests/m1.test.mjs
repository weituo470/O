import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, symlinkSync, truncateSync } from 'node:fs';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { inventory } from '../dist/desktop/main/sources/inventory.mjs';
import { localIO } from '../dist/desktop/main/sources/disk.mjs';
import { createFixture, ids, sensitive } from './fixtures/m1.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const item = (report, id) => report.sessions.find((s) => s.nativeId === id);
const issue = (report, key) => report.issues.find((i) => i.code === key)?.count ?? 0;
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const fields = ['archived', 'compressed', 'cwd', 'nativeId', 'profile', 'provider', 'resume', 'title', 'updatedAt', 'visibility'];

test('A03: Codex compressed pages/archives, corrupt file, and archive move', (t) => {
  const f = createFixture();
  const [config] = f.configs;
  const read = () => inventory([config]).reports[0];
  const report = read();
  assert.deepEqual(report.files, { discovered: 4, parsed: 3, skipped: 0, failed: 1 });
  assert.equal(report.uniqueSessions, 2);
  assert.equal(report.status, 'partial');
  assert.equal(issue(report, 'invalid_zstd'), 1);
  assert.deepEqual(report.sessions.map((s) => s.nativeId), [ids.c1, ids.c2]);
  assert.equal(item(report, ids.c1).title, '正在进行');
  assert.equal(item(report, ids.c1).updatedAt, f.at(12));
  assert.equal(item(report, ids.c1).cwd, f.fixtureCwd);
  assert.equal(item(report, ids.c1).resume, 'codex-thread');
  assert.equal(item(report, ids.c1).archived, false);
  assert.equal(item(report, ids.c2).title, '已经归档');
  assert.equal(item(report, ids.c2).archived, true);
  for (const file of [f.c1, f.c1Page]) renameSync(file, join(config.root, 'archived_sessions', basename(file)));
  const moved = read();
  assert.equal(moved.uniqueSessions, 2);
  assert.deepEqual(item(moved, ids.c1), { ...item(report, ids.c1), archived: true });
  t.diagnostic('14 assertions; 4 physical files, 2 logical sessions; archive move preserves identity');
});

test('oversized Codex metadata is admitted by the original header, not its plausible filename', () => {
  const f=createFixture(), cfg=f.configs[0], path=f.corruptCodex.replace(/\.zst$/, '');
  const large=(id)=>{f.put(path,f.jsonl({type:'session_meta',payload:{id,cwd:f.fixtureCwd}}));truncateSync(path,65*1024**2);};
  large(ids.bad);
  const read=()=>inventory([cfg]).reports[0];
  const good=read();
  assert.equal(item(good,ids.bad)?.cwd,f.fixtureCwd);
  assert.equal(issue(good,'metadata_header_only'),1);
  assert.equal(good.status,'partial');
  large(ids.c1);
  const bad=read();
  assert.equal(item(bad,ids.bad),undefined);
  assert.equal(issue(bad,'codex_header_id_mismatch'),1);
  truncateSync(path,0);
});

test('A04: DSH makes latest known format authoritative, reads every Zstd frame, flags unsupported formats', (t) => {
  const f = createFixture();
  const read = () => inventory([f.configs[1]]).reports[0];
  const report = read();
  assert.equal(report.uniqueSessions, 2);
  assert.deepEqual(report.files, { discovered: 3, parsed: 3, skipped: 0, failed: 0 });
  assert.equal(issue(report, 'superseded_dsh_log'), 1);
  assert.equal(item(report, ids.d1).title, '第二帧的新标题');
  assert.equal(item(report, ids.d1).updatedAt, f.at(13));
  assert.equal(item(report, ids.d2).title, null);
  assert.equal(item(report, ids.d2).resume, 'reference-only');
  f.put(join(f.d1, 'session.v99.jsonl.zstd'), 'unknown format');
  f.put(join(f.d2, 'session.v4.jsonl.qz'), 'unknown compression');
  const mixed = read();
  assert.equal(mixed.status, 'partial');
  assert.equal(issue(mixed, 'dsh_unsupported_version'), 1);
  assert.equal(issue(mixed, 'dsh_unknown_format'), 1);
  assert.equal(mixed.files.skipped, 2);
  assert.deepEqual(mixed.sessions, report.sessions);
  const frame1 = f.frame(f.jsonl(f.dshHeader(ids.d2, 4, 8), f.dshActivity(11, 0)));
  const frame2 = f.frame(f.jsonl(f.dshActivity(14, 1)));
  f.put(join(f.d2, 'session.v4.jsonl'), Buffer.concat([Buffer.from(f.jsonl(
    f.dshHeader(ids.d2, 4, 8), f.dshActivity(11, 0),
  )), Buffer.from('{"type":"incomplete')]));
  assert.equal(issue(read(), 'incomplete_log'), 1);
  f.put(join(f.d2, 'session.v4.jsonl'), f.jsonl(f.dshHeader(ids.d2, 4, 8), f.dshActivity(11, 0)));
  f.put(join(f.d2, 'session.v4.jsonl.zstd'), Buffer.concat([frame1, frame2.subarray(0, -3)]));
  const torn = read();
  assert.equal(issue(torn, 'incomplete_log'), 1);
  assert.equal(item(torn, ids.d2).updatedAt, f.at(11));
  t.diagnostic('15 assertions; DSH v2/v4 deduplication, concatenated frames, future versions, and torn tails');
});

test('A05: Grok Bot is local-cache-only, selected-account-only, and never opens other cache bodies', (t) => {
  const f = createFixture();
  const hashed = f.put(join(f.cache, 'example-hashed-key.kblob'), sensitive.secret);
  const before = [f.marker, f.g1, f.g2, f.notSession, f.otherAccount, hashed].map(hash);
  const reads = [];
  const io = { ...localIO, read(path, max) { reads.push(path); return localIO.read(path, max); } };
  const result = inventory([f.configs[2]], io);
  const report = result.reports[0];
  assert.deepEqual(new Set(reads), new Set([f.marker, f.g1, f.g2]));
  assert.equal(reads.length, 3);
  assert.equal(report.scope, 'desktop-cache-only');
  assert.equal(report.status, 'partial');
  assert.equal(report.uniqueSessions, 2);
  assert.deepEqual(report.files, { discovered: 5, parsed: 2, skipped: 3, failed: 0 });
  assert.equal(issue(report, 'other_grok_account'), 1);
  assert.equal(issue(report, 'not_grok_replica'), 1);
  assert.equal(issue(report, 'grok_hashed_keys_unverified'), 1);
  assert.equal(issue(report, 'grok_cloud_history_unknown'), 1);
  assert.equal(item(report, ids.g1).visibility, 'local-visible');
  assert.equal(item(report, ids.g1).updatedAt, f.at(11));
  assert.equal(item(report, ids.g2).visibility, 'local-partial');
  assert.equal(item(report, ids.g2).cwd, null);
  assert.deepEqual(Object.keys(item(report, ids.g1)).sort(), fields);
  for (const hidden of Object.values(sensitive)) assert.equal(JSON.stringify(result).includes(hidden), false);
  assert.deepEqual([f.marker, f.g1, f.g2, f.notSession, f.otherAccount, hashed].map(hash), before);
  f.put(f.g2, f.envelope({ entries: [] }, 99));
  const newer = inventory([f.configs[2]]).reports[0];
  assert.equal(newer.uniqueSessions, 1);
  assert.equal(issue(newer, 'grok_unsupported_schema'), 1);
  t.diagnostic('21 assertions; only account marker and two approved-shape fixture replicas opened');
});

test('A06: deterministic counts, distinct provider/profile identity, CLI and provenance', (t) => {
  const f = createFixture();
  const one = inventory(f.configs);
  assert.deepEqual(one, inventory(f.configs));
  assert.equal(one.uniqueSessions, 6);
  for (const r of one.reports) {
    assert.equal(r.files.discovered, r.files.parsed + r.files.skipped + r.files.failed);
    assert.equal(r.uniqueSessions, r.sessions.length);
    for (const session of r.sessions) assert.deepEqual(Object.keys(session).sort(), fields);
  }
  assert.equal(one.reports.flatMap((r) => r.sessions).filter((s) => s.nativeId === ids.c2).length, 2);
  const multiple = inventory([...f.configs, { ...f.configs[0], profile: 'other-profile' }]);
  const sameId = multiple.reports.flatMap((r) => r.sessions).filter((s) => s.nativeId === ids.c2);
  assert.equal(new Set(sameId.map((s) => [s.provider, s.profile, s.nativeId].join(':'))).size, 3);
  assert.throws(() => inventory([...f.configs, f.configs[0]]), /Duplicate source/);
  const fakeRead = { ...localIO, read() { throw new Error('must not read for an invalid root'); } };
  const missing = inventory([{ ...f.configs[0], root: 'relative' }], fakeRead).reports[0];
  assert.equal(missing.status, 'unavailable');
  assert.equal(issue(missing, 'absolute_root_required'), 1);
  const alias = join(f.configs[0].root, 'test-junction');
  symlinkSync(f.configs[1].root, alias, 'junction');
  const linked = inventory([{ ...f.configs[0], root: alias }], fakeRead).reports[0];
  assert.equal(linked.status, 'unavailable');
  assert.equal(issue(linked, 'unsafe_root'), 1);
  const cli = (...args) => spawnSync(process.execPath, ['scripts/inventory-fixture.mjs', ...args], { cwd: root, encoding: 'utf8' });
  const output = cli('--', '--json');
  assert.equal(output.status, 0, output.stderr);
  assert.equal(JSON.parse(output.stdout).uniqueSessions, 6);
  assert.equal(cli('--root', f.configs[0].root).status, 2);
  for (const hidden of Object.values(sensitive)) assert.equal(output.stdout.includes(hidden), false);
  const notices = readFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  assert.match(notices, /83ca41a9cdfa9778aac7536f4e466e9c2faa201d/);
  assert.match(notices, /e61a59358e4cbc830b33dad8d80ff67dbf501812/);
  assert.match(notices, /MIT License/);
  t.diagnostic('30 assertions; fixture CLI excludes external roots and metadata-only inventory is repeatable');
});
