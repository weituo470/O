import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { configureDesktop, startDesktop } from '../dist/desktop/main/desktop.mjs';
import { createFixture, ids } from './fixtures/m1.mjs';

async function probe() {
  const dataDir = process.env.ALL_M2_DATA;
  assert.ok(dataDir);
  const fixture = createFixture();
  const rows = 420;
  for (let i = 0; i < rows; i++) {
    const id = `99999999-9999-4999-8999-${String(i).padStart(12, '0')}`;
    fixture.put(join(fixture.configs[0].root, 'sessions', '2026', '11', '21', `rollout-2026-11-21T08-05-02-${id}.jsonl`),
      fixture.jsonl({ type: 'session_meta', payload: { id, cwd: fixture.fixtureCwd, timestamp: fixture.at(8) } }));
  }
  // A slower first scan makes the launch path observable without a paid request.
  configureDesktop(dataDir);
  const { win, tray, refresher } = await startDesktop({ fixtureSources: fixture.configs, show: false });
  const pending = refresher.refresh();
  assert.equal(refresher.busy, true);
  assert.equal(refresher.refresh(), pending);
  tray.emit('click');
  assert.equal(win.isVisible(), true);
  assert.equal(refresher.busy, true);
  assert.equal(await pending, true);
  const evaluate = (source) => win.webContents.executeJavaScript(source);
  const ipcData = await evaluate(`(async () => {
    const status = await window.allDesktop.getWorkspaceStatus();
    const match = await window.allDesktop.searchTitles('已经归档');
    let badRejected = false;
    try { await window.allDesktop.searchTitles('a'.repeat(257)); } catch { badRejected = true; }
    return { status, match, badRejected };
  })()`);
  assert.equal(ipcData.status.sessions, rows + 6);
  assert.equal(ipcData.status.sources, 3);
  assert.equal(ipcData.match[0].nativeId, ids.c2);
  assert.equal(ipcData.badRejected, true);
  const ui = await evaluate(`(async () => {
    for (let n = 0; n < 70; n++) {
      const nav = [...document.querySelectorAll('nav button')].find(b => b.textContent === '会话目录');
      if (nav) { document.querySelector('.more-nav summary').click(); nav.click(); break; }
      await new Promise(r => setTimeout(r, 50));
    }
    for (let n = 0; n < 70 && !document.getElementById('session-search'); n++) {
      await new Promise(r => setTimeout(r, 50));
    }
    const input = document.getElementById('session-search');
    if (!input) return { matched: false, refreshed: false };
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(input, '已经归档');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const old = (await window.allDesktop.getWorkspaceStatus()).lastRefresh;
    document.querySelector('.status button').click();
    let matched = false, refreshed = false;
    for (let n = 0; n < 70; n++) {
      matched = document.querySelector('.results')?.textContent.includes('已经归档') ?? false;
      refreshed = (await window.allDesktop.getWorkspaceStatus()).lastRefresh > old
        && document.querySelector('[data-count="sessions"]')?.textContent === '${rows + 6}'
        && document.querySelectorAll('.source-line').length === 3
        && !document.querySelector('.status button').disabled;
      if (matched && refreshed) break;
      await new Promise(r => setTimeout(r, 80));
    }
    return { matched, refreshed };
  })()`);
  assert.deepEqual(ui, { matched: true, refreshed: true });
  if (process.env.ALL_QA_SCREENSHOT === '1') {
    await evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 250))))');
    const screenshot = await win.webContents.capturePage();
    writeFileSync(join(dataDir, 'window.png'), screenshot.toPNG());
  }
  writeFileSync(join(dataDir, 'result.json'), JSON.stringify({
    electron: process.versions.electron, total: ipcData.status.sessions, ui, trayDuringRefresh: true,
  }));
  app.quit();
}

void probe().catch((error) => { console.error(error); app.exit(1); });
