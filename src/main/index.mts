import { app, dialog } from 'electron';
import { configureDesktop, startDesktop } from './desktop.mjs';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import type { SourceConfig } from './sources/contracts.mjs';

async function main() {
  app.setName('O');
  const bundledDemo = join(app.getAppPath(), 'demo');
  const guided = process.argv.includes('--guided-demo');
  const requestedDemo = guided || process.argv.includes('--demo');
  if (requestedDemo && (!app.isPackaged || !existsSync(bundledDemo))) throw new Error('Demo resources unavailable');
  const demo = requestedDemo;
  const fixtureSources: SourceConfig[] | undefined = demo ? [
    { provider: 'codex', profile: 'demo', root: join(bundledDemo, 'codex') },
    { provider: 'dsh', profile: 'demo', root: join(bundledDemo, 'dsh') },
    { provider: 'grokbot', profile: 'demo', root: join(bundledDemo, 'grokbot') },
  ] : undefined;
  // The old folder is a data identity, not a brand. Resolve it only when the
  // caller has not supplied an isolated profile (whose KnownFolder may not exist).
  configureDesktop(process.env.ALL_DATA_DIR || join(app.getPath('appData'),demo?'ALL-Demo':'ALL'));
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  // No executable, path or argument comes from the renderer. The child uses
  // a separate database/single-instance lock; no authorizations cross over.
  const openDemo = !demo && app.isPackaged && existsSync(bundledDemo) ? () => {
    const child = spawn(process.execPath, ['--guided-demo'], { cwd: app.getAppPath(),
      env:{ ...process.env, ALL_DATA_DIR: app.getPath('userData') + '-Demo' },
      detached:true, stdio:'ignore', windowsHide:false, shell:false });
    return new Promise<void>((resolve,reject) => {
      child.once('error',reject); child.once('spawn',()=>{ child.unref(); resolve(); });
    });
  } : undefined;
  const { win } = await startDesktop({ fixtureSources, openDemo,show:!process.argv.includes('--background'),
    ...(guided ? {shortcutPort:{register:()=>false,unregister:()=>{}}} : {}) });
  if (guided) win.once('close', () => setImmediate(() => app.quit()));
  app.on('second-instance', () => {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

void main().catch(() => {
  dialog.showErrorBox('O', '无法打开本地工作区。请确认数据目录可写，然后重新启动。');
  app.exit(1);
});
