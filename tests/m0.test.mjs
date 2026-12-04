import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import electron from 'electron';

const root = fileURLToPath(new URL('../', import.meta.url));
const entry = fileURLToPath(new URL('./electron-probe.mjs', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

function withFixture(fn) {
  const base = join(realpathSync(root), '.local', 'qa');
  mkdirSync(base, { recursive: true });
  if (realpathSync(base) !== base) throw new Error('Fixture base must not point outside the project');
  // Keep the small synthetic result and runtime files as local QA evidence.
  // A Windows IME can keep cache handles open after Electron has exited.
  fn(mkdtempSync(join(base, 'all-m0-fixture-')));
}

function run(fixture, folder, op) {
  const home = join(fixture, 'fake-home');
  const dataDir = join(fixture, folder);
  mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true });
  mkdirSync(join(home, 'AppData', 'Local'), { recursive: true });
  const env = {
    SYSTEMROOT: process.env.SYSTEMROOT,
    WINDIR: process.env.WINDIR,
    COMSPEC: process.env.COMSPEC,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    TMP: fixture,
    TEMP: fixture,
    ALL_DATA_DIR: dataDir,
    ALL_M0_FIXTURE: '1',
    ALL_M0_OP: op,
    ALL_QA_SCREENSHOT: process.env.ALL_QA_SCREENSHOT,
  };
  const launch = spawnSync(electron, [entry], {
    cwd: root, env, encoding: 'utf8', timeout: 25_000,
  });
  assert.ifError(launch.error);
  assert.equal(launch.status, 0, launch.stderr || launch.stdout);
  const result = JSON.parse(readFileSync(join(dataDir, 'result.json'), 'utf8'));
  if (op === 'audit' && process.env.ALL_QA_SCREENSHOT === '1') {
    mkdirSync(join(root, '.local'), { recursive: true });
    copyFileSync(join(dataDir, 'window.png'), join(root, '.local', 'm0-window.png'));
  }
  return result;
}

test('A01: Electron SQLite survives cold restart and isolates another data dir', (t) => {
  withFixture((fixture) => {
    const initial = run(fixture, '测试 A', 'write');
    const replay = run(fixture, '测试 A', 'read');
    const clean = run(fixture, '测试 B', 'read');
    assert.equal(initial.before, null);
    assert.equal(replay.before, 'synthetic-persistence-73');
    assert.equal(clean.before, null);
    for (const result of [initial, replay, clean]) {
      assert.equal(result.electron, manifest.devDependencies.electron);
      assert.match(result.sqlite, /^\d+\.\d+\.\d+$/);
      assert.equal(result.renderer.ready, true);
      assert.equal(result.renderer.sources, '0');
      assert.equal(result.renderer.sessions, '0');
    }
    t.diagnostic(`18 assertions; 3 cold starts; Electron ${initial.electron}; Node ${initial.node}; SQLite ${initial.sqlite}`);
  });
});

test('A02: audited IO, local-only renderer, minimal bridge and tray lifecycle', (t) => {
  withFixture((fixture) => {
    const result = run(fixture, '仅本机', 'audit');
    assert.equal(existsSync(join(root, 'pnpm-lock.yaml')), true);
    assert.deepEqual(result.fsCalls, ['mkdir:data', 'open:all.sqlite']);
    assert.deepEqual(result.security, {
      contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false,
    });
    // Enumerate the two permission-scoped unfinished-task surfaces as well: do
    // not replace this allowlist with "contains", or generic IPC could slip in.
    assert.deepEqual(result.renderer.bridge, ['openLoops','openLoopCount','getWorkspaceStatus', 'refreshDirectory', 'searchTitles',
      'workItems', 'continueItem', 'hand', 'review', 'sourcePermissions', 'onHandRequested',
      'flow', 'returnSuggestions', 'continueSession', 'setFlowTrack', 'steward', 'onStewardFocus', 'onStewardChanged','settlements','dispatch','broadcast','grokSetup','stewardIntent','desktopTask']);
    for (const name of ['require', 'process', 'ipcRenderer', 'shell']) {
      assert.equal(result.renderer[name], 'undefined');
    }
    assert.equal(result.renderer.ready, true);
    assert.equal(result.requests.allLocal, true);
    assert.ok(result.requests.count >= 3, 'must observe document, stylesheet, and JS');
    assert.deepEqual(result.requests.deniedSyntheticRequests, [true, true, true, true]);
    assert.deepEqual(result.trayLifecycle, { shownFromTray: true, hiddenOnClose: true, trayStillAlive: true });
    t.diagnostic(`13 assertions; ${result.requests.count} renderer requests, all local; 4 synthetic requests denied`);
  });
});
