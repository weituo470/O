import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import electron from 'electron';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';
import { scanIntoIndex, IndexReader } from '../dist/desktop/main/index/store.mjs';
import { ItemStore } from '../dist/desktop/main/items/store.mjs';
import {FlowStore} from '../dist/desktop/main/items/flow.mjs';
import {buildPrompt,prepareBrief} from '../dist/desktop/main/steward.mjs';
import { makeContinuation, terminalArgs } from '../dist/desktop/main/launch/codex.mjs';
import { createFixture, ids } from './fixtures/m1.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const item = (name, tracks = ['software']) => ({
  op: 'create', fields: { name, tracks, intent: '公开演示；后续持续研发。', progress: '已确认：保留原方案。' },
});
const identity = ({ provider, profile, nativeId }) => ({ provider, profile, nativeId });

test('local handoff fields distinguish omission and clearing, and never enter automatic model context',()=>{
  const db=openWorkspace(':memory:');
  try{
    const store=new ItemStore(db),base=item('潮汐'),fields=base.fields;
    const [i]=store.execute({...base,fields:{...fields,nextStep:'handoff-local-sentinel',blocker:'blocker-local-sentinel'}});
    const old=store.execute({op:'update',id:i.id,fields:{...fields,progress:'有进展'}})[0];
    assert.equal(old.nextStep,'handoff-local-sentinel');assert.equal(old.blocker,'blocker-local-sentinel');
    const prompt=buildPrompt(prepareBrief(new FlowStore(db,()=>[]).snapshot(),[],'潮汐'));
    assert.ok(prompt.includes('潮汐'));assert.doesNotMatch(prompt,/handoff-local-sentinel|blocker-local-sentinel/);
    assert.throws(()=>store.execute({op:'update',id:i.id,fields:{...fields,blocker:null}}));
    assert.throws(()=>store.execute({op:'update',id:i.id,fields:{...fields,nextStep:'a'.repeat(4001)}}));
    const edit=store.execute({op:'update',id:i.id,fields:{...fields,nextStep:'复测',blocker:''}})[0];
    assert.equal(edit.nextStep,'复测');assert.equal(edit.blocker,'');
    assert.equal(store.execute({op:'update',id:i.id,fields:{...fields,nextStep:' '}})[0].nextStep,'');
  }finally{db.close()}
});

test('A10: explicit handoff survives Grok activity, restart, shared tracks, and linked real-world item', (t) => {
  const f = createFixture();
  const path = join(dirname(f.configs[0].root), 'm3-items.sqlite');
  let db = openWorkspace(path);
  try {
    scanIntoIndex(db, f.configs);
    let store = new ItemStore(db);
    const distinct = randomUUID().slice(0, 8);
    const [initial] = store.execute(item('随机事项 ' + distinct, ['software', 'metacognition']));
    const [life] = store.execute(item('合成现实活动 ' + distinct, ['life']));
    const id = initial.id;
    const reader = new IndexReader(db);
    const codex = identity(reader.search('正在进行')[0]);
    const grok = identity(reader.search('').find((row) => row.nativeId === ids.g1));
    assert.equal(store.read(life.id).sessions.length, 0);
    assert.throws(() => store.execute({ op: 'takeover', id, session: codex }), /bound session/);
    for (const session of [codex, grok]) store.execute({ op: 'bind', id, session });
    assert.equal(store.read(id).takeover, null, 'binding alone does not choose a takeover');
    assert.deepEqual(store.execute({ op: 'takeover', id, session: grok })[0].takeover, grok);
    assert.deepEqual(store.execute({ op: 'takeover', id, session: codex })[0].takeover, codex);
    store.execute({ op: 'link', id, other: life.id });
    store.execute({ op: 'link', id: life.id, other: id });
    const confirmed = '已确认：准备演示，不把新消息当作进展。';
    store.execute({ op: 'update', id, fields: { ...initial, progress: confirmed } });
    const { updatedAt } = store.read(id);
    f.put(f.g1, f.envelope({ entries: [{ kind: 'message', timestampMs: Date.parse(f.at(21)), content: '不持久化的样本' }] }));
    assert.equal(scanIntoIndex(db, f.configs).bodyReads, 1);
    db.close();
    db = openWorkspace(path);
    store = new ItemStore(db);
    const current = store.read(id);
    assert.deepEqual(current.takeover, codex);
    assert.equal(current.sessions[0].provider, 'grokbot', 'Grok newer without taking over');
    assert.equal(current.sessions[0].updatedAt, f.at(21));
    assert.equal(current.updatedAt, updatedAt, 'refresh only updates session observations');
    assert.equal(current.progress, confirmed);
    assert.equal(current.intent, initial.intent);
    assert.deepEqual(current.related.map((x) => x.id), [life.id], 'symmetric relation is unique');
    assert.deepEqual(store.list(distinct, 'software').map((r) => r.id), [id]);
    assert.deepEqual(store.list(distinct, 'metacognition').map((r) => r.id), [id]);
    assert.deepEqual(store.list(distinct, 'life').map((r) => r.id), [life.id]);
    const [detached] = store.execute({ op: 'unbind', id, session: codex });
    assert.equal(detached.takeover, null, 'unbinding clears takeover and never switches to Grok');
    assert.equal(new IndexReader(db).search('正在进行')[0].nativeId, codex.nativeId);
    store.execute({ op: 'remove', id: life.id });
    assert.deepEqual(store.read(id).related, []);
    store.execute({ op: 'remove', id });
    assert.deepEqual(store.list(), []);
    assert.equal(new IndexReader(db).status().sessions, 6, 'item removal does not delete source index rows');
  } finally { if (db.isOpen) db.close(); }
  t.diagnostic('Grok → Codex persists after Grok-only update and reopen; tracks resolve same ID; deleting work item does not erase source');
});

