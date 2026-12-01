import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { realpathSync, statSync } from 'node:fs';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import type { ContinuationAction, ContinuationResult } from '../../shared/desktop.js';
import { PROVIDER_NAMES,metadataOnly } from '../../shared/desktop.js';
import { conversationId } from '../sources/desktop-chats.mjs';
import { desktopLinkPort, sameHome, type DesktopDispatch } from './desktop-link.mjs';
import { grokBotContinuation } from './grokbot.mjs';
import { dshContinuation } from './dsh.mjs';
import { activeGrokProfile } from '../sources/grokbot.mjs';
import { isUuid } from '../items/store.mjs';
import type { TakeoverLocation } from '../items/store.mjs';
import type { SourceConfig } from '../sources/contracts.mjs';

export type CodexRequest = {
  executable: string;
  args: ['resume', string];
  cwd: string;
  codexHome: string;
  sourceProfile: string;
};
export type InstalledTools = { codex: string | null; terminal: string | null; powershell: string | null };
type AllowedRoots = { programFiles: string; windows: string };
export type LaunchPorts = {
  grokBot?: ProviderContinuation;
  dsh?: ProviderContinuation;
  desktopHome?: string | null;
  openDesktop?: (id: string) => Promise<DesktopDispatch>;
  openClaudeWeb?: (url:string)=>Promise<void>;
  discover: () => Promise<InstalledTools>;
  directoryExists: (path: string) => boolean;
  openTerminal: (terminal: string, powershell: string, request: CodexRequest) => Promise<boolean>;
  roots: AllowedRoots;
};
type ProviderContinuation = (source:SourceConfig,target:TakeoverLocation,action:ContinuationAction,
  stillCurrent:()=>boolean)=>Promise<ContinuationResult>;
const drivePath = (path: string) => /^[A-Za-z]:[\\/]/.test(path)
  && !/[\u0000-\u001f"<>|?*:]/.test(path.slice(2));

const executableKinds = {
  codex: /^OpenAI\.Codex_[0-9.]+_(?:x64|arm64)__2p2nqsd0c76g0\\app\\resources\\codex\.exe$/i,
  terminal: /^Microsoft\.WindowsTerminal_[0-9.]+_(?:x64|arm64|x86)__8wekyb3d8bbwe\\wt\.exe$/i,
};

function trustedBinary(path: string | null, kind: keyof typeof executableKinds, roots: AllowedRoots) {
  if (!path || !drivePath(path) || !drivePath(roots.programFiles)) return false;
  const inside = win32.relative(win32.join(roots.programFiles, 'WindowsApps'), path);
  return executableKinds[kind].test(inside);
}
function systemPowerShell(roots: AllowedRoots) {
  return drivePath(roots.windows) ? win32.join(roots.windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '';
}
function verifiedExe(path: string) {
  try { return realpathSync(path).toLowerCase() === path.toLowerCase() && statSync(path).isFile(); }
  catch { return false; }
}

const exec = promisify(execFile);
const discoverScript = `
$ErrorActionPreference = 'Stop'
$c=Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1
$w=Get-AppxPackage -Name Microsoft.WindowsTerminal | Sort-Object Version -Descending | Select-Object -First 1
[Console]::OutputEncoding = [Text.Encoding]::UTF8
@{codex=$c.InstallLocation;terminal=$w.InstallLocation}|ConvertTo-Json -Compress
`;

export function defaultLaunchPorts(): LaunchPorts {
  const roots = {
    programFiles: process.env.ProgramW6432 || process.env.ProgramFiles || '',
    windows: process.env.SystemRoot || '',
  };
  return {
    roots,
    grokBot:(source,target,action,current)=>grokBotContinuation(source,target,action,
      ()=>current() && activeGrokProfile(source,target.profile)),
    dsh:dshContinuation,
    ...desktopLinkPort(roots.windows),
    directoryExists(path) {
      try { return statSync(path).isDirectory(); } catch { return false; }
    },
    async discover() {
      const none = { codex: null, terminal: null, powershell: null };
      if (process.platform !== 'win32') return none;
      const powershell = systemPowerShell(roots);
      if (!powershell || !verifiedExe(powershell)) return none;
      try {
        // Query installed package locations. No PATH/working-directory execution.
        const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
          Buffer.from(discoverScript, 'utf16le').toString('base64')],
        { shell: false, windowsHide: true, timeout: 6000 });
        const packages = JSON.parse(stdout.trim());
        const codex = typeof packages.codex === 'string' && packages.codex
          ? win32.join(packages.codex, 'app', 'resources', 'codex.exe') : null;
        const terminal = typeof packages.terminal === 'string' && packages.terminal
          ? win32.join(packages.terminal, 'wt.exe') : null;
        return {
          codex: codex && trustedBinary(codex, 'codex', roots) && verifiedExe(codex) ? codex : null,
          terminal: terminal && trustedBinary(terminal, 'terminal', roots) && verifiedExe(terminal) ? terminal : null,
          powershell,
        };
      } catch { return { ...none, powershell }; }
    },
    openTerminal: confirmedTerminal,
  };
}

