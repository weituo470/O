// Deliberately NOT part of CI. Only run after the user has picked this exact
// Codex chat for a real handoff. No copy/paste, no prompts, no chat body access.
// The visible ALL test window uses the production Electron code with an isolated
// source containing exactly one metadata-only record. No personal root is scanned.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { app } from 'electron';
import { configureDesktop, startDesktop } from '../dist/desktop/main/desktop.mjs';
import { defaultLaunchPorts } from '../dist/desktop/main/launch/codex.mjs';
import { isUuid } from '../dist/desktop/main/items/store.mjs';

async function run() {
  const id=process.env.CODEX_THREAD_ID;
  assert.ok(isUuid(id) && process.env.ALL_VERIFY_CURRENT_CHAT===id, 'Requires opt-in for current chat only');
  const local=fileURLToPath(new URL('../.local/',import.meta.url)); mkdirSync(local,{recursive:true});
  const base=mkdtempSync(join(local,'handoff-')), root=join(base,'source'), sessions=join(root,'sessions');
  mkdirSync(sessions,{recursive:true});mkdirSync(join(root,'archived_sessions'));
  const now=new Date().toISOString(), stamp=now.slice(0,19).replaceAll(':','-');
  const trace=join(sessions,'rollout-'+stamp+'-'+id+'.jsonl'), titles=join(root,'session_index.jsonl');
  const data=join(base,'workspace');
  process.once('exit',()=>{
    // Remove only our own identity-bearing records. IME caches can remain locked.
    for (const file of [trace,titles,...['all.sqlite-wal','all.sqlite-shm','all.sqlite'].map(n=>join(data,n))]) {
      try { if(existsSync(file) && dirname(base)===realpathSync(local) && realpathSync(file)===file)unlinkSync(file); } catch { /* recheck after process exit if Windows held a lock */ }
    }
  });
  writeFileSync(trace,JSON.stringify({type:'session_meta',timestamp:now,payload:{id,cwd:base,timestamp:now}})+'\n');
  writeFileSync(titles,JSON.stringify({id,thread_name:'软件开发：续接验证',updated_at:now})+'\n');
  configureDesktop(data);
  const ports=defaultLaunchPorts();assert.ok(ports.desktopHome,'Desktop route unavailable');
  const {win,refresher}=await startDesktop({show:true,sources:[{provider:'codex',profile:randomUUID(),root}],
    launchPorts:{...ports,desktopHome:root,openTerminal:async()=>{throw Error('No terminal in desktop-only probe');}},
    shortcutPort:{register:()=>false,unregister:()=>{}}});
  await refresher.refresh();
  const evalJs=q=>win.webContents.executeJavaScript(q);
  const waitFor=async q=>{for(let i=0;i<100;i++){if(await evalJs(q))return;await wait(80);}throw Error('Timed out waiting for probe UI');};
  await waitFor("document.querySelector('[data-testid=flow-detail]')?.textContent.includes('软件开发：续接验证')");
  const foreground = () => {
    const code = `$ProgressPreference='SilentlyContinue'; Add-Type @'
using System;using System.Runtime.InteropServices;public static class Observe { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint id); }
'@
[uint32]$n=0; $null=[Observe]::GetWindowThreadProcessId([Observe]::GetForegroundWindow(),[ref]$n); $p=Get-Process -Id $n
if ($n -eq ${process.pid}) {'ALL'} elseif ($p.Path -like '*\\WindowsApps\\OpenAI.Codex_*\\app\\ChatGPT.exe') {'Codex'} else {'Another app'}`;
    return execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{windowsHide:true,encoding:'utf8',timeout:5000}).trim();
  };
  await wait(300);
  const before=foreground();assert.equal(before,'ALL','Probe not in foreground; do not send input to another app');
  await evalJs("document.querySelector('[data-testid=flow-continue]').click()");
  await waitFor("!!document.querySelector('[data-testid=flow-terminal]') && /已受理|已在前台|系统已接收/.test(document.querySelector('[data-testid=flow-detail]').textContent)");
  const after=foreground();console.log(JSON.stringify({before,after,systemAccepted:true,chatContentsInspected:false}));
  assert.equal(after,'Codex','Windows dispatch was accepted but the app did not come forward');
}
run().then(()=>app.quit(),e=>{console.error(e.message);app.exit(1);});