function launcher() {
  const cwd = "C:\\项目目录\\含 空格; & $() O'Brien";
  const home = "D:\\原 Codex\\含 空格; & O'Brien";
  const executable = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1117.4957.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe';
  const terminal = 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.25.3131.0_x64__8wekyb3d8bbwe\\wt.exe';
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const sources = [{ provider: 'codex', profile: 'source-A', root: home }];
  const target = {
    provider: 'codex', profile: 'source-A', configuredProfile: 'source-A', nativeId: ids.c1,
    title: '合成会话', cwd, stale: false, inactive: false, canResume: true,
  };
  const calls = [];
  const ports = {
    roots: { programFiles: 'C:\\Program Files', windows: 'C:\\Windows' },
    directoryExists: (path) => [home, cwd].includes(path),
    discover: async () => ({ codex: executable, terminal, powershell }),
    openTerminal: async (...args) => { calls.push(args); return true; },
  };
  return { cwd, home, executable, terminal, powershell, sources, target, calls, ports };
}

test('A11: exact two thread IDs, original root and literal exotic Windows paths in launcher request', async (t) => {
  const f = launcher();
  const resume = makeContinuation(f.sources, f.ports);
  for (const id of [ids.c1, ids.c2]) {
    const request = await resume({ ...f.target, nativeId: id }, 'open');
    assert.deepEqual(request, { outcome: 'requested', reason: 'terminal_requested', fallback: null });
  }
  assert.equal(f.calls.length, 2);
  for (const [i, thread] of [ids.c1, ids.c2].entries()) {
    const [terminal, shell, request] = f.calls[i];
    assert.equal(terminal, f.terminal);
    assert.equal(shell, f.powershell);
    assert.deepEqual(request, { executable: f.executable, args: ['resume', thread], cwd: f.cwd,
      codexHome: f.home, sourceProfile: 'source-A' });
    const args = terminalArgs(shell, request);
    assert.ok(!args.some((a) => a.includes(';') || a.includes(thread) || a.includes(f.cwd)));
    const runner = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    const data = runner.match(/FromBase64String\('([A-Za-z\d+/=]+)'\)/)?.[1];
    assert.deepEqual(JSON.parse(Buffer.from(data, 'base64').toString('utf8')), request);
    assert.match(runner, /Set-Location -LiteralPath \$job\.cwd/);
    assert.match(runner, /\[Diagnostics\.Process\]::Start\(\$start\)/);
    assert.match(runner, /\$start\.FileName = \$job\.executable/);
    assert.doesNotMatch(runner, /--last|Invoke-Expression|& cmd/);
  }
  t.diagnostic('two original thread IDs; no prompt, fallback thread, loose PATH executable or raw interpolation into terminal command syntax');
});

