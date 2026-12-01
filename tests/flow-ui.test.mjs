// One entry point: Node runs the harness, Electron runs the real app under it.
// No installed Codex, system shortcut, clipboard or user source is required.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const root = dirname(dirname(script));
const names = ['设计时间轴接口', '修复地图筛选组件', '开发地点索引接口',
  '开发离线搜索接口', '虹桥黑客松报名', '复盘我的决策方法', '随手记一件事'];
const projects = ['城市漫游', '城市漫游', '城市漫游', '拾光书架', '周末行程', '每周手记', null];
const dshTitle = '地图轨迹的交互草案';

function createSource(base) {
  const stamp = '2026-11-24T09-00-00';
  const source = join(base, 'synthetic-codex');
  const sessions = join(source, 'sessions', '2026', '11', '24');
  mkdirSync(sessions, { recursive: true });
  const rows = names.map((title, i) => {
    const id = randomUUID();
    const cwd = projects[i] ? join(base, 'projects', projects[i]) : null;
    if (cwd) mkdirSync(cwd, { recursive: true });
    const iso = new Date(Date.UTC(2026, 10, 24, 1, i * 9)).toISOString();
    const line = { type: 'session_meta', timestamp: iso, payload: { id, cwd, timestamp: iso } };
    writeFileSync(join(sessions, `rollout-${stamp}-${id}.jsonl`), JSON.stringify(line) + '\n');
    return { id, cwd, title, iso };
  });
  writeFileSync(join(source, 'session_index.jsonl'), rows.map(r => JSON.stringify({
    id: r.id, thread_name: r.title, updated_at: r.iso,
  })).join('\n') + '\n');
  // Share BOTH cwd and native ID across providers. DSH must be grouped with this
  // project, not merged into/deep-linked as its Codex sibling.
  const dshRoot = join(base, 'synthetic-dsh');
  const folder = join(dshRoot,'sessions','local','session-'+rows[1].id);
  mkdirSync(folder,{ recursive:true });
  const ts = Date.UTC(2026,10,24,1,5);
  writeFileSync(join(folder,'session.v4.jsonl'),[
    { type:'session', version:4, id:'session-'+rows[1].id, cwd:rows[1].cwd, createdAt:ts },
    { type:'session/title', seq:0, time:ts, data:{title:dshTitle} },
  ].map(x => JSON.stringify(x)).join('\n')+'\n');
  return { source, dshRoot, rows };
}

