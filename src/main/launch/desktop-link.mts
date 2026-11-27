import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { realpathSync, statSync } from 'node:fs';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import { isUuid } from '../items/store.mjs';

// https://learn.chatgpt.com/docs/app/commands#deep-links – local chats only.
// No prompt, source path, free-form URL, user-specified command or arbitrary handler.
export function threadLink(id: string) {
  if (!isUuid(id)) throw new Error('Invalid local chat ID');
  return 'codex://threads/' + id.toLowerCase();
}
export function publicDesktopHome(home: string, env: NodeJS.ProcessEnv) {
  if (!/^[a-z]:[\\/]/i.test(home)) return null;
  const root = win32.join(home,'.codex');
  // A URI cannot select a CLI profile, custom index, imported backup or WSL instance.
  if (env.CODEX_SQLITE_HOME || (env.CODEX_HOME && !sameHome(env.CODEX_HOME,root))) return null;
  return root;
}
export function sameHome(a: string, b: string) {
  const canonical = (s: string) => win32.normalize(s).replace(/[\\/]+$/,'').toLowerCase();
  return Boolean(a && b && canonical(a) === canonical(b));
}
const exec = promisify(execFile);
export type DesktopDispatch = boolean | 'foreground' | 'background';
export function desktopLinkPort(windows: string) {
  const desktopHome = publicDesktopHome(homedir(), process.env);
  return { desktopHome, async openDesktop(id: string): Promise<DesktopDispatch> {
    const uri = threadLink(id);
    if (process.platform !== 'win32' || !desktopHome || !/^[a-z]:[\\/]/i.test(windows)) return false;
    const ps = win32.join(windows,'System32','WindowsPowerShell','v1.0','powershell.exe');
    try {
      if (!sameHome(realpathSync(ps),ps) || !statSync(ps).isFile()) return false;
      // Pin the official MSIX family; do not let a third-party URL association receive the ID.
      // LaunchUriAsync's boolean is the OS dispatch receipt, not proof the target rendered a chat.
      const script = `
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.System.Launcher,Windows.System,ContentType=WindowsRuntime]
$opt=[Windows.System.LauncherOptions,Windows.System,ContentType=WindowsRuntime]::new()
$opt.TargetApplicationPackageFamilyName='OpenAI.Codex_2p2nqsd0c76g0'
$opt.DisplayApplicationPicker=$false
$task=[Windows.System.Launcher]::LaunchUriAsync([uri]'${uri}', $opt)
$method=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1' } | Select-Object -First 1
$t=$method.MakeGenericMethod([bool]).Invoke($null,@($task))
if (!$t.Wait(5000) -or !$t.Result) { exit 2 }
# Never force focus, inspect window titles or read another app's contents.
# A dispatch receipt and seeing the real application in front are different.
try {
  Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class AllDispatchWindow {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint processId);
}
'@
  $base=if ($env:ProgramW6432) {$env:ProgramW6432} else {$env:ProgramFiles}
  $prefix=[IO.Path]::Combine($base,'WindowsApps') + '\\'
  for ($i=0; $i -lt 12; $i++) {
    [uint32]$n=0
    $null=[AllDispatchWindow]::GetWindowThreadProcessId([AllDispatchWindow]::GetForegroundWindow(),[ref]$n)
    if ($n) {
      $path=(Get-Process -Id $n -ErrorAction SilentlyContinue).Path
      if ($path -and $path.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) -and
          $path.Substring($prefix.Length) -match '^OpenAI[.]Codex_[0-9.]+_(x64|arm64)__2p2nqsd0c76g0\\\\app\\\\(ChatGPT|Codex)[.]exe$') {
        [Console]::Write('foreground'); exit 0
      }
    }
    Start-Sleep -Milliseconds 100
  }
  [Console]::Write('background')
} catch { [Console]::Write('accepted') }
`;
      const { stdout } = await exec(ps,['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',
        Buffer.from(script,'utf16le').toString('base64')],
        {timeout:10000,shell:false,windowsHide:true,maxBuffer:8192});
      const receipt=stdout.trim();
      return receipt==='foreground' || receipt==='background' ? receipt : receipt==='accepted';
    } catch { return false; }
  } };
}
