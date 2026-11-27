import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync } from 'node:zlib';

const project = fileURLToPath(new URL('../../', import.meta.url));
const stamp = '2026-11-21T08-05-02';
const at = (hour) => `2026-11-21T${String(hour).padStart(2, '0')}:05:02.000Z`;
const eventTime = (hour) => Date.parse(at(hour));
export const ids = {
  c1: '11111111-1111-4111-8111-111111111111',
  c2: '22222222-2222-4222-8222-222222222222',
  bad: '33333333-3333-4333-8333-333333333333',
  page: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  d1: '44444444-4444-4444-8444-444444444444',
  d2: '22222222-2222-4222-8222-222222222222', // same native ID across providers
  g1: 'fixture-g1', g2: 'fixture-g2',
};
export const sensitive = {
  body: 'ALL-M1-SYNTHETIC-MESSAGE-NEVER-EXPORT',
  secret: 'ALL-M1-SYNTHETIC-CREDENTIAL-NEVER-OPEN',
  slot: 'active.fixture@example.test',
};
const fixtureCwd = 'C:\\Synthetic Workspace\\项目 A';

const jsonl = (...rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
const frame = (text) => zstdCompressSync(Buffer.from(text), { level: 3 });
const codexMeta = (id, hour, page) => ({
  timestamp: at(hour), type: 'session_meta', ordinal: 0, payload: {
    id, cwd: fixtureCwd, timestamp: at(hour), ...(page && { history_base: { end_ordinal_exclusive: 2 } }),
  },
});
const codexActivity = (hour, ordinal = 1) => ({
  timestamp: at(hour), type: 'response_item', ordinal, payload: {
    type: 'message', role: 'user', content: [{ type: 'input_text', text: sensitive.body }],
  },
});
const dshHeader = (id, version, hour) => ({
  type: 'session', version, id: `session-${id}`, cwd: fixtureCwd, createdAt: eventTime(hour),
});
const dshTitle = (title, hour, seq) => ({ type: 'session/title', seq, time: eventTime(hour), data: { title } });
const dshActivity = (hour, seq) => ({
  type: 'user/message', seq, time: eventTime(hour), data: { content: [{ type: 'text', text: sensitive.body }] },
});
const envelope = (value, schemaVersion = 1) => JSON.stringify({ schemaVersion, value });

// RFC 4648 fixture encoder independent of the production decoder.
function encodeKey(key) {
  const bits = Array.from(Buffer.from(key), (v) => v.toString(2).padStart(8, '0')).join('');
  return (bits.match(/.{1,5}/g) ?? []).map((chunk) =>
    'abcdefghijklmnopqrstuvwxyz234567'[Number.parseInt(chunk.padEnd(5, '0'), 2)]).join('') + '.blob';
}

function put(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

export function createFixture() {
  const base = join(realpathSync(project), '.local', 'qa');
  mkdirSync(base, { recursive: true });
  if (realpathSync(base) !== base) throw new Error('Fixture base must be inside ALL');
  const root = mkdtempSync(join(base, 'all-m1-fixture-'));
  const codex = join(root, 'Codex 样本');
  const dsh = join(root, 'DSH 样本');
  const grok = join(root, 'Grok 样本');
  mkdirSync(join(codex, 'archived_sessions'), { recursive: true });
  const c1 = put(join(codex, 'sessions', '2026', '11', '21', `rollout-${stamp}-${ids.c1}.jsonl`),
    jsonl(codexMeta(ids.c1, 8), codexActivity(9)));
  const c1Page = put(join(dirname(c1), `rollout-${stamp}-${ids.c1}_${ids.page}.jsonl.zst`),
    frame(jsonl(codexMeta(ids.c1, 8, true), codexActivity(12, 2))));
  const c2 = put(join(codex, 'archived_sessions', `rollout-${stamp}-${ids.c2}.jsonl.zst`),
    frame(jsonl(codexMeta(ids.c2, 8), codexActivity(10))));
  const corruptCodex = put(join(codex, 'archived_sessions', `rollout-${stamp}-${ids.bad}.jsonl.zst`), 'invalid zstd stream');
  put(join(codex, 'session_index.jsonl'), jsonl(
    { id: ids.c1, thread_name: '正在进行', updated_at: at(10) },
    { id: ids.c1, thread_name: '旧标题', updated_at: at(8) },
    { id: ids.c2, thread_name: '已经归档', updated_at: at(10) },
  ));
  const d1 = join(dsh, 'sessions', 'synthetic-workspace', `session-${ids.d1}`);
  const d2 = join(dsh, 'sessions', 'synthetic-workspace', `session-${ids.d2}`);
  put(join(d1, 'session.v2.jsonl'), jsonl(dshHeader(ids.d1, 2, 8), dshTitle('旧格式', 18, 0)));
  put(join(d1, 'session.v4.jsonl.zstd'), Buffer.concat([
    frame(jsonl(dshHeader(ids.d1, 4, 8), dshTitle('第一页', 9, 0))),
    frame(jsonl(dshTitle('第二帧的新标题', 10, 1), dshActivity(13, 2))),
  ]));
  put(join(d2, 'session.v4.jsonl'), jsonl(dshHeader(ids.d2, 4, 8), dshActivity(11, 0)));
  const cache = join(grok, 'sand-client-persistence');
  const prefix = `sand.client.slice.account.${encodeURIComponent(sensitive.slot).replaceAll('.', '%2E')}.transcript.replicas.`;
  const marker = put(join(cache, encodeKey('sand.client.slice.client-meta.account-slot')), envelope(sensitive.slot));
  const entry = (hour) => ({ kind: 'message', timestampMs: eventTime(hour), content: sensitive.body, role: 'user' });
  const g1 = put(join(cache, encodeKey(prefix + ids.g1)),
    envelope({ persistedAt: eventTime(23), entries: [entry(11)] }));
  const g2 = put(join(cache, encodeKey(prefix + ids.g2)),
    envelope({ precedingTimestampMs: eventTime(8), entries: [entry(9), entry(12)] }));
  const notSession = put(join(cache, encodeKey('sand.client.slice.account.active.some-other-key')), sensitive.secret);
  const otherAccount = put(join(cache, encodeKey('sand.client.slice.account.other.transcript.replicas.not-selected')),
    envelope({ entries: [entry(17)] }));
  return {
    configs: [
      { provider: 'codex', profile: 'fixtures', root: codex },
      { provider: 'dsh', profile: 'fixtures', root: dsh },
      { provider: 'grokbot', profile: 'fixtures', root: grok },
    ],
    c1, c1Page, c2, corruptCodex, d1, d2, marker, g1, g2, notSession, otherAccount, cache,
    put, frame, jsonl, at, dshHeader, dshActivity, envelope, encodeKey, fixtureCwd,
  };
}