async function nativeProbe() {
  const { app } = await import('electron');
  const { configureDesktop, startDesktop } = await import('../dist/desktop/main/desktop.mjs');
  const base = process.env.ALL_FLOW_UI_DIR;
  assert.ok(base && resolve(base) === base && process.env.HOME === join(base, 'home'));
  const { source, dshRoot, rows } = createSource(base);
  configureDesktop(join(base, 'workspace'));
  const recorded = [], desktops = [];
  const roots = { programFiles: 'C:\\SyntheticProgramFiles', windows: 'C:\\SyntheticWindows' };
  const fakeLaunch = {
    roots, directoryExists: (path) => path === source || rows.some(row => row.cwd === path),
    desktopHome: source,
    async openDesktop(id) {
      const accepted = id !== rows[3].id;
      desktops.push({id, accepted});
      return accepted;
    },
    discover: async () => ({
      codex: win32.join(roots.programFiles, 'WindowsApps', 'OpenAI.Codex_1.2.3.4_x64__2p2nqsd0c76g0', 'app', 'resources', 'codex.exe'),
      terminal: win32.join(roots.programFiles, 'WindowsApps', 'Microsoft.WindowsTerminal_1.2.3.4_x64__8wekyb3d8bbwe', 'wt.exe'),
      powershell: win32.join(roots.windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    }),
    async openTerminal(_wt, _ps, request) { recorded.push(request); return true; },
  };
  const { win, db } = await startDesktop({ show: false,
    sourcePicker: async p => { assert.ok(['codex','dsh'].includes(p)); return p === 'codex' ? source : dshRoot; },
    shortcutPort: { register: () => true, unregister: () => {} },
    launchPorts: fakeLaunch,
  });
  const rendererErrors = [];
  win.webContents.on('render-process-gone', (_event, detail) => rendererErrors.push(detail.reason));
  const call = async (fn,...args) => {
    const r=await win.webContents.executeJavaScript('(async()=>{try{return {ok:true,value:await ('+fn.toString()+')(...'+JSON.stringify(args)+')}}catch(e){return {ok:false,message:String(e?.message||e)}}})()');
    if(!r.ok)throw Error('Synthetic renderer probe failed: '+r.message+' / '+fn.toString().slice(0,190)+' / '+JSON.stringify(args).slice(0,240));
    return r.value;
  };
  const poll = async (fn, label) => {
    for (let i = 0; i < 160; i++) {
      const value = await fn();
      if (value) return value;
      await new Promise(done => setTimeout(done, 50));
    }
    throw new Error('Timed out waiting for ' + label + '\nScreen: ' +
      await call(() => document.body.innerText.slice(0, 1300)));
  };
  const tid = id => `[data-testid="${id}"]`;
  const has = s => call(s => Boolean(document.querySelector(s)?.getClientRects().length), s);
  const wait = s => poll(() => has(s), s);
  const click = async s => {
    await poll(()=>call(s => {
      const el = document.querySelector(s);
      if (!el?.getClientRects().length || el.disabled) return false;
      el.click();return true;
    }, s),'single enabled click '+s);
  };
  const select = async (selector, label) => {
    await poll(() => call((s,l) => [...(document.querySelector(s)?.options ?? [])].some(o => o.textContent.includes(l)), selector, label), label);
    await call((s,l) => {
      const el = document.querySelector(s);
      const option = [...el.options].find(o => o.textContent.includes(l));
      el.value = option.value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, label);
  };
  const chooseTrack = async t => {
    if (!await has(tid('flow-track-'+t))) await click(tid('flow-view-list'));
    const sel = tid('flow-track-'+t);
    await click(sel);
    await poll(() => call(s => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', sel), 'active ' + t);
  };
  const nodes = () => call(s => [...document.querySelectorAll(s)].map(b => b.textContent.trim()), tid('flow-node'));
  const chooseNode = async title => {
    await poll(() => call((s,t) => [...document.querySelectorAll(s)].some(b => b.textContent.includes(t)), tid('flow-node'), title), title);
    await call((s,t) => [...document.querySelectorAll(s)].find(b => b.textContent.includes(t)).click(), tid('flow-node'), title);
    await poll(() => call((s,t) => document.querySelector(s)?.textContent.includes(t), tid('flow-detail'), title), 'node detail ' + title);
  };
  const clickExactButton = async (selector, label) => {
    const found = await poll(() => call((s,l) => {
      const b = [...(document.querySelector(s)?.querySelectorAll('button')??[])].find(b => !b.disabled && b.textContent.trim() === l);
      if (!b || !b.getClientRects().length) return false;
      b.click(); return true;
    }, selector, label), label);
    assert.ok(found);
  };
  const caseResult = {};
  // No programmatic navigation: this must be the *initial* desktop homepage.
  await wait(tid('flow-page'));
  await wait(tid('flow-connect'));
  assert.deepEqual(await nodes(), []);
  for (const t of ['life', 'software', 'metacognition']) {
    await chooseTrack(t); assert.deepEqual(await nodes(), []);
  }
  const count = () => call(async () => (await window.allDesktop.getWorkspaceStatus()).sessions);
  assert.equal(await count(), 0);
  await click(tid('flow-connect'));
  const row = '[aria-label="Codex 来源权限"]';
  await poll(() => call(s => !!document.querySelector(s), row), 'source permission card');
  await call(s => {
    const d = document.querySelector(s).closest('details');
    if (d && !d.open) d.querySelector('summary').click();
  }, row);
  await clickExactButton(row, '选择目录');
  assert.equal(await count(), 0, 'picking directory must not scan');
  await clickExactButton(row, '确认并只读扫描');
  await poll(async () => (await count()) === rows.length, 'all explicitly approved synthetic rows');
  // First consent returns to the home view. Configure a second source the way
  // a user with an existing workspace would, from the session directory.
  await wait(tid('flow-page'));
  await click('.more-nav > summary');
  await clickExactButton('.more-nav', '会话目录');
  const dshRow = '[aria-label="DSH 来源权限"]';
  await wait(dshRow);
  await clickExactButton(dshRow, '选择目录');
  await clickExactButton(dshRow, '确认并只读扫描');
  await poll(async () => (await count()) === rows.length + 1, 'DSH independently authorized');
  await click('#nav-main');
  await wait(tid('flow-page'));
  const memberships = await call(async () => (await window.allDesktop.flow()).lanes.flatMap(lane =>
    lane.projects.flatMap(p => p.sessions.map(s => ({ id:s.nativeId, provider:s.provider, lane:lane.id })))));
  assert.deepEqual(memberships.filter(r => r.id === rows[6].id).map(r => r.lane), ['unassigned']);
  assert.deepEqual(memberships.filter(r => r.id === rows[1].id).map(r => r.provider).sort(), ['codex','dsh']);
  const picker = 'select[aria-label="选择项目"]';
  for (const [lane, project, index] of [['life','周末行程',4], ['metacognition','每周手记',5], ['software','城市漫游',0]]) {
    await chooseTrack(lane);
    await select(picker, project);
    await chooseNode(names[index]);
    assert.ok(!(await nodes()).some(name => name.includes(names[6])), 'uncertain input cannot silently become '+lane);
  }
  assert.equal((await nodes()).length, 4, 'three Codex entries PLUS a distinct cross-tool DSH entry in the same project');
  await chooseNode(dshTitle);
  assert.ok(await call(s => /DSH|DeepSeek/.test(document.querySelector(s).textContent), tid('flow-detail')));
  await chooseNode(names[0]);
  if (process.env.ALL_FLOW_SCREENSHOT === '1') {
    // A permanently hidden HWND may only have its first compositor frame.
    // Briefly show the QA window without focusing it, and await a fresh paint.
    win.showInactive();
    await call(async () => { await document.fonts.ready; await new Promise(done =>
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 200)))); });
    const capture = await win.webContents.capturePage();
    win.hide();
    assert.ok(!capture.isEmpty(), 'native Electron screenshot must be non-empty');
    writeFileSync(join(base,'home-software.png'), capture.toPNG());
  }
  async function assertReachable(selector, text = '') {
    const result = await call((s,t) => {
      const el = [...document.querySelectorAll(s)].find(e => !t || e.textContent.includes(t));
      if (!el) return 'missing';
      el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
      const width = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth > width+1 || b.left < -1 || b.right > width+1) return 'horizontal overflow';
      return b.width > 0 && b.height > 0 && !el.disabled && hit && el.contains(hit) ? 'reachable' : 'hidden or obstructed';
    }, selector, text);
    assert.equal(result,'reachable','narrow window: '+selector+' '+text);
  }
  const verifySelectedOpen = async index => {
    const before = recorded.length, beforeDesktop = desktops.length;
    const accepted = index !== 3;
    await click(tid('flow-continue'));
    await poll(() => desktops.length === beforeDesktop + 1, 'intercepted desktop request for the selected node');
    assert.deepEqual(desktops.at(-1), {id:rows[index].id, accepted});
    await poll(() => call((s, expected) => document.querySelector(s)?.textContent.includes(expected),
      tid('flow-detail')+' [role="status"]', accepted ? '系统已接收桌面打开请求' : '没有自动打开终端'),
    accepted ? 'desktop acceptance receipt rendered' : 'desktop rejection rendered');
    await assertReachable(tid('flow-terminal'));
    await assertReachable(tid('flow-copy')); // Verify the control, do not write to the real clipboard.
    assert.equal(recorded.length, before, 'no automatic terminal request on either desktop outcome');
    await click(tid('flow-terminal'));
    await poll(() => recorded.length === before + 1, 'explicit terminal fallback for the same node');
    assert.equal(desktops.length, beforeDesktop + 1, 'terminal fallback must not re-dispatch the desktop link');
    const req = recorded.at(-1);
    assert.deepEqual(req.args, ['resume', rows[index].id]);
    assert.equal(req.cwd, rows[index].cwd);
    assert.equal(req.codexHome, source);
    assert.ok(req.sourceProfile);
  };
  const originalSize = win.getContentSize();
  win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setSkipTaskbar(true);
  win.showInactive(); // Hidden Chromium may defer native resize/DPI notifications.
  for (const [width, project, index] of [[380, '城市漫游',1],[420,'拾光书架',3]]) {
    win.setContentSize(width, 640);
    try { await poll(() => call(w => Math.abs(innerWidth-w)<=1,width), 'native viewport '+width); }
    catch (error) { throw new Error(`viewport ${width}; Electron content=${win.getContentSize()}; renderer innerWidth=${await call(() => innerWidth)}`, { cause:error }); }
    await select(picker, project);
    await assertReachable(tid('flow-node'), names[index]);
    await chooseNode(names[index]);
    await assertReachable(tid('flow-continue'));
    await verifySelectedOpen(index);
  }
  win.setContentSize(...originalSize);
  await call(() => window.scrollTo(0,0));
  await click(tid('flow-unassigned'));
  await chooseNode(names[6]);
  await click(tid('flow-adjust')+' > summary');
  await click('[data-flow-membership="metacognition"]');
  await click(tid('flow-apply'));
  await poll(() => call(async id => (await window.allDesktop.flow()).lanes
    .find(l => l.id === 'metacognition').projects.some(p => p.sessions.some(s => s.nativeId === id && s.corrected)), rows[6].id),
    'user correction saved in real IPC and SQLite');
  await chooseTrack('metacognition');
  const correctedProject = await call(async id => (await window.allDesktop.flow()).lanes
    .find(l => l.id === 'metacognition').projects.find(p => p.sessions.some(s => s.nativeId === id && s.corrected))?.name, rows[6].id);
  assert.ok(correctedProject);
  await select(picker,correctedProject);
  await chooseNode(names[6]);
  assert.equal(recorded.length, 2, 'exactly two requests, captured locally; no third launch');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM work_item_session').get().n, 0,
    'works before creating or manually binding any work item');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM work_item').get().n, 0);
  // Existing-user compatibility *after* the no-manual-binding workflow above.
  // Prepare a conventional work item through the public bridge; the UI and the
  // intercepted native launcher must respect its declared takeover thereafter.
  const legacyName = '城市漫游交接事项';
  await call(async (title, ids) => {
    const bridge = window.allDesktop;
    const [item] = await bridge.workItems({op:'create', fields:{ name:title, intent:'演示离线浏览', progress:'已有路线草案', tracks:['software'] }});
    const refs = [];
    for (const id of ids) {
      const session = (await bridge.searchTitles(id)).find(s => s.nativeId===id && s.provider==='codex');
      if (!session) throw new Error('missing source session during fixture setup');
      const ref = {provider:session.provider, profile:session.profile,nativeId:session.nativeId};
      await bridge.workItems({op:'bind',id:item.id,session:ref}); refs.push(ref);
    }
    await bridge.workItems({op:'takeover',id:item.id,session:refs[0]});
  },legacyName,[rows[0].id,rows[1].id]);
  // Insert NINE newer, independent source events AFTER declaring the takeover;
  // the old target is now off page one. Do not mock ordering or the projector.
  const folder = join(source, 'sessions', '2026', '11', '24');
  for (let i=0; i<9; i++) {
    const id = randomUUID(), at = new Date(Date.UTC(2026,10,24,3,i)).toISOString();
    writeFileSync(join(folder,`rollout-2026-11-24T11-00-00-${id}.jsonl`), JSON.stringify({
      type:'session_meta',timestamp:at,payload:{ id,cwd:rows[0].cwd,timestamp:at },
    })+'\n');
    appendFileSync(join(source,'session_index.jsonl'), JSON.stringify({id, thread_name:'新增路线草案 '+(i+1), updated_at:at})+'\n');
  }
  await click('.status button');
  await poll(async () => (await count()) === rows.length + 10, 'newer source events indexed');
  await chooseTrack('software');
  await select(picker,legacyName);
  await poll(() => call((s,t) => { const el=document.querySelector(s); return el?.textContent.includes(t) && el.textContent.includes('接手会话'); },
    tid('flow-detail'),names[0]), 'older declared takeover displayed by default');
  assert.ok(await call(() => !document.querySelector('[aria-label="较新的节点"]').disabled), 'older takeover auto-pages to its location');
  await verifySelectedOpen(0); // do not choose a node manually here
  await click('[aria-label="较新的节点"]');
  const picked = await call(() => document.querySelector('[data-testid="flow-node"][aria-pressed="true"]').dataset.nodeId);
  assert.ok(picked);
  await click('.status button');
  await poll(() => call(async () => !(await window.allDesktop.getWorkspaceStatus()).refreshing), 'refresh ended');
  assert.equal(await call(() => document.querySelector('[data-testid="flow-node"][aria-pressed="true"]').dataset.nodeId),
    picked,'refresh did not reset the user-selected node to the takeover');
  assert.deepEqual(rendererErrors, []);
  Object.assign(caseResult, { sessionCount: await count(), launches: recorded.length,
    desktopReceipts:desktops.map(d => d.accepted), unknownFound: true });
  writeFileSync(join(base,'result.json'), JSON.stringify(caseResult));
  app.quit();
}