/** A wt.exe process can exit 0 before any tab has started. The party that
 * acknowledges success is the trusted in-tab runner, *after* Process.Start.
 * Nothing is written to a user project or retained on disk. */
async function confirmedTerminal(terminal: string, powershell: string, request: CodexRequest): Promise<boolean> {
  if (process.platform !== 'win32' || request.args.length !== 2 || request.args[0] !== 'resume'
      || !isUuid(request.args[1]) || !drivePath(request.cwd) || !drivePath(request.codexHome)
      || !drivePath(request.executable)) return false;
  const ticket = randomUUID(), pipe = 'all-resume-'+randomUUID();
  const expected = win32.normalize(request.cwd).toLowerCase().replace(/[\\/]+$/u,'');
  return new Promise(resolve => {
    let done = false;
    const connections = new Set<Socket>();
    const timer = setTimeout(()=>finish(false), 15_000);
    const server = createServer(s => {
      connections.add(s);
      let input = '', armed = false;
      s.setEncoding('utf8');
      s.on('error',()=>s.destroy());
      s.on('close',()=>connections.delete(s));
      s.on('data', chunk => {
        input += chunk;
        if (input.length > 8192) { s.destroy(); return; }
        let end: number;
        while (!done && (end=input.indexOf('\n'))>=0) {
          const msg = input.slice(0,end).trimEnd();
          input=input.slice(end+1);
          if (!armed && msg === 'ready:'+ticket) {
            armed=true;
            s.write('go:'+ticket+'\n');
          } else if (armed && msg === 'failed:'+ticket) {
            finish(false);
          } else if (armed && msg.startsWith('started:')) {
            const [, proof, id, pid, b64, extra] = msg.split(':');
            const actual = win32.normalize(Buffer.from(b64 || '', 'base64').toString('utf8')).toLowerCase().replace(/[\\/]+$/u,'');
            finish(extra === undefined && proof === ticket && request.args[1] === id
              && /^[1-9]\d{0,9}$/u.test(pid ?? '') && actual === expected);
          } else { s.destroy(); break; }
        }
      });
    });
    function finish(ok: boolean) {
      if (done) return;
      done=true; clearTimeout(timer);
      for (const s of connections) s.destroy();
      server.close();
      resolve(ok);
    }
    server.once('error',()=>finish(false));
    server.listen('\\\\.\\pipe\\'+pipe,()=>{
      if(done) return;
      try {
        // -w new opens a dedicated window. A hidden or detached wt shim is
        // not used: a zero exit from that shim is never a success signal.
        const child=spawn(terminal,terminalArgs(powershell,request,pipe,ticket),{
          shell:false,stdio:'ignore',windowsHide:false,
        });
        child.once('error',()=>finish(false));
        child.once('exit',code=>{ if (code !== 0) finish(false); });
        child.unref();
      } catch { finish(false); }
    });
  });
}