test('A12: reasoned fallback paths never launch default/new threads or other tools', async (t) => {
  const f = launcher();
  const { sources, ports, target } = f;
  const resume = makeContinuation(sources, ports);
  for (const [changed, reason] of [
    [{ stale: true }, 'stale_source'], [{ inactive: true }, 'inactive_account'],
    [{ cwd: 'C:\\missing' }, 'invalid_location'], [{ cwd: '\\\\server\\folder' }, 'invalid_location'],
    [{ nativeId: 'not-a-uuid' }, 'invalid_thread_id'],
    [{ profile: 'source-B' }, 'missing_source'], [{ provider: 'grokbot' }, 'grok_reference'],
    [{ provider: 'dsh' }, 'dsh_reference'],
  ]) {
    const result = await resume({ ...target, ...changed }, 'open');
    assert.notEqual(result.outcome, 'requested');
    assert.equal(result.reason, reason);
    if (reason !== 'inactive_account') assert.match(result.fallback, reason === 'grok_reference' ? /Bot ID：/ : /会话 ID：/);
  }
  assert.equal((await resume(null, 'open')).reason, 'missing_takeover');
  assert.equal((await makeContinuation(sources, ports, true)(target, 'open')).reason, 'preview_only');
  const missing = await makeContinuation(sources, {
    ...ports, discover: async () => ({ terminal: f.terminal, powershell: f.powershell, codex: null }),
  })(target, 'open');
  assert.equal(missing.reason, 'codex_unavailable');
  assert.match(missing.fallback, /codex resume '11111111/);
  assert.match(missing.fallback, /O''Brien/);
  assert.match(missing.fallback, /previousHome/);
  const untrusted = await makeContinuation(sources, {
    ...ports, discover: async () => ({ terminal: f.terminal, powershell: f.powershell, codex: 'C:\\项目目录\\codex.exe' }),
  })(target, 'open');
  assert.equal(untrusted.reason, 'codex_unavailable');
  for (const unsafe of [null, 'C:\\tmp\\wt.exe']) {
    const noTerminal = await makeContinuation(sources, {
      ...ports, discover: async () => ({ terminal: unsafe, powershell: f.powershell, codex: f.executable }),
    })(target, 'open');
    assert.equal(noTerminal.reason, 'terminal_unavailable');
    assert.ok(noTerminal.fallback.includes(f.executable));
  }
  assert.equal((await resume(target, 'copy')).reason, 'manual_command');
  assert.deepEqual(f.calls, [], 'all failure/preview/copy branches must avoid launch');
  const error = await makeContinuation(sources, { ...ports, openTerminal: async () => false })(target, 'open');
  assert.equal(error.reason, 'launch_failed');
  t.diagnostic('invalid paths, offline source, malformed thread ID, missing/unsafe binary, terminal failure and non-Codex fallbacks covered');
});

test('M3 desktop integration: create, bind, choose and preview continuation through the rendered UI', (t) => {
  const f = createFixture();
  const data = join(dirname(f.configs[0].root), 'm3-desktop');
  const home = join(data, 'synthetic-home');
  for (const p of [home, join(home, 'Roaming'), join(home, 'Local')]) mkdirSync(p, { recursive: true });
  const child = spawnSync(electron, [join(root, 'tests/m3-desktop.mjs')], {
    cwd: root, encoding: 'utf8', timeout: 40_000,
    env: {
      SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR, COMSPEC: process.env.COMSPEC,
      APPDATA: join(home, 'Roaming'), LOCALAPPDATA: join(home, 'Local'),
      USERPROFILE: home, HOME: home, TMP: home, TEMP: home,
      ALL_M3_DATA: data, ALL_QA_SCREENSHOT: process.env.ALL_QA_SCREENSHOT,
    },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const result = JSON.parse(readFileSync(join(data, 'm3-result.json'), 'utf8'));
  assert.deepEqual(result, { selected: ids.c1, preview: 'preview_only', created: true, linked: true });
  if (process.env.ALL_QA_SCREENSHOT === '1') copyFileSync(join(data, 'window.png'), join(root, '.local', 'm3-window.png'));
  t.diagnostic('real Electron UI/preload/SQLite; no genuine Codex execution');
});
