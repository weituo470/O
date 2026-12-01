import { execFile } from 'node:child_process';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve, win32 } from 'node:path';
import { promisify } from 'node:util';
import type { ContinuationAction, ContinuationResult } from '../../shared/desktop.js';
import type { TakeoverLocation } from '../items/store.mjs';
import type { SourceConfig } from '../sources/contracts.mjs';
import { decodeZstdFrames } from '../sources/zstd.mjs';
import { openDshNative } from './dsh-native.mjs';
import { bridgeInstalled, isDefaultDsh } from './dsh-setup.mjs';

// Desktop 0.2.0-rc.2 accepts dsh://open (focus only), not a session URI.
// CLI 0.1.0-rc.7 Web has no --resume; headless takes a prompt and creates a
// new agent. Neither path is an honest "continue this original conversation".
const idRE = /^[A-Za-z0-9_-]{1,160}$/;
const logRE = /^session(?:\.v([0-9]+))?\.jsonl(?:\.zstd?)?$/i;
const maxVersion = 4, headerBudget = 256 * 1024;
const cmp = (s:string) => process.platform === 'win32' ? s.toLowerCase() : s;
const sourceCwd = (s:string) => /^[A-Za-z]:[\\/]/.test(s)
  ? win32.normalize(s).toLowerCase().replace(/[\\/]+$/,'') : s.replace(/\/+$/,'');
async function safe(path:string, kind:'dir'|'file') {
  const s = await lstat(path);
  if (s.isSymbolicLink() || cmp(await realpath(path)) !== cmp(resolve(path))
      || (kind==='dir' ? !s.isDirectory() : !s.isFile() || s.nlink!==1)) throw new Error('Unsafe artifact');
  return s;
}
function sameSource(source:SourceConfig,target:TakeoverLocation) {
  return source.provider==='dsh' && target.provider==='dsh' && source.profile===target.profile
    && source.profile===target.configuredProfile && !target.stale && !target.inactive
    && isAbsolute(source.root) && idRE.test(target.nativeId);
}
export type DshArtifact={file:string;id:string;cwd:string;createdAt:string|null;mtime:string;kind:'session'|'subagent'};
// Restrict the shared decoder to the first complete data frame. An unrelated
// following turn (possibly very large) is neither needed nor decoded.
function headerFrame(data:Buffer) {
  let p=0;
  while(p+5<=data.length) {
    const base=p,magic=data.readUInt32LE(p);
    if (magic>=0x184d2a50 && magic<=0x184d2a5f && p+8<=data.length) {
      p+=8+data.readUInt32LE(p+4);continue;
    }
    if(magic!==0xfd2fb528) return null;
    const d=data[p+4],single=(d>>5)&1,flag=d>>6;
    p+=5+(single?0:1)+[0,1,2,4][d&3]+(flag===0?single:[0,2,4,8][flag]);
    while(p+3<=data.length) {
      const header=data.readUIntLE(p,3),type=(header>>1)&3;
      if(type===3) return null;
      p+=3+(type===1?1:header>>>3);
      if(header&1) {
        p+=(d&4)?4:0;
        return p<=data.length?data.subarray(base,p):null;
      }
    }
    return null;
  }
  return null;
}

/** Read only a bounded header prefix of the one requested session. No user
 * messages, title search, other-session file contents, downloads or writes. */
export async function locateDshArtifact(source:SourceConfig,target:TakeoverLocation):Promise<DshArtifact|null>{
  if (!sameSource(source,target) || !target.cwd || !isAbsolute(target.cwd)) return null;
  try {
    const root=resolve(source.root), base=join(root,'sessions');
    await safe(root,'dir'); await safe(base,'dir');
    const groups=await readdir(base,{withFileTypes:true});
    if (groups.length>4096) return null;
    const ids=[target.nativeId,'session-'+target.nativeId], matches:string[]=[];
    for (const group of groups) {
      if(!group.isDirectory() || group.isSymbolicLink()) continue;
      const dir=join(base,group.name);
      await safe(dir,'dir');
      for(const id of ids) {
        const exact=join(dir,id);
        try {await safe(exact,'dir'); matches.push(exact);}
        catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e; }
      }
      if(matches.length>1) return null;
    }
    if(matches.length!==1) return null;
    const found=await readdir(matches[0],{withFileTypes:true});
    if(found.length>4096) return null;
    const logs:{path:string;generation:number}[]=[];
    for(const entry of found) {
      if(!/^session(?:\.|$)/i.test(entry.name)) continue;
      const matched=logRE.exec(entry.name);
      if(!matched) { if (/^session\.v[^.]+\.jsonl/i.test(entry.name)) return null; continue; }
      if(!entry.isFile() || entry.isSymbolicLink()) return null;
      logs.push({path:join(matches[0],entry.name),generation:Number(matched[1]??0)});
    }
    logs.sort((a,b)=>b.generation-a.generation);
    const best=logs[0];
    if(!best || best.generation>maxVersion || logs[1]?.generation===best.generation) return null;
    const stat=await safe(best.path,'file');
    const fd=await open(best.path,'r');
    try {
      const s=await fd.stat();
      if(s.dev!==stat.dev || s.ino!==stat.ino || !s.isFile() || s.nlink!==1) return null;
      const prefix=Buffer.alloc(Math.min(headerBudget,s.size));
      const {bytesRead}=await fd.read(prefix,0,prefix.length,0);
      const raw=prefix.subarray(0,bytesRead);
      const compressed=/\.zstd?$/i.test(best.path), frame=compressed?headerFrame(raw):null;
      if(compressed && !frame) return null;
      const data=frame ? decodeZstdFrames(frame,2*1024*1024).bytes : raw;
      const newline=data.indexOf(10);
      if(newline<0 || newline>64*1024) return null;
      const h=JSON.parse(data.subarray(0,newline).toString('utf8'));
      if (!h || (h.type!=='session' && h.type!=='subagent/descriptor') || (h.version??0)!==best.generation || !ids.includes(h.id)
          || typeof h.cwd!=='string' || sourceCwd(h.cwd)!==sourceCwd(target.cwd)) return null;
      const ms=typeof h.createdAt==='number'?h.createdAt:typeof h.createdAt==='string'?Date.parse(h.createdAt):NaN;
      const again=await safe(best.path,'file');
      if(again.dev!==s.dev || again.ino!==s.ino) return null;
      return {file:best.path,id:h.id,cwd:h.cwd,mtime:s.mtime.toISOString(),kind:
        h.type==='subagent/descriptor' || h.origin==='subagent'?'subagent':'session',
        createdAt:Number.isFinite(ms) && ms>0 && ms<8.64e15 ? new Date(ms).toISOString() : null};
    } finally {await fd.close();}
  } catch {return null;}
}