export function terminalArgs(powershell: string, request: CodexRequest, pipe = 'all-resume-'+randomUUID(), ticket: string = randomUUID()) {
  // Both parsers receive a fixed program plus data. User strings aren't source
  // code or wt tokens (wt treats raw semicolons as command delimiters).
  const data = Buffer.from(JSON.stringify(request), 'utf8').toString('base64');
  if (!/^all-resume-[0-9a-f-]{36}$/u.test(pipe) || !isUuid(ticket)) throw new Error('Invalid launch handshake');
  const runner = `
$ErrorActionPreference = 'Stop'
try {
  $job = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${data}')) | ConvertFrom-Json
  $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', '${pipe}', [IO.Pipes.PipeDirection]::InOut)
  $pipe.Connect(2500)
  $writer = [IO.StreamWriter]::new($pipe, [Text.UTF8Encoding]::new($false))
  $writer.AutoFlush = $true
  $reader = [IO.StreamReader]::new($pipe)
  $writer.WriteLine('ready:${ticket}')
  if ($reader.ReadLine() -ne 'go:${ticket}') { exit 0 }
  Set-Location -LiteralPath $job.cwd
  $actualCwd = (Get-Location).ProviderPath
  $env:CODEX_HOME = $job.codexHome
  $start = [Diagnostics.ProcessStartInfo]::new()
  $start.FileName = $job.executable
  $start.WorkingDirectory = $actualCwd
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $false
  $argv = @($job.args)
  if ($argv.Count -ne 2 -or $argv[0] -cne 'resume' -or $argv[1] -notmatch '^[0-9a-fA-F-]{36}$') { throw 'Invalid target' }
  $start.Arguments = 'resume ' + $argv[1]
  $p = [Diagnostics.Process]::Start($start)
  if ($p.WaitForExit(200) -and $p.ExitCode -ne 0) { throw 'Target exited at startup' }
  $cwd64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($actualCwd))
  $writer.WriteLine(('started:${ticket}:{0}:{1}:{2}' -f $argv[1],$p.Id,$cwd64))
  $pipe.Dispose()
  $p.WaitForExit()
  exit $p.ExitCode
} catch {
  try { if ($writer) { $writer.WriteLine('failed:${ticket}') } } catch {}
  if ($pipe) { $pipe.Dispose() }
  # ALL owns the fallback/error UI. Leave no stranded error prompt in this tab.
  exit 0
}
`;
  return ['-w', 'new', 'new-tab', '--title', 'O / Codex / resume', '--suppressApplicationTitle',
    powershell, '-NoLogo', '-NoProfile', '-EncodedCommand', Buffer.from(runner, 'utf16le').toString('base64')];
}

