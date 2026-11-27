import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import electron from 'electron';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';
import { SourceRegistry } from '../dist/desktop/main/sources/permissions.mjs';
import { IndexReader, scanIntoIndex } from '../dist/desktop/main/index/store.mjs';
import { ItemStore } from '../dist/desktop/main/items/store.mjs';
import { createFixture, ids } from './fixtures/m1.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('M5 preflight: empty until explicit consent, scopes/tokens and disabled data behavior', async (t) => {
  const fixture = createFixture();
  const dbPath = join(dirname(fixture.configs[0].root), 'm5.sqlite');
  let db = openWorkspace(dbPath);
  try {
    const registry = new SourceRegistry(db);
    const reader = new IndexReader(db);
    const items = new ItemStore(db);
    let scope = [];
    let refreshes = 0;
    let paused = false;
    const control = {
      async quiesce() { assert.equal(paused, false); paused = true; },
      replaceSources(next) { assert.equal(paused, true); paused = false; scope = next; },
      async refresh() { assert.equal(paused, false); refreshes++; scanIntoIndex(db, scope); return true; },
    };
    const choose = async (provider) => fixture.configs.find((s) => s.provider === provider).root;
    const run = (input) => registry.execute(input, control, choose);
    assert.deepEqual((await run({ op: 'list' })).enabled, []);
    assert.equal(reader.status().sessions, 0);
    const draft = (await run({ op: 'pick', provider: 'codex' })).draft;
    assert.equal(refreshes, 0);
    assert.equal(reader.status().sessions, 0);
    await assert.rejects(run({ op: 'enable', provider: 'codex', root: draft.directory }), /selection expired/);
    await assert.rejects(run({ op: 'enable', provider: 'grokbot', token: draft.token }), /selection expired/);
    await run({ op: 'cancel', provider: 'codex' });
    await assert.rejects(run({ op: 'enable', provider: 'codex', token: draft.token }), /selection expired/);
    await assert.rejects(registry.execute({ op: 'pick', provider: 'codex' }, control,
      async () => parse(fixture.configs[0].root).root), /whole drive/);

    const alias = join(dirname(fixture.configs[0].root), 'junction');
    symlinkSync(fixture.configs[0].root, alias, 'junction');
    const unsafe = (await registry.execute({ op: 'pick', provider: 'codex' }, control, async () => alias)).draft;
    await assert.rejects(run({ op: 'enable', provider: 'codex', token: unsafe.token }), /unsafe_root/);
    assert.equal(refreshes, 0);
    const originalId = new Map();
    for (const config of fixture.configs) {
      const candidate = await run({ op: 'pick', provider: config.provider });
      const confirmed = await run({ op: 'enable', provider: config.provider, token: candidate.draft.token });
      assert.equal(confirmed.enabled.find((e) => e.provider === config.provider).directory, config.root);
      originalId.set(config.provider, registry.enabled().find((s) => s.provider === config.provider).profile);
      await assert.rejects(run({ op: 'enable', provider: config.provider, token: candidate.draft.token }), /selection expired/);
    }
    assert.equal(refreshes, 3);
    assert.equal(reader.status().sessions, 6);
    const snapshots = reader.status().details.map(({ provider, files, observed }) => [provider, files.discovered, observed]);
    assert.deepEqual(snapshots, [['codex', 4, 2], ['dsh', 3, 2], ['grokbot', 4, 2]]);
    const codex = reader.search(ids.c2).find((s) => s.provider === 'codex');
    assert.equal(codex.archived, true);
    assert.equal(codex.compressed, true);
    assert.equal(reader.search(ids.d1).find((s) => s.provider === 'dsh').compressed, true);
    assert.equal(reader.search(ids.g2)[0].visibility, 'local-partial');

    const [item] = items.execute({ op: 'create', fields: { name: '合成验证', intent: '', progress: '', tracks: ['software'] } });
    items.execute({ op: 'bind', id: item.id, session: codex });
    items.execute({ op: 'takeover', id: item.id, session: codex });
    await run({ op: 'disable', provider: 'codex' });
    assert.equal(refreshes, 3, 'disable is not a scan');
    assert.equal(scope.some((s) => s.provider === 'codex'), false);
    assert.equal(reader.status().sessions, 4);
    assert.equal(reader.search(ids.c2).some((s) => s.provider === 'codex'), false);
    assert.equal(items.read(item.id).sessions[0].inactive, true);
    assert.equal(items.read(item.id).takeover.nativeId, ids.c2, 'keep but do not auto-reroute the binding');
    assert.equal(items.location(item.id).inactive, true);
    db.close();
    db = openWorkspace(dbPath);
    const resumed = new SourceRegistry(db);
    assert.deepEqual(resumed.enabled().map((x) => x.provider), ['dsh', 'grokbot']);
    // Restore the same explicitly chosen folder and verify identity survives.
    const restore = (await resumed.execute({ op: 'pick', provider: 'codex' }, control, choose)).draft;
    await resumed.execute({ op: 'enable', provider: 'codex', token: restore.token }, control, choose);
    assert.equal(resumed.enabled().find((s) => s.provider === 'codex').profile, originalId.get('codex'));
    assert.equal(new IndexReader(db).status().sessions, 6);
    assert.equal(new ItemStore(db).location(item.id).inactive, false);
  } finally { if (db.isOpen) db.close(); }
  t.diagnostic('confirm/cancel/replay/wrong-provider denied; 3 scoped sources, baseline 6 rows; off hides 2 rows, same directory rebind retains identity');
});

test('M5 preflight: real Electron permission screen, explicit confirm and stop using synthetic chooser', (t) => {
  const dir = dirname(createFixture().configs[0].root);
  const data = join(dir, 'm5-data');
  const home = join(dir, 'dummy-home');
  for (const p of [home, join(home, 'Roaming'), join(home, 'Local')]) mkdirSync(p, { recursive: true });
  const child = spawnSync(electron, [join(root, 'tests/m5-desktop.mjs')], {
    cwd: root, encoding: 'utf8', timeout: 45000,
    env: { SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR, COMSPEC: process.env.COMSPEC,
      HOME: home, USERPROFILE: home, APPDATA: join(home, 'Roaming'), LOCALAPPDATA: join(home, 'Local'), TMP: home, TEMP: home,
      ALL_M5_DATA: data, ALL_QA_SCREENSHOT: process.env.ALL_QA_SCREENSHOT },
  });
  assert.equal(child.status, 0, [child.error?.message,child.stdout,child.stderr].filter(Boolean).join('\n'));
  const record = JSON.parse(readFileSync(join(data, 'm5-result.json'), 'utf8'));
  assert.deepEqual(record, { initial: 0, afterPreview: 0, afterConfirm: 2, afterDisable: 0 });
  if (process.env.ALL_QA_SCREENSHOT === '1') copyFileSync(join(data, 'window.png'), join(root, '.local', 'm5-permission.png'));
  t.diagnostic('Electron main↔preload↔renderer and worker: preview 0, confirm 2, disable 0; no real directory or session opened');
});