const exec = promisify(execFile);
// SHOpenFolderAndSelectItems with cidl=0 takes the *file* PIDL and selects
// that item in its parent folder. The S_OK acknowledgment is shell dispatch,
// not proof that a DeepSeek UI opened. No execution of the artifact or URI.
const revealScript = `
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AllDshSelect {
  [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern int SHParseDisplayName(string s,IntPtr ctx,out IntPtr pidl,uint flags,out uint attrs);
  [DllImport("shell32.dll")] static extern int SHOpenFolderAndSelectItems(IntPtr item,uint count,IntPtr children,uint flags);
  public static bool Select(string s) {
    IntPtr p;uint a;if(SHParseDisplayName(s,IntPtr.Zero,out p,0,out a)!=0 || p==IntPtr.Zero)return false;
    try{return SHOpenFolderAndSelectItems(p,0,IntPtr.Zero,0)==0;}
    finally{Marshal.FreeCoTaskMem(p);}
  }
}
'@
if(![AllDshSelect]::Select($env:ALL_DSH_SELECTED_FILE)){exit 2}
[Console]::Write('selected-requested')
`;
async function selectArtifact(path:string,stillCurrent:()=>boolean) {
  if(process.platform!=='win32'||!process.env.SystemRoot) return false;
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  try {
    if(cmp(await realpath(ps))!==cmp(ps) || !stillCurrent()) return false;
    const {stdout}=await exec(ps,['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',
      Buffer.from(revealScript,'utf16le').toString('base64')],{shell:false,windowsHide:true,timeout:6000,
        cwd:process.env.SystemRoot,env:{...process.env,ALL_DSH_SELECTED_FILE:path},maxBuffer:16*1024});
    return stdout.trim()==='selected-requested';
  } catch {return false;}
}

type NativePorts={eligible:(root:string)=>boolean;installed:typeof bridgeInstalled;open:typeof openDshNative};
const nativePorts:NativePorts={eligible:isDefaultDsh,installed:bridgeInstalled,open:openDshNative};
export async function dshContinuation(source:SourceConfig,target:TakeoverLocation,action:ContinuationAction,
    stillCurrent:()=>boolean, select=selectArtifact,native:NativePorts=nativePorts):Promise<ContinuationResult>{
  const fail:ContinuationResult={outcome:'unavailable',reason:'missing_source',fallback:null};
  if(!stillCurrent() || !sameSource(source,target)) return fail;
  const short='DSH · 会话 ID：'+target.nativeId;
  if(action!=='open' && action!=='copy' && action!=='reveal') return {outcome:'manual',reason:'dsh_reference',fallback:short,fallbackKind:'reference'};
  const entry=await locateDshArtifact(source,target);
  if(!stillCurrent()) return fail;
  if(!entry) return {outcome:'manual',reason:action==='open'?'dsh_target_unverified':'dsh_reference',fallback:short,fallbackKind:'reference'};
  const fallback=[(entry.kind==='subagent'?'DSH 子代理原会话文件：':'DSH 原会话文件：')+entry.file,'原生 ID：'+entry.id,'原工作目录：'+entry.cwd,
    entry.createdAt?'创建时间：'+entry.createdAt:'文件修改时间：'+entry.mtime].join('\n');
  if(action==='copy') return {outcome:'manual',reason:'dsh_reference',fallback,fallbackKind:'reference'};
  if(action==='open'){
    const ref={fallback,fallbackKind:'reference' as const,canRevealDsh:true};
    // A verified file path isn't a desktop conversation. In particular, never
    // replace a request to open a backup or a subagent by a shell dispatch.
    if(entry.kind!=='session' || !native.eligible(source.root))
      return {...ref,outcome:'manual',reason:'dsh_session_unavailable'};
    const installed=await native.installed(source.root,stillCurrent);
    if(!stillCurrent())return fail;
    if(!installed) return {...ref,outcome:'manual',reason:'dsh_bridge_needed'};
    const state=await native.open(source.root,entry.id,stillCurrent,true);
    if(!stillCurrent())return fail;
    if(state==='selected')return {...ref,outcome:'selected',reason:'dsh_selected'};
    return state==='absent'?{...ref,outcome:'manual',reason:'dsh_bridge_not_ready'}
      :{...ref,outcome:'requested',reason:'dsh_session_requested'};
  }
  // The only remaining action here is an explicit request to reveal the log.
  let ok=false;
  try {ok=await select(entry.file,stillCurrent);} catch { /* provide the vetted reference instead */ }
  if(!stillCurrent()) return fail;
  return {outcome:ok?'requested':'manual',reason:ok?'dsh_file_selected_requested':'dsh_reference',fallback,fallbackKind:'reference'};
}
