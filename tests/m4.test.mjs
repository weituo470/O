import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openWorkspace } from '../dist/desktop/main/db/workspace.mjs';
import { ItemStore } from '../dist/desktop/main/items/store.mjs';
import { ReviewStore } from '../dist/desktop/main/items/review.mjs';
import { IndexReader, scanIntoIndex } from '../dist/desktop/main/index/store.mjs';
import { HandShortcut } from '../dist/desktop/main/shortcut.mjs';
import { createFixture, ids } from './fixtures/m1.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sleep = (ms = 80) => new Promise((resolve) => setTimeout(resolve, ms));
const wait = async (get, description, ms = 9000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const value = await get();
    if (value) return value;
    await sleep();
  }
  throw new Error('Timed out: ' + description);
};
const safeItem = (name) => ({ op: 'create', fields: { name, intent: '独立保留的意图', progress: '', tracks: ['software'] } });

test('A13: shortcut conflict preserves existing key; pin/hide/search/restore retains one item', (t) => {
  const fixture = createFixture();
  const db = openWorkspace(join(dirname(fixture.configs[0].root), 'pin.sqlite'));
  try {
    const store = new ItemStore(db);
    const [item] = store.execute(safeItem('手边功能验收'));
    assert.equal(item.atHand, false);
    assert.equal(store.execute({ op: 'hand', id: item.id, enabled: true })[0].atHand, true);
    assert.equal(store.execute({ op: 'hand', id: item.id, enabled: false })[0].atHand, false);
    assert.equal(store.list('功能验收')[0].id, item.id);
    assert.equal(store.execute({ op: 'hand', id: item.id, enabled: true })[0].id, item.id);
    let opens = 0;
    const active = new Map();
    const port = { register(key, cb) {
      if (key === 'Ctrl+Alt+Space') return false;
      active.set(key, cb); return true;
    }, unregister(key) { active.delete(key); } };
    const keys = new HandShortcut(db, port, () => opens++);
    assert.deepEqual(keys.status(), { preferred: 'Ctrl+Alt+Space', conflict: true, active: null });
    assert.equal(keys.trySet('Ctrl+Alt+J').active, 'Ctrl+Alt+J');
    active.get('Ctrl+Alt+J')();
    assert.equal(opens, 1);
    assert.equal(keys.trySet('Ctrl+Alt+Space').active, 'Ctrl+Alt+J');
    assert.equal(keys.status().conflict, true);
    keys.stop();
    assert.equal(active.size, 0);
    const reopened = new HandShortcut(db, port, () => {});
    assert.equal(reopened.status().active, 'Ctrl+Alt+J');
    reopened.stop();
  } finally { db.close(); }
  t.diagnostic('simulated unavailable accelerator, stable pinned item and persisted shortcut; see packaged A15 for the physical key result');
});

function diskHashes(roots) {
  const entries = [];
  function walk(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else entries.push([full, createHash('sha256').update(readFileSync(full)).digest('hex')]);
    }
  }
  for (const config of roots) walk(config.root);
  return entries.sort();
}