if (process.versions.electron) {
  const { app } = await import('electron');
  void nativeProbe().catch(e => { console.error(e); app.exit(1); });
} else {
  const { default: test } = await import('node:test');
  const { default: bin } = await import('electron');
  test('flow: permission -> automatic lanes/project timeline -> exact node continuation, via native Electron', t => {
    const folder = realpathSync(tmpdir());
    const base = mkdtempSync(join(folder, 'all-flow-ui-'));
    t.after(() => {
      const actual = realpathSync(base);
      assert.ok(dirname(actual) === folder && /^all-flow-ui-[a-z0-9]+$/i.test(basename(actual)) && actual === base);
      try { rmSync(actual, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
      catch (error) {
        // Some Windows IMEs continue to lock files below the throwaway HOME.
        // Never force-close another process or expand the cleanup boundary.
        if (!['EPERM','EBUSY','ENOTEMPTY'].includes(error.code)) throw error;
        t.diagnostic('OS kept a transient profile lock; synthetic TEMP directory retained: '+actual);
      }
    });
    const home = join(base, 'home');
    const local = join(home,'AppData','Local');
    const roaming = join(home,'AppData','Roaming');
    const temp = join(base, 'temp');
    for (const path of [temp, local, roaming]) mkdirSync(path,{ recursive:true });
    const screenshot = process.env.ALL_FLOW_SCREENSHOT === '1';
    const result = spawnSync(bin, [script], {
      cwd: root, encoding:'utf8', timeout:90000, windowsHide:true,
      env: {
        SYSTEMROOT:process.env.SYSTEMROOT, WINDIR:process.env.WINDIR, COMSPEC:process.env.COMSPEC,
        HOME:home, USERPROFILE:home, APPDATA:roaming, LOCALAPPDATA:local,
        TEMP:temp, TMP:temp, ALL_FLOW_UI_DIR:base, ALL_FLOW_SCREENSHOT:screenshot ? '1' : '0',
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status,0,result.stderr || result.stdout);
    assert.deepEqual(JSON.parse(readFileSync(join(base,'result.json'),'utf8')),
      {sessionCount:names.length+10,launches:3,desktopReceipts:[true,false,true],unknownFound:true});
    if (screenshot) {
      const assets = join(root, 'docs','qa','assets');
      mkdirSync(assets,{ recursive:true });
      copyFileSync(join(base,'home-software.png'),join(assets,'flow-home-software.png'));
    }
    t.diagnostic('Native renderer/worker/IPC. Isolated 2-source fixture; 380/420px continue/terminal/copy controls reachable; accepted and rejected desktop receipts do not start a terminal; three explicit terminal requests preserve selected UUID/cwd; off-page takeover and refresh preserved; no source app or clipboard touched.');
  });
}
