// Opt-in interactive check. Creates dedicated, self-closing Terminal windows.
// No Codex session, browser, credentials, existing terminal tabs or user project files.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {defaultLaunchPorts} from '../dist/desktop/main/launch/codex.mjs';

const checkVisible = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;
public static class AllWtVisible {
  private delegate bool EnumProc(IntPtr h, IntPtr unused);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc fn,IntPtr unused);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr h,StringBuilder text,int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr h,StringBuilder text,int max);
  public static long[] Ids() {
    var matches = new List<long>();
    EnumWindows(delegate(IntPtr h,IntPtr unused) {
      var s = new StringBuilder(256);
      GetClassName(h,s,256);
      if (!IsWindowVisible(h) || s.ToString()!="CASCADIA_HOSTING_WINDOW_CLASS") return true;
      s.Clear(); GetWindowText(h,s,256);
      if(s.ToString().Contains("ALL / Codex / resume")) matches.Add(h.ToInt64());
      return true;
    }, IntPtr.Zero);
    return matches.ToArray();
  }
}
'@
[AllWtVisible]::Ids()
`;
function windows(powershell) {
  // Read-only Win32 visibility; return only numeric HWNDs of ALL's fallback.
  return execFileSync(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(checkVisible,'utf16le').toString('base64')],
    {encoding:'utf8',windowsHide:true,timeout:6000}).trim().split(/\s+/).filter(Boolean);
}
const enabled = process.platform === 'win32' && process.env.ALL_TEST_WT_LIVE === '1';
test('real Windows Terminal opens a new visible console and executes the exact target; missing program yields no acknowledgement', {skip: !enabled, timeout:50_000}, async t => {
  const ports = defaultLaunchPorts();
  const {terminal,powershell}=await ports.discover();
  assert.ok(terminal && powershell,'Install Windows Terminal as a package; run in interactive desktop user session.');
  const root = mkdtempSync(join(tmpdir(),'all-wt-probe-'));
  const cwd = join(root,"空 格 [x] ; O'Brien"), home = join(root,'synthetic-home');
  mkdirSync(cwd); mkdirSync(home);
  // Only our newly created fixture and its enumerated files, never a recursive deletion.
  t.after(() => {
    for (const file of ['release','proof.json','resume']) {
      try { unlinkSync(join(cwd,file)); } catch {}
    }
    for (const dir of [cwd,home,root]) { try { rmdirSync(dir); } catch {} }
  });
  // node.exe receives "resume <uuid>"; its synthetic resume script is inert, offline, and self-terminating.
  writeFileSync(join(cwd,'resume'),`
const fs = require('node:fs');
fs.writeFileSync('proof.json',JSON.stringify({
  cwd:process.cwd(), argv:process.argv.slice(2), home:process.env.CODEX_HOME, exe:process.execPath,
  tty:Boolean(process.stdin.isTTY && process.stdout.isTTY), wt:Boolean(process.env.WT_SESSION), pid:process.pid
}));
const until = Date.now()+12_000;
const timer=setInterval(()=>{ if(fs.existsSync('release') || Date.now()>=until){clearInterval(timer);} },150);
`);
  const id=randomUUID(), before=windows(powershell);
  const request={executable:process.execPath,args:['resume',id],cwd,codexHome:home,sourceProfile:'synthetic-probe'};
  try {
    const started = Date.now();
    assert.equal(await ports.openTerminal(terminal,powershell,request),true,'wt handoff was not acknowledged by the child launcher');
    const proofFile=join(cwd,'proof.json');
    for(let i=0;i<20&&!existsSync(proofFile);i++) await delay(100);
    assert.ok(existsSync(proofFile),'the synthetic target never ran');
    const proof=JSON.parse(readFileSync(proofFile,'utf8'));
    assert.equal(proof.cwd.toLowerCase(),cwd.toLowerCase()); assert.equal(proof.exe.toLowerCase(),process.execPath.toLowerCase());
    assert.deepEqual(proof.argv,[id]); assert.equal(proof.home,home);
    assert.equal(proof.tty,true); assert.equal(proof.wt,true); assert.ok(proof.pid>0);
    assert.ok(windows(powershell).some(h=>!before.includes(h)),'no NEW visible Windows Terminal window for this launch');
    t.diagnostic('new visible HWND + WT_SESSION + tty stdin/out + exact executable, literal cwd, UUID, CODEX_HOME verified ('+(Date.now()-started)+' ms).');
  } finally { writeFileSync(join(cwd,'release'),'1'); }
  const failedAt=Date.now();
  assert.equal(await ports.openTerminal(terminal,powershell,{...request,executable:join(root,'does-not-exist.exe')}),false);
  assert.ok(Date.now()-failedAt<17_000,'fallback unbounded');
  t.diagnostic('same real wt.exe + nonexistent target: false, bounded in '+(Date.now()-failedAt)+' ms; no real sessions opened.');
  let remaining;
  for(let i=0;i<5;i++) {
    remaining = windows(powershell).filter(h=>!before.includes(h));
    if (!remaining.length) break;
    await delay(250);
  }
  assert.deepEqual(remaining,[],'temporary proof windows should close themselves');
});
