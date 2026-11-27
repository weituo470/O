import { execFile, spawn } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import type { ContinuationAction, ContinuationResult } from '../../shared/desktop.js';
import type { TakeoverLocation } from '../items/store.mjs';
import type { SourceConfig } from '../sources/contracts.mjs';

// Windows Grok Bot 1.2.3.0 (signed Anysphere, Inc.; ProductName Grok Bot).
// The shipped 1.2.3 renderer, dist/renderer/assets/index.eager-app-DodVIpEt.js,
// stores transcript.replicas under accountSlot + subKey:agentId. The optional
// sessionId inside that value is distinct. Share → Copy link uses
// https://x.ai/bot/agent/<id>; its app variant targets /v1/agent?id=<id>.
// The agent handler focuses the indicated bot; it does NOT run the prompt,
// create-team-bot, invite, task or thread handler. No message position implied.
// https://docs.x.ai/grok-bot/deep-links describes the DIFFERENT prompt route.
export function grokBotLink(id: string): string | null {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && !/[^A-Za-z0-9_-]/u.test(id)
    ? 'grokbot://app/v1/agent?id=' + id : null;
}

function reference(t: TakeoverLocation) {
  // Only metadata from the approved index. No prompt, secret, pathname, or transcript.
  const id = t.nativeId;
  if (typeof id !== 'string' || id.length > 180 || !id || /[^A-Za-z0-9_-]/u.test(id)) return null;
  const label = t.title?.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,256);
  return ['Grok Bot', ...(label ? ['标题：'+label] : []), 'Bot ID：'+id].join('\n');
}
function normalized(s:string) { return win32.normalize(s).replace(/[\\/]+$/u,'').toLowerCase(); }
function absoluteDrive(p:string) { return /^[A-Za-z]:[\\/]/u.test(p) && !/[<>|?"*:\u0000-\u001f]/u.test(p.slice(2)); }
function canonical(p:string, expectedKind:'file'|'directory') {
  try { const a=statSync(p); return absoluteDrive(p) && normalized(realpathSync.native(p)) === normalized(p)
    && (expectedKind === 'file' ? a.isFile() : a.isDirectory()); } catch { return false; }
}

export type GrokBotInstall = { desktopRoot: string; executable: string | null };
export type GrokBotPorts = {
  inspect: () => Promise<GrokBotInstall | null>;
  rootMatches: (sourceRoot:string, desktopRoot:string) => boolean;
  launch: (verifiedExe:string, botUri:string) => Promise<boolean>;
};
const exec = promisify(execFile);
// Uses only Windows' known folders and an exact application identity. Never
// run an exe from a data directory, PATH, a shortcut, or an untrusted URI handler.
// Fixed script: no renderer data, URLs, titles or native IDs enter PowerShell.
const inspectScript = `
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules')
$roaming=[Environment]::GetFolderPath('ApplicationData')
$local=[Environment]::GetFolderPath('LocalApplicationData')
if (!$local -or !$roaming) { exit 2 }
$exe=Join-Path $local 'Programs\\Grok Bot\\Grok Bot.exe'
$valid=$false
if ([IO.File]::Exists($exe)) {
  $f=Get-Item -LiteralPath $exe
  $sig=Get-AuthenticodeSignature -LiteralPath $exe
  if ($sig.Status -eq 'Valid' -and $null -ne $sig.SignerCertificate) {
    $issuer=$sig.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName,$false)
    $valid=$issuer -ceq 'Anysphere, Inc.' -and $f.VersionInfo.ProductName -ceq 'Grok Bot' -and $f.VersionInfo.CompanyName -ceq 'SpaceXAI' -and $f.VersionInfo.FileVersion -ceq '1.2.3'
  }
}
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
@{roaming=$roaming;local=$local;valid=$valid}|ConvertTo-Json -Compress
`;
export async function inspectGrokBotInstall():Promise<GrokBotInstall|null> {
  const system=process.env.SystemRoot;
  if (process.platform!=='win32'||!system||!absoluteDrive(system)) return null;
  const ps=win32.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
  if (!canonical(ps,'file')) return null;
  try {
    const {stdout}=await exec(ps,['-NoProfile','-NoLogo','-NonInteractive','-EncodedCommand',
      Buffer.from(inspectScript,'utf16le').toString('base64')],{windowsHide:true,shell:false,timeout:9000,maxBuffer:8192});
    const z:unknown=JSON.parse(stdout);
    if (!z||typeof z!=='object'||!('local' in z)||!('roaming' in z)||!('valid' in z)
      || typeof z.local!=='string'||typeof z.roaming!=='string'||!absoluteDrive(z.local)||!absoluteDrive(z.roaming)) return null;
    const exe=win32.join(z.local,'Programs','Grok Bot','Grok Bot.exe');
    return {desktopRoot:win32.join(z.roaming,'Grok Bot'), executable:z.valid===true&&canonical(exe,'file')?exe:null};
  } catch { return null; }
}

const systemPorts:GrokBotPorts = {
  inspect:inspectGrokBotInstall,
  rootMatches:(source,root)=>absoluteDrive(source) && normalized(source)===normalized(root) && canonical(root,'directory'),
  launch:(exe,uri)=>new Promise(resolve=>{
    // HKCR/grokbot/shell/open/command for 1.2.3 passes: Grok Bot.exe -- "%1".
    // Reproduce only its verified application + exact argv, bypassing generic handlers.
    const p=spawn(exe,['--',uri],{shell:false,detached:true,stdio:'ignore',cwd:win32.dirname(exe)});
    p.once('error',()=>resolve(false));p.once('spawn',()=>{p.unref();resolve(true);});
  }),
};

export async function grokBotContinuation(source:SourceConfig,target:TakeoverLocation,action:ContinuationAction,
  stillCurrent:()=>boolean,ports:GrokBotPorts=systemPorts):Promise<ContinuationResult> {
  const inactive={outcome:'unavailable',reason:'inactive_account',fallback:null} as const;
  const current=()=>{ try { return stillCurrent()===true; } catch { return false; } };
  if (source.provider!=='grokbot'||target.provider!=='grokbot'||target.inactive||
      source.profile!==target.configuredProfile||!target.profile.startsWith(source.profile+':')||
      !/^[0-9a-f]{32}$/u.test(target.profile.slice(source.profile.length+1))||!current()) return inactive;
  const fallback=reference(target);
  const manual=(reason:'grok_reference'|'grok_bot_unavailable'|'stale_source'):ContinuationResult=>
    ({outcome:'manual',reason,fallback,fallbackKind:'reference'});
  const uri=grokBotLink(target.nativeId);
  if (target.stale) return manual('stale_source');
  if (!uri || !fallback || action!=='open') return manual('grok_reference');
  try {
    const app=await ports.inspect();
    if (!current()) return inactive;
    if (!app) return manual('grok_bot_unavailable');
    if (!ports.rootMatches(source.root,app.desktopRoot)) return manual('grok_reference');
    if (!app.executable) return manual('grok_bot_unavailable');
    if (!current()) return inactive; // check original account immediately before native dispatch
    const started=await ports.launch(app.executable,uri);
    return started ? {outcome:'requested',reason:'grok_bot_requested',fallback, fallbackKind:'reference'}
      : manual('grok_bot_unavailable');
  } catch { return current() ? manual('grok_bot_unavailable') : inactive; }
}