test('A14: preserve/reject/approve typed candidates and suppress forgotten session through concurrent refresh/reopen', (t) => {
  const f = createFixture();
  const path = join(dirname(f.configs[0].root), 'review.sqlite');
  let db = openWorkspace(path);
  try {
    scanIntoIndex(db, f.configs);
    let items = new ItemStore(db), reviews = new ReviewStore(db);
    const [project] = items.execute(safeItem('事项甲'));
    const [other] = items.execute(safeItem('事项乙'));
    const id = project.id;
    for (const [body, kept] of [['拒绝后保留的碎片', false], ['获准清除的碎片', false], ['重要的临时笔记', true]]) {
      items.execute({ op: 'note', id, body, kept });
    }
    assert.deepEqual(reviews.list(), []);
    items.execute({ op: 'closed', id, enabled: true });
    const notes = reviews.list();
    assert.deepEqual(notes.map((n) => n.label), ['拒绝后保留的碎片', '获准清除的碎片']);
    assert.ok(notes.every((n) => n.reason.includes('未标为保留')));
    reviews.execute({ ...notes[0], op: 'reject' });
    db.close();
    db = openWorkspace(path);
    items = new ItemStore(db); reviews = new ReviewStore(db);
    assert.equal(items.list('拒绝后保留')[0].notes.find(n => n.id === notes[0].id).review, 'rejected');
    items.execute({ op: 'closed', id, enabled: false });
    items.execute({ op: 'closed', id, enabled: true });
    assert.deepEqual(reviews.list().map(n => n.id), [notes[1].id]);
    reviews.execute({ ...reviews.list()[0], op: 'approve' });
    assert.deepEqual(items.list('获准清除'), []);
    assert.ok(items.read(id).notes.some((n) => n.kept));

    const reader = new IndexReader(db);
    const session = reader.search('正在进行')[0];
    for (const target of [id, other.id]) items.execute({ op: 'bind', id: target, session });
    items.execute({ op: 'takeover', id, session });
    const [review] = reviews.execute({ op: 'propose', session });
    assert.equal(review.affected.length, 2);
    assert.equal(review.affected.find((x) => x.itemId === id).takeover, true);
    assert.ok(reader.search('正在进行').length, 'proposal does not delete');
    items.execute({ op: 'takeover', id: other.id, session });
    assert.throws(() => reviews.execute({ ...review, op: 'approve' }), /Review changed/);
    assert.equal(reader.search('正在进行').length, 1);

    // Force pending record/title projection before the user's decision. Both
    // DB changes and cache writes in the scanner must match the newer tombstone.
    appendFileSync(join(f.configs[0].root, 'session_index.jsonl'), f.jsonl(
      { id: ids.c1, thread_name: '获准遗忘的标题', updated_at: f.at(22) },
    ));
    appendFileSync(f.c1, f.jsonl({ type: 'event_msg', timestamp: f.at(22), payload: { type: 'task_complete' } }));
    const before = diskHashes(f.configs);
    const fresh = reviews.list()[0];
    assert.equal(fresh.affected.filter((a) => a.takeover).length, 2);
    assert.equal(scanIntoIndex(db, f.configs, {
      afterScan: () => reviews.execute({ ...fresh, op: 'approve' }),
    }).observedSessions, 5);
    assert.deepEqual(items.read(id).sessions, []);
    assert.equal(items.read(id).takeover, null);
    assert.equal(items.read(other.id).takeover, null);
    db.close();
    db = openWorkspace(path);
    assert.equal(scanIntoIndex(db, f.configs).observedSessions, 5);
    assert.equal(scanIntoIndex(db, f.configs).bodyReads, 0);
    assert.deepEqual(new IndexReader(db).search('获准遗忘的标题'), []);
    assert.equal(new IndexReader(db).status().sessions, 5);
    const cache = JSON.stringify(db.prepare('SELECT * FROM index_file_projection').all());
    assert.ok(!cache.includes(ids.c1) && !cache.includes('获准遗忘的标题'));
    assert.match(db.prepare('SELECT fingerprint FROM forgotten_session').get().fingerprint, /^[a-f0-9]{64}$/);
    assert.equal(new ItemStore(db).read(id).intent, '独立保留的意图');
    assert.deepEqual(diskHashes(f.configs), before);
  } finally { if (db.isOpen) db.close(); }
  t.diagnostic('reject survives restart; only approved material removed; stale impact preview rejected; concurrent refresh cannot restore approved entry; source hashes unchanged');
});

function cdp(url) {
  assert.match(url, /^ws:\/\/127\.0\.0\.1:\d+\//);
  const ws = new WebSocket(url);
  const open = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('DevTools socket unavailable')), { once: true });
  });
  let count = 0;
  return { close: () => ws.close(), async call(method, params = {}) {
    await open;
    const id = ++count;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { ws.removeEventListener('message', listener); reject(new Error('DevTools timed out: ' + method)); }, 12000);
      function listener(event) {
        const msg = JSON.parse(event.data);
        if (msg.id !== id) return;
        ws.removeEventListener('message', listener); clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
      ws.addEventListener('message', listener);
      ws.send(JSON.stringify({ id, method, params }));
    });
  } };
}