const quote = (s: string) => "'" + s.replace(/['\u2018\u2019\u201a\u201b]/gu, '$&$&') + "'";
function command(home: string, cwd: string, id: string, executable?: string) {
  return `& {
  $previousHome = $env:CODEX_HOME
  Push-Location -LiteralPath ${quote(cwd)} -ErrorAction Stop
  try {
    $env:CODEX_HOME = ${quote(home)}
    ${executable ? '& ' + quote(executable) : 'codex'} resume ${quote(id)}
  } finally {
    $env:CODEX_HOME = $previousHome
    Pop-Location
  }
}`;
}
function result(outcome: ContinuationResult['outcome'], reason: ContinuationResult['reason'], fallback: string | null = null) {
  return { outcome, reason, fallback };
}
export function makeContinuation(sources: readonly SourceConfig[], ports: LaunchPorts, preview = false, stillCurrent = ()=>true) {
  return async (target: TakeoverLocation | null, action: ContinuationAction): Promise<ContinuationResult> => {
    if (!target) return result('unavailable', 'missing_takeover');
    if (action==='reveal' && target.provider!=='dsh') throw new Error('Only DSH has a file locator');
    if (target.inactive) return result('unavailable', 'inactive_account');
    if(action==='copy-title'){
      if(target.provider!=='antigravity'||target.stale||!target.title?.trim()||!conversationId(target.nativeId)
        ||!sources.some(s=>s.provider==='antigravity'&&s.profile===target.configuredProfile&&s.profile===target.profile)||!stillCurrent())
        return result('unavailable','missing_source');
      return result('manual','desktop_reference',target.title.trim());
    }
    const reference = `${PROVIDER_NAMES[target.provider]} · ${target.title ?? '未命名会话'}\n会话 ID：${target.nativeId}`;
    if (target.stale) return result('manual', 'stale_source', reference);
    if(metadataOnly(target.provider)){
      const source=sources.find(s=>s.provider===target.provider&&s.profile===target.configuredProfile&&s.profile===target.profile);
      const id=conversationId(target.nativeId);
      if(!source||!stillCurrent()||!id)return result('unavailable','missing_source');
      const web=target.provider==='claude'?'https://claude.ai/chat/'+id:null;
      const locator=reference+(web?'\n'+web:'\n在 Antigravity 中按 Ctrl+K，按标题搜索原会话。');
      if(preview)return result('manual','preview_only',reference);
      if(web&&action==='open'&&ports.openClaudeWeb){
        try{await ports.openClaudeWeb(web);return result('requested','claude_web_requested',locator);}catch{}
      }
      return result('manual','desktop_reference',locator);
    }
    if (target.provider !== 'codex') {
      const grok=target.provider==='grokbot';
      const label=grok?'Grok Bot':'DeepSeek Harness', idLabel=grok?'Bot ID':'会话 ID';
      const locator=label+' · '+(target.title||'未命名')+'\n'+idLabel+'：'+target.nativeId+
        (target.updatedAt?'\n最近活动：'+target.updatedAt:'')+(target.cwd && !grok?'\n目录：'+target.cwd:'');
      const only=()=>result('manual',grok?'grok_reference':'dsh_reference',locator);
      if (preview) return action==='copy'?only():result('manual','preview_only',locator);
      const port=grok?ports.grokBot:ports.dsh;
      if (!port) return only();
      const source=sources.find(s=>s.provider===target.provider && s.profile===target.configuredProfile);
      if (!source || (!grok && source.profile!==target.profile) || !stillCurrent()) return result('unavailable','missing_source');
      return port(source,target,action,stillCurrent);
    }
    if (!target.canResume || !isUuid(target.nativeId)) return result('manual', 'invalid_thread_id', reference);
    // Fixture IDs must never launch or be offered as runnable commands.
    if (preview) return result('manual', 'preview_only', reference);
    const source = sources.find((value) => value.provider === 'codex'
      && value.profile === target.configuredProfile && value.profile === target.profile);
    if (!source || !drivePath(source.root) || !ports.directoryExists(source.root)) {
      return result('manual', 'missing_source', reference);
    }
    // Desktop dispatch resolves UUIDs in its own local store; archives from a
    // different CODEX_HOME must never be looked up in that store by coincidence.
    if (action === 'open' && ports.openDesktop && ports.desktopHome && sameHome(source.root,ports.desktopHome)) {
      let accepted: DesktopDispatch = false;
      try { accepted = await ports.openDesktop(target.nativeId); } catch { /* explicit fallback below */ }
      const canUseTerminal = Boolean(target.cwd && drivePath(target.cwd) && ports.directoryExists(target.cwd));
      const fallbackKind = canUseTerminal ? 'command' as const : 'reference' as const;
      return accepted ? {...result('requested','desktop_requested'), fallbackKind,
        ...(typeof accepted==='string' ? {desktopForeground:accepted==='foreground'} : {})}
        : {...result('manual','desktop_unavailable',canUseTerminal ? command(source.root,target.cwd!,target.nativeId) : reference),fallbackKind};
    }
    if (!target.cwd || !drivePath(target.cwd) || !ports.directoryExists(target.cwd)) {
      return result('manual', 'invalid_location', reference);
    }
    const fallback = command(source.root, target.cwd, target.nativeId);
    const installed = await ports.discover().catch((): InstalledTools => ({ codex: null, terminal: null, powershell: null }));
    const { codex, terminal, powershell } = installed;
    if (action === 'copy') return result('manual','manual_command',
      codex && trustedBinary(codex,'codex',ports.roots) ? command(source.root,target.cwd,target.nativeId,codex) : fallback);
    if (!codex || !trustedBinary(codex, 'codex', ports.roots)) return result('manual', 'codex_unavailable', fallback);
    const explicitCommand = command(source.root, target.cwd, target.nativeId, codex);
    if (!terminal || !trustedBinary(terminal, 'terminal', ports.roots)
      || !powershell || win32.normalize(powershell).toLowerCase() !== systemPowerShell(ports.roots).toLowerCase()) {
      return result('manual', 'terminal_unavailable', explicitCommand);
    }
    const launch: CodexRequest = {
      executable: codex, args: ['resume', target.nativeId], cwd: target.cwd,
      codexHome: source.root, sourceProfile: target.profile,
    };
    let requested = false;
    try { requested = await ports.openTerminal(terminal, powershell, launch); } catch { /* show manual option */ }
    return requested ? result('requested', 'terminal_requested') : result('manual', 'launch_failed', explicitCommand);
  };
}
