import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { configureDesktop, startDesktop } from '../dist/desktop/main/desktop.mjs';
import { createFixture, ids } from './fixtures/m1.mjs';

async function probe() {
  const data = process.env.ALL_M3_DATA;
  assert.ok(data);
  const f = createFixture();
  configureDesktop(data);
  const { win, refresher } = await startDesktop({ fixtureSources: f.configs, show: false });
  assert.equal(await refresher.refresh(), true);
  // The tray deliberately navigates to Hand asynchronously; issuing that
  // command while testing the Items editor can dismiss the form mid-save.
  // M0/A15 cover the tray. Here show the existing test window, without routing.
  if(process.env.ALL_QA_SCREENSHOT==='1')win.showInactive();
  else win.webContents.setBackgroundThrottling(false);
  const run = (js) => win.webContents.executeJavaScript(js);
  const result = await run(`(async () => {
    const delay = (ms = 35) => new Promise(resolve => setTimeout(resolve, ms));
    const wait = async (find, label) => {
      for (let n = 0; n < 80; n++) {
        const element = find();
        if (element) return element;
        await delay();
      }
      throw new Error('UI step missing: ' + label + '; synthetic page: ' + document.body.innerText.slice(-1100));
    };
    const pick = (caption) => [...document.querySelectorAll('button')].find(b => !b.disabled && b.textContent.trim() === caption);
    const click = async (caption) => (await wait(() => pick(caption), caption)).click();
    const setValue = async (id, value) => {
      const el = await wait(() => document.getElementById(id), id);
      const root = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(root, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const create = async (name, life) => {
      await click('新建事项');
      await setValue('item-name', name);
      if (life) {
        document.querySelectorAll('.item-form input[type="checkbox"]')[0].click();
        document.querySelectorAll('.item-form input[type="checkbox"]')[1].click();
      } else {
        await setValue('item-intent', '合成意图：先公开演示，再长期维护。');
        await setValue('item-progress', '合成进展：已确认演示路线。');
        await setValue('item-next', '先核对试用清单');
        await setValue('item-blocker', '待确认试用日期');
      }
      await click('保存事项');
      await wait(() => document.querySelector('#items-heading')?.textContent === name, name);
    };
    (await wait(()=>document.querySelector('.more-nav summary'),'更多')).click();
    await click('事项');
    await create('合成开发事项', false);
    await wait(()=>document.querySelector('.details')?.textContent.includes('待确认试用日期'),'saved local blocker');
    await click('编辑事项');
    await wait(()=>document.getElementById('item-next')?.value==='先核对试用清单','restored plan');
    await setValue('item-next','准备试用说明');
    await setValue('item-blocker','');
    await click('保存事项');
    await wait(()=>{const d=document.querySelector('.details')?.textContent;return d?.includes('准备试用说明')&&!d.includes('待确认试用日期')},'corrected fields');
    await click('返回事项');
    await create('合成现实活动', true);
    await click('返回事项');
    const selected = await wait(() => [...document.querySelectorAll('.item-entry')].find(b => b.textContent.includes('合成开发事项')), 'item picker');
    selected.click();
    await click('绑定会话');
    await setValue('binding-search', '正在进行');
    const codex = await wait(() => [...document.querySelectorAll('.picker button')].find(b => b.textContent.includes('正在进行')), 'Codex');
    codex.click();
    await click('指定接手');
    await wait(() => document.querySelector('.item-block h2')?.textContent === '当前接手：Codex', 'Codex selected');
    const select = document.querySelector('[aria-label="选择要关联的事项"]');
    const choice = [...select.options].find(o => o.textContent === '合成现实活动');
    select.value = choice.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await click('添加关联');
    await click('预览会话定位');
    await wait(() => document.querySelector('.continuation')?.textContent.includes('不会启动 Codex'), 'preview fallback');
    await wait(() => [...document.querySelectorAll('.item-block button')].some(b => b.textContent === '合成现实活动'), 'related activity');
    const state = (await window.allDesktop.workItems({ op:'list', query:'合成开发事项', track:'software' }))[0];
    return { selected: state.takeover.nativeId, preview: 'preview_only',
      created: state.progress.includes('已确认演示路线'), linked: state.related.length === 1 };
  })()`);
  assert.equal(result.selected, ids.c1);
  if (process.env.ALL_QA_SCREENSHOT === '1') {
    await run('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 250))))');
    const screenshot = await win.webContents.capturePage();
    writeFileSync(join(data, 'window.png'), screenshot.toPNG());
  }
  writeFileSync(join(data, 'm3-result.json'), JSON.stringify(result));
  app.quit();
}

void probe().catch((error) => { console.error(error); app.exit(1); });