const find = `(text) => [...document.querySelectorAll('button')].find(b => !b.disabled && b.textContent.trim() === text)`;
const findClick = (label) => `(() => { const b=(${find})(${JSON.stringify(label)}); if(!b) return false; b.click(); return true })()`;
const input = (element, value) => `(() => {
  const el = document.getElementById(${JSON.stringify(element)}); if (!el) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles:true })); return true;
})()`;
const isHand = `document.querySelector('#hand-heading')?.textContent === '手边'`;
const hitEnter = `document.getElementById('hand-search').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`;

async function boot(exe, data, home, demo = true) {
  const child = spawn(exe, ['--remote-debugging-port=0', ...(demo ? ['--demo'] : [])], {
    // This is the actual graphical app under test, not a console helper.
    // SW_HIDE can suppress its first ShowWindow, invalidating the Escape/wake check.
    cwd: dirname(exe), stdio: 'ignore', shell: false, windowsHide: false,
    env: {
      SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR, COMSPEC: process.env.COMSPEC,
      HOME: home, USERPROFILE: home, APPDATA: join(home, 'Roaming'), LOCALAPPDATA: join(home, 'Local'),
      TMP: home, TEMP: home, ALL_DATA_DIR: data,
    },
  });
  const finished = new Promise((resolve) => {
    child.once('error', (error) => resolve(error));
    child.once('exit', (code) => resolve(code));
  });
  try {
    const protocol = await wait(async () => {
      if (child.exitCode !== null) throw new Error('Package exited before ready: ' + child.exitCode);
      let port;
      try { port = readFileSync(join(data, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]; }
      catch { return null; }
      if (!/^\d{1,5}$/.test(port)) throw new Error('Invalid debug port');
      try {
        const pages = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(900) }).then((r) => r.json());
        const page = pages.find((value) => value.type === 'page' && value.url.startsWith('file:'));
        return page ? cdp(page.webSocketDebuggerUrl) : null;
      } catch { return null; }
    }, 'packaged renderer debug target', 14000);
    const evaluate = async (expression) => {
      const result = await protocol.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    await wait(() => evaluate("!!document.querySelector('[data-testid=flow-page]')"), 'packaged flow home');
    return { evaluate, protocol, pid: child.pid, async quit() {
      try { await evaluate("window.allDesktop.hand({op:'quit'})"); } catch { /* process may exit before reply */ }
      await wait(() => child.exitCode !== null, 'graceful package exit');
      assert.equal(await finished, 0);
      protocol.close();
    }, clean() { if (child.exitCode === null) child.kill(); protocol.close(); } };
  } catch (error) {
    if (child.exitCode === null) child.kill();
    throw error;
  }
}

function sendGlobal(key) {
  const keys = { 'Ctrl+Alt+Space': [0x11, 0x12, 0x20], 'Ctrl+Alt+J': [0x11, 0x12, 0x4a], 'Ctrl+Shift+Space': [0x11, 0x10, 0x20] };
  const codes = keys[key];
  if (!codes) throw new Error('No O hotkey registered');
  const system = process.env.SystemRoot;
  const script = `Add-Type @"
using System.Runtime.InteropServices;
public static class AllTestKeys {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, int flags, System.UIntPtr extra);
}
"@
$keys=@(${codes.join(',')}); foreach($k in $keys){[AllTestKeys]::keybd_event($k,0,0,[UIntPtr]::Zero)}
Start-Sleep -Milliseconds 75
for($i=$keys.Length-1;$i -ge 0;$i--){[AllTestKeys]::keybd_event($keys[$i],0,2,[UIntPtr]::Zero)}
`;
  const send = spawnSync(join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 7000, encoding: 'utf8' });
  assert.ifError(send.error);
  assert.equal(send.status, 0, send.stderr);
}

