import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { configureDesktop, startDesktop } from '../dist/desktop/main/desktop.mjs';
import { createFixture } from './fixtures/m1.mjs';

async function probe() {
  const data = process.env.ALL_M5_DATA;
  assert.ok(data);
  const { configs } = createFixture();
  configureDesktop(data);
  // This test exercises source permissions, not OS delivery of a global hotkey.
  // Leave the owner's ALL, foreground window and shortcut registrations alone.
  const noKeys={register:()=>false,unregister:()=>{}};
  const { win } = await startDesktop({ show: false, shortcutPort:noKeys,stewardShortcutPort:noKeys,
    sourcePicker: async (provider) => configs.find((source) => source.provider === provider)?.root ?? null,
  });
  win.webContents.setBackgroundThrottling(false);
  if(process.env.ALL_QA_SCREENSHOT==='1')win.showInactive();
  // A renderer polling setTimeout can be throttled to seconds in an occluded
  // window. Bound it by elapsed time and surface the last step to the parent.
  win.webContents.on('console-message',e=>{if(e.message.startsWith('M5-step:'))console.log(e.message);});
  const call = (expression) => win.webContents.executeJavaScript(expression);
  const helpers = `
    const wait = async (pick,label) => {
      console.info('M5-step: '+label);
      const deadline=Date.now()+8000;
      do { const x=await pick(); if(x) return x; await new Promise(r=>setTimeout(r,45)); } while(Date.now()<deadline);
      throw new Error('M5 UI missing: '+label);
    };
    const click = async (label, root=document) => (await wait(()=>
      [...root.querySelectorAll('button')].find(b=>!b.disabled&&b.textContent.trim()===label), label)).click();
    const status = () => window.allDesktop.getWorkspaceStatus();
    const codexRow = () => document.querySelector('[aria-label="Codex 来源权限"]');
  `;
  const staging = await call(`(async()=>{${helpers}
    const initial=(await status()).sessions;
    (await wait(()=>document.querySelector('.more-nav summary'),'更多')).click();
    await click('会话目录');
    await wait(codexRow,'Codex permission');
    const toggle=await wait(()=>document.querySelector('[aria-label="托盘刷新设置"] input:not(:disabled)'),'tray refresh preference ready');
    if(toggle.checked) throw new Error('Tray refresh must start off');
    toggle.click();
    await wait(async()=>toggle.checked && !toggle.disabled && (await window.allDesktop.sourcePermissions({op:'list'})).trayRefresh===true,'tray preference saved');
    if((await status()).sources!==0) throw new Error('Tray setting granted a source');
    toggle.click();
    await wait(async()=>!toggle.checked && !toggle.disabled && (await window.allDesktop.sourcePermissions({op:'list'})).trayRefresh===false,'tray preference turned off');
    await click('选择目录', codexRow());
    const button = await wait(()=>[...codexRow().querySelectorAll('button')].find(b=>b.textContent==='确认并只读扫描'), 'scope preview');
    button.scrollIntoView({block:'center'});
    const afterPreview=(await status()).sessions;
    return {initial,afterPreview};
  })()`);
  assert.deepEqual(staging, { initial: 0, afterPreview: 0 });
  if (process.env.ALL_QA_SCREENSHOT === '1') {
    await call('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(done,250))))');
    writeFileSync(join(data, 'window.png'), (await win.webContents.capturePage()).toPNG());
  }
  const end = await call(`(async()=>{${helpers}
    await click('确认并只读扫描',codexRow());
    await wait(async()=> (await status()).sessions===2, 'approved worker scan');
    await wait(()=>document.querySelector('.scan-detail summary')?.textContent.includes('4 个文件 / 本轮 2 条'), 'visible count');
    const afterConfirm=(await status()).sessions;
    await click('停用此来源',codexRow());
    await wait(async()=> (await status()).sessions===0, 'unapproved index hidden');
    await wait(()=>codexRow().textContent.includes('未授权'), 'permission revoked UI');
    return {afterConfirm,afterDisable:(await status()).sessions};
  })()`);
  writeFileSync(join(data, 'm5-result.json'), JSON.stringify({ ...staging, ...end }));
  app.quit();
}

void probe().catch((error) => { console.error(error); app.exit(1); });
