import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app } from 'electron';
import { configureDesktop, startDesktop } from '../dist/desktop/main/desktop.mjs';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';

async function probe() {
  const dataDir = process.env.ALL_DATA_DIR;
  assert.ok(dataDir && isAbsolute(dataDir), 'test needs an explicit absolute ALL_DATA_DIR');
  assert.equal(process.env.ALL_M0_FIXTURE, '1');
  assert.ok(['write', 'read', 'audit'].includes(process.env.ALL_M0_OP));
  const resultPath = join(dataDir, 'result.json');
  const dbPath = join(dataDir, 'all.sqlite');
  const fsCalls = [];
  const requests = [];
  configureDesktop(dataDir, (path) => {
    // Record application-level IO as well as enforcing the sandbox expectation.
    assert.equal(resolve(path), dataDir);
    fsCalls.push('mkdir:data');
    mkdirSync(path, { recursive: true });
  });
  const { win, tray, db, requestGate } = await startDesktop({
    show: false,
    io: {
      openDatabase(path) {
        assert.equal(resolve(path), dbPath);
        fsCalls.push('open:all.sqlite');
        return openWorkspace(path);
      },
      observeRequest: (url, allowed) => requests.push({ url, allowed }),
    },
  });
  const sqlite = db.prepare('SELECT sqlite_version() AS version').get().version;
  const before = db.prepare('SELECT value FROM workspace_meta WHERE key = ?').get('qa-marker')?.value ?? null;
  if (process.env.ALL_M0_OP === 'write') {
    db.prepare('INSERT INTO workspace_meta (key, value) VALUES (?, ?)').run('qa-marker', 'synthetic-persistence-73');
  }

  // This executes in the actual renderer on each independent Electron launch.
  const renderer = await win.webContents.executeJavaScript(`
    (async () => {
      const get = () => document.querySelector('[data-ready="yes"]');
      for (let i = 0; !get() && i < 80; i++) {
        await new Promise((done) => setTimeout(done, 50));
      }
      const button = document.querySelector('.status button');
      if (get()) button.click();
      for (let i = 0; !get() && i < 80; i++) {
        await new Promise((done) => setTimeout(done, 25));
      }
      return {
        ready: !!get(),
        sources: document.querySelector('[data-count="sources"]')?.textContent,
        sessions: document.querySelector('[data-count="sessions"]')?.textContent,
        bridge: Object.keys(window.allDesktop || {}),
        require: typeof window.require, process: typeof window.process,
        ipcRenderer: typeof window.ipcRenderer, shell: typeof window.shell,
      };
    })()
  `);
  const prefs = win.webContents.getLastWebPreferences();
  const appRequests = [...requests];
  const deniedSyntheticRequests = process.env.ALL_M0_OP === 'audit' ? [
    'https://qa.invalid/not-sent',
    'http://127.0.0.1/not-sent',
    pathToFileURL(join(dataDir, 'unrelated-private-file.txt')).href,
    'not a URL',
  ].map((sample) => !requestGate(sample)) : [];

  let trayLifecycle;
  if (process.env.ALL_M0_OP === 'audit') {
    assert.equal(tray.isDestroyed(), false);
    tray.emit('click');
    const shownFromTray = win.isVisible();
    if (process.env.ALL_QA_SCREENSHOT === '1') {
      const image = await win.webContents.capturePage();
      writeFileSync(join(dataDir, 'window.png'), image.toPNG());
    }
    win.close();
    trayLifecycle = { shownFromTray, hiddenOnClose: !win.isVisible(), trayStillAlive: !tray.isDestroyed() };
  }

  writeFileSync(resultPath, JSON.stringify({
    electron: process.versions.electron,
    node: process.versions.node,
    sqlite,
    before,
    renderer,
    security: {
      contextIsolation: prefs.contextIsolation,
      sandbox: prefs.sandbox,
      nodeIntegration: prefs.nodeIntegration,
      webviewTag: prefs.webviewTag,
    },
    fsCalls,
    requests: {
      allLocal: appRequests.every(({ url, allowed }) => allowed && url.startsWith('file:')),
      count: appRequests.length,
      deniedSyntheticRequests,
    },
    trayLifecycle,
  }));
  app.quit();
}

void probe().catch((error) => { console.error(error); app.exit(1); });