// Shared-desktop opt-in: observe the *test* HWND. Chromium can report
// document.hidden just because an unrelated fullscreen window occludes it.
// No PostMessage, SetForegroundWindow, input injection or process mutation.
function ownWindowState(pid, exe) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$p = [Diagnostics.Process]::GetProcessById([int]$env:ALL_A15_PID)
if (![string]::Equals($p.MainModule.FileName,$env:ALL_A15_EXE,[StringComparison]::OrdinalIgnoreCase)) { throw 'Wrong test process image' }
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class A15Window {
  private delegate bool Visitor(IntPtr h,IntPtr arg);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Visitor cb,IntPtr arg);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h,out uint owner);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr h,StringBuilder name,int cap);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr h,StringBuilder text,int cap);
  public static string Read(int pid) {
    string match = null;
    EnumWindows(delegate(IntPtr h,IntPtr unused){
      uint owner;GetWindowThreadProcessId(h,out owner);
      if(owner != (uint)pid) return true;
      var text=new StringBuilder(256);GetClassName(h,text,256);
      if(text.ToString()!="Chrome_WidgetWin_1") return true;
      text.Clear();GetWindowText(h,text,256);
      if(text.ToString()!="O") return true;
      match=match==null ? h.ToInt64()+":"+(IsWindowVisible(h)?"visible":"hidden") : "ambiguous";
      return true;
    },IntPtr.Zero);
    return match ?? "missing";
  }
}
'@
[A15Window]::Read($p.Id)
`;
  const output=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,timeout:6500,encoding:'utf8',env:{...process.env,ALL_A15_PID:String(pid),ALL_A15_EXE:exe}});
  assert.ifError(output.error);
  assert.equal(output.status,0,output.stderr);
  return output.stdout.trim();
}

test('A15 and A13 real Windows: archive extract, offline UI workflow, global wake, persist/reopen', async (t) => {
  // The standard suite runs alongside the user's work. Never inject system
  // keystrokes without an explicit dedicated-desktop test selection.
  const hotkeyMode = process.env.ALL_QA_HOTKEY_MODE ?? 'noninteractive';
  assert.ok(['physical','noninteractive'].includes(hotkeyMode),'Unsupported ALL_QA_HOTKEY_MODE; refusing accidental global input');
  const fixture = createFixture();
  const base = dirname(fixture.configs[0].root);
  const latest = JSON.parse(readFileSync(join(root, 'release', 'LATEST.json'), 'utf8'));
  const stream = createHash('sha256');
  for await (const data of createReadStream(latest.zip)) stream.update(data);
  assert.equal(stream.digest('hex'), latest.sha256);
  const unpack = join(base, 'zip');
  mkdirSync(unpack);
  const tar = spawnSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', latest.zip, '-C', unpack], {
    encoding: 'utf8', timeout: 30000, windowsHide: true,
  });
  assert.ifError(tar.error);
  assert.equal(tar.status, 0, tar.stderr);
  const exe = join(unpack, latest.name, 'O.exe');
  const data = join(base, 'package-data');
  const home = join(base, 'fake-home');
  for (const folder of [home, join(home, 'Roaming'), join(home, 'Local')]) mkdirSync(folder, { recursive: true });
  let app = await boot(exe, data, home);
  try {
    const { evaluate } = app;
    await app.protocol.call('Network.enable');
    await app.protocol.call('Network.emulateNetworkConditions',
      { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await wait(() => evaluate("window.allDesktop.getWorkspaceStatus().then(x=>x.fixture&&x.sessions===8)"), 'synthetic sources from ZIP');
    const flow = await evaluate("window.allDesktop.flow()");
    assert.ok(flow.lanes.find(x=>x.id==='software').projects.some(p=>p.name==='潮汐笔记'&&p.sessions.length===4));
    for (const id of ['life','metacognition','unassigned']) assert.ok(flow.lanes.find(x=>x.id===id).projects.length,id);
    await evaluate("document.querySelector('.more-nav summary').click()");
    await wait(() => evaluate(findClick('事项')), 'items nav');
    await wait(() => evaluate(findClick('新建事项')), 'new item');
    await wait(() => evaluate(input('item-name', '打包后续作验收')), 'item name');
    await wait(() => evaluate(findClick('保存事项')), 'save');
    await wait(() => evaluate(findClick('放到手边')), 'pin');
    await wait(() => evaluate(findClick('绑定会话')), 'binding picker');
    await wait(() => evaluate(input('binding-search', '离线编辑器')), 'binding search');
    await wait(() => evaluate(`(() => { const b=[...document.querySelectorAll('.picker button')].find(x => x.textContent.includes('离线编辑器')); if(!b)return false; b.click();return true })()`), 'bind Codex');
    await wait(() => evaluate(findClick('指定接手')), 'choose Codex');
    await wait(() => evaluate(findClick('从手边收起')), 'unpin');
    await wait(() => evaluate(findClick('手边')), 'hand nav');
    await wait(() => evaluate(`(${isHand}) && !document.querySelector('.hand-page .item-list').textContent.includes('打包后续作验收')`), 'hidden from hand');
    await wait(() => evaluate(input('hand-search', '打包后续作')), 'search archived item');
    await wait(() => evaluate("document.querySelector('.hand-page .item-list')?.textContent.includes('打包后续作验收')"), 'search result');
    await evaluate(hitEnter);
    await wait(() => evaluate("document.querySelector('#items-heading')?.textContent==='打包后续作验收'"), 'keyboard opened item');
    await wait(() => evaluate(findClick('放到手边')), 'restore pin');
    await wait(() => evaluate("window.allDesktop.workItems({op:'list',query:'打包后续作',track:null}).then(([x])=>x.atHand)"), 'pin restored');
    await wait(() => evaluate(findClick('手边')), 'hand before Escape');
    const key = await evaluate("window.allDesktop.hand({op:'status'}).then(x=>x.active || window.allDesktop.hand({op:'shortcut',value:'Ctrl+Alt+J'}).then(y=>y.active))");
    assert.ok(key, 'Windows global shortcut registered');
    const observeHwnd = hotkeyMode === 'noninteractive' ? ownWindowState(app.pid,exe) : null;
    if (observeHwnd !== null) assert.match(observeHwnd,/^\d+:visible$/,'own test window should be shown before ESC (occlusion is not hidden)');
    await evaluate("document.getElementById('hand-search').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    if (observeHwnd !== null) {
      const hidden = observeHwnd.replace(/:visible$/,':hidden');
      await wait(() => ownWindowState(app.pid,exe) === hidden, 'Escape hides the exact test HWND');
    } else await wait(() => evaluate('document.hidden'), 'Escape hides window');
    await t.test('A15 physical Windows global-key delivery and visible hand reopen', {
      skip: hotkeyMode === 'noninteractive' ? 'Noninteractive QA: no global keystrokes or focus-taking WM_HOTKEY; registration and exact HWND hide still checked' : false,
    }, async () => {
      await evaluate('window.__a15HandWake=0;window.__a15HandOff=window.allDesktop.onHandRequested(()=>++window.__a15HandWake);true');
      try {
        sendGlobal(key);
        await wait(() => evaluate('window.__a15HandWake>0 && !document.hidden && (' + isHand + ')'), 'real global hotkey reopens window', 4500);
      } finally { await evaluate('window.__a15HandOff();true'); }
    });

    if (process.env.ALL_QA_SCREENSHOT === '1') {
      await sleep(300);
      const capture = await app.protocol.call('Page.captureScreenshot', { format: 'png', fromSurface: true });
      writeFileSync(join(root, '.local', 'm4-window.png'), Buffer.from(capture.data, 'base64'));
    }
    await app.quit();
    const perfDb = openWorkspace(join(data, 'all.sqlite'));
    const titleCases = [];
    try {
      perfDb.exec('BEGIN');
      const put = perfDb.prepare("INSERT INTO work_item(id,name,search_name,intent,confirmed_progress,updated_at) VALUES (?,?,?,'','',1)");
      let seed = 73;
      for (let i = 0; i < 3000; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const slot = String(i).padStart(4, '0');
        const query = '[' + slot + ']';
        const label = '性能事项 ' + seed.toString(36) + ' ' + query;
        put.run('synthetic-perf-' + slot, label, label.toLowerCase());
        if ((i % 333) === 0 && titleCases.length < 10) titleCases.push({ query, label });
      }
      perfDb.exec('COMMIT');
    } finally { perfDb.close(); }
    // Remove the stale debug-port marker, not the workspace or database.
    const { unlinkSync } = await import('node:fs');
    try { unlinkSync(join(data, 'DevToolsActivePort')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    app = await boot(exe, data, home);
    const result = await app.evaluate("window.allDesktop.workItems({op:'list',query:'打包后续作',track:null})");
    assert.equal(result.length, 1);
    assert.equal(result[0].atHand, true);
    assert.equal(result[0].takeover.nativeId, ids.c1);
    assert.equal(result[0].sessions.length, 1);
    await wait(() => app.evaluate(findClick('手边')), 'quick switcher on fresh launch');
    await wait(() => app.evaluate(input('hand-search','离线编辑器')), 'search an original session directly');
    await wait(() => app.evaluate("document.querySelector('.hand-page li strong')?.textContent==='潮汐笔记：开发离线编辑器'"), 'direct session found without item title match');
    await app.evaluate(hitEnter);
    await wait(() => app.evaluate("document.querySelector('.hand-page .continuation')?.textContent.includes('不会启动 Codex')"), 'quick switcher Enter targets original session in preview');
    const measured = await app.evaluate(`(async () => {
      const field=document.getElementById('hand-search');
      const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
      const timings=[];
      for(const row of ${JSON.stringify(titleCases)}) {
        const start=performance.now(); let matched=false;
        set.call(field,row.query);field.dispatchEvent(new Event('input',{bubbles:true}));
        for(let i=0;i<60;i++) {
          if(document.querySelector('.hand-page li strong')?.textContent===row.label) { matched=true; break; }
          await new Promise(done=>setTimeout(done,15));
        }
        timings.push(matched?performance.now()-start:null);
      }
      return timings;
    })()`);
    assert.ok(measured.every((ms) => ms !== null));
    assert.ok(measured.filter((ms) => ms <= 300).length >= 9, 'UI title search latency: ' + measured);
    t.diagnostic('3,000 additional work items, packaged hand UI search ms: ' + measured.map((ms) => ms.toFixed(1)).join(', '));
    await app.quit();
    const normalData = join(base, 'normal-offline-data');
    const regular = await boot(exe, normalData, home, false);
    let guidedClicked = false;
    try {
      const status = await regular.evaluate('window.allDesktop.getWorkspaceStatus()');
      assert.equal(status.sources, 0);
      assert.equal(status.fixture, false);
      assert.equal(status.sessions, 0);
      assert.equal(status.demoAvailable, true);
      const clicked = await regular.evaluate("(()=>{const b=document.querySelector('[data-testid=flow-demo]');if(!b)return false;b.click();return true})()");
      assert.equal(clicked, true, 'visible first-use walkthrough'); guidedClicked = true;
      await wait(() => {
        let d;
        try {
          d = new DatabaseSync(join(normalData+'-Demo','all.sqlite'),{readOnly:true});
          return new IndexReader(d).status().sessions===8;
        } catch { return false; } finally { d?.close(); }
      }, 'guided demo populated its own database');
      assert.equal((await regular.evaluate('window.allDesktop.getWorkspaceStatus()')).sessions, 0);
      await regular.quit();
    } finally {
      regular.clean();
      if (guidedClicked) {
        // Only the guided child of this unique test archive, never the user's O.exe.
        const close = spawnSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command', `
          $demo = @(Get-CimInstance Win32_Process -Filter "Name='O.exe'" | Where-Object {
            $_.ExecutablePath -eq $env:QA_GUIDED_EXE -and $_.CommandLine -match '(?:^| )--guided-demo(?: |$)' -and $_.CommandLine -notmatch '--type=' })
          if ($demo.Count -ne 1) { throw 'Expected exactly one isolated guided process' }
          $p = Get-Process -Id $demo[0].ProcessId
          try {
            for ($i=0; $i -lt 40 -and $p.MainWindowHandle -eq 0; $i++) { Start-Sleep -Milliseconds 100; $p.Refresh() }
            if (!$p.MainWindowHandle -or $p.MainWindowTitle -ne 'O') { throw 'Guided demo never became visible' }
            $p.CloseMainWindow()
            if (!$p.WaitForExit(4000)) { throw 'Guided demo did not exit after closing' }
          } finally { if (!$p.HasExited) { $p.Kill() } }`],
          {env:{...process.env,QA_GUIDED_EXE:exe}, windowsHide:true, encoding:'utf8',timeout:16000});
        assert.ifError(close.error); assert.equal(close.status,0,close.stderr);
        assert.match(close.stdout,/True/i,'closed isolated guided demo');
      }
    }
  } finally { app.clean(); }
  t.diagnostic(`validated archive SHA-256 ${latest.sha256}; extracted O.exe; offline workflow, hotkey mode: ${hotkeyMode}, graceful restart, binding/pin persistence; normal startup has zero sources`);
});
