import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,linkSync,unlinkSync,appendFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {zstdCompressSync} from 'node:zlib';
import {dshContinuation,locateDshArtifact} from '../dist/desktop/main/launch/dsh.mjs';
import {dshHome,manageDshBridge} from '../dist/desktop/main/launch/dsh-setup.mjs';

test('native DSH uses the exact original header ID; a missing bridge, negative receipt or revocation never opens Explorer implicitly',async()=>{
  const f=fixture();let installed=false,ack='selected',called=0,selected=0,live=true;
  const ports={eligible:()=>true,installed:async()=>installed,open:async(root,id,guard,cold)=>{
    called++;assert.equal(root,f.root);assert.equal(id,f.id);assert.ok(guard() && cold);return ack;}};
  const run=action=>dshContinuation(f.source,f.target,action,()=>live,async()=>{selected++;return true;},ports);
  assert.equal((await run('open')).reason,'dsh_bridge_needed');assert.equal(called,0);
  installed=true;
  assert.equal((await run('open')).outcome,'selected');ack='absent';assert.equal((await run('open')).reason,'dsh_bridge_not_ready');
  ack='unconfirmed';assert.equal((await run('open')).reason,'dsh_session_requested');assert.equal(called,3);assert.equal(selected,0);
  assert.equal((await run('reveal')).reason,'dsh_file_selected_requested');assert.equal(selected,1);assert.equal(called,3);
  ports.installed=async()=>{live=false;return true;};
  assert.equal((await run('open')).reason,'missing_source');assert.equal(called,3);
});
test('DSH configuration change needs explicit confirmation and surviving authorization', {skip:process.platform!=='win32'},async()=>{
  const root=dshHome(), guard=()=>true,never=()=>assert.fail('unexpected write');
  assert.match(await manageDshBridge('Install',root,guard,async()=>false,never),/已取消/);
  let current=true;
  assert.match(await manageDshBridge('Install',root,()=>current,async()=>{current=false;return true;},never),/权限已变化/);
  assert.match(await manageDshBridge('Install',root,guard,async()=>true,async()=>({ok:false,state:'unsupported',code:'profile_busy'})),/完全退出/);
});

// Dedicated synthetic DSH_HOME, never the user's profile. The selected file
// contains independent real native-format zstd frames; no model or prompt.
function fixture(){
  const base=mkdtempSync(join(tmpdir(),'all-dsh-fixture-')),cwd=join(base,'工作目录 [x]'),root=join(base,'原 DSH 目录');
  const nativeId=randomUUID(),id='session-'+nativeId,profile='synthetic';
  const source={provider:'dsh',profile,root};
  const target={provider:'dsh',profile,configuredProfile:profile,nativeId,cwd,title:'synthetic',
    stale:false,inactive:false,canResume:false};
  const session=join(root,'sessions','synthetic workspace',id);
  mkdirSync(session,{recursive:true});mkdirSync(cwd);
  const header={type:'session',version:4,id,cwd,createdAt:Date.UTC(2026,5,1)};
  const body=JSON.stringify({type:'session/title',seq:0,time:Date.UTC(2026,5,1),data:{title:'DO NOT EXPOSE FULL EVENT'}});
  const file=join(session,'session.v4.jsonl.zstd');
  const write=(h)=>writeFileSync(file,Buffer.concat([zstdCompressSync(Buffer.from(JSON.stringify(h)+'\n')),
    zstdCompressSync(Buffer.from(body+'\n'))]));
  write(header);
  return {base,cwd,root,id,session,source,target,header,file,write};
}
test('DSH selects exactly one highest supported native artifact by authorized root, profile, ID and real header cwd',async()=>{
  const f=fixture(),before=readFileSync(f.file),calls=[];
  writeFileSync(join(f.session,'session.v2.jsonl'),'{}\n');
  const found=await locateDshArtifact(f.source,f.target);
  assert.equal(found.file,f.file);assert.equal(found.id,f.id);assert.equal(found.cwd,f.cwd);
  assert.equal(found.createdAt,'2026-06-01T00:00:00.000Z');
  const shell=async file=>{calls.push(file);return true;};
  const backed=await dshContinuation(f.source,f.target,'open',()=>true,shell);
  assert.deepEqual(calls,[]);assert.equal(backed.reason,'dsh_session_unavailable');assert.equal(backed.canRevealDsh,true);
  const r=await dshContinuation(f.source,f.target,'reveal',()=>true,shell);
  assert.deepEqual(calls,[f.file]);assert.equal(r.reason,'dsh_file_selected_requested');assert.equal(r.outcome,'requested');
  assert.match(r.fallback,/2026-06-01T00:00:00/);
  assert.ok(r.fallback.includes(f.id)&&r.fallback.includes(f.file));assert.ok(!r.fallback.includes('DO NOT EXPOSE'));
  const copy=await dshContinuation(f.source,f.target,'copy',()=>true,()=>assert.fail('copy never opens Explorer'));
  assert.equal(copy.fallback,r.fallback);assert.equal(copy.fallbackKind,'reference');assert.deepEqual(before,readFileSync(f.file));
});
test('DSH rejects identity mismatch, ambiguous duplicates, future logs and linked selected files', async()=>{
  const f=fixture();
  for(const patch of [{inactive:true},{stale:true},{configuredProfile:'another'},{profile:'another'},
    {cwd:join(f.base,'wrong')},{nativeId:'../escape'},{provider:'codex'}]) {
    assert.equal(await locateDshArtifact(f.source,{...f.target,...patch}),null);
  }
  f.write({...f.header,id:'wrong-id'});assert.equal(await locateDshArtifact(f.source,f.target),null);
  const noNative={eligible:()=>assert.fail('unverified ID reached native route'),installed:async()=>assert.fail(),open:async()=>assert.fail()};
  const unresolved=await dshContinuation(f.source,f.target,'open',()=>true,async()=>assert.fail(),noNative);
  assert.equal(unresolved.outcome,'manual');assert.equal(unresolved.reason,'dsh_target_unverified');
  assert.equal((await dshContinuation(f.source,f.target,'copy',()=>true,async()=>assert.fail(),noNative)).reason,'dsh_reference');
  f.write(f.header);
  const future=join(f.session,'session.v5.jsonl');writeFileSync(future,'{}');assert.equal(await locateDshArtifact(f.source,f.target),null);unlinkSync(future);
  const alias=join(f.session,'session.v4.jsonl');writeFileSync(alias,'{}');assert.equal(await locateDshArtifact(f.source,f.target),null);unlinkSync(alias);
  const hard=join(f.base,'other-linked-file');linkSync(f.file,hard);assert.equal(await locateDshArtifact(f.source,f.target),null);unlinkSync(hard);
  mkdirSync(join(f.root,'sessions','different-workspace',f.target.nativeId),{recursive:true});
  assert.equal(await locateDshArtifact(f.source,f.target),null,'do not guess across workspaces');
});
test('DSH never dispatches or releases the path after loss of authority; shell failures return a reference, not success',async()=>{
  const f=fixture(); let permitted=true;
  const revoked=await dshContinuation(f.source,f.target,'reveal',()=>permitted,async()=>{permitted=false;return true;});
  assert.deepEqual(revoked,{outcome:'unavailable',reason:'missing_source',fallback:null});
  const unavailable=await dshContinuation(f.source,f.target,'open',()=>false,()=>assert.fail('must not dispatch'));
  assert.deepEqual(unavailable,revoked);
  const rejected=await dshContinuation(f.source,f.target,'reveal',()=>true,async()=>false);
  assert.equal(rejected.outcome,'manual');assert.equal(rejected.reason,'dsh_reference');assert.ok(rejected.fallback.includes(f.file));
  f.write({...f.header,version:99});
  const mismatch=await dshContinuation(f.source,f.target,'open',()=>true,()=>assert.fail('unknown artifact must not dispatch'));
  assert.ok(!mismatch.fallback.includes(f.root)); assert.equal(mismatch.outcome,'manual');
});
test('DSH header-only capabilities: subagent identity, generation and cwds are checked; oversized header frame fails closed but huge later frames do not matter',async()=>{
  const f=fixture();
  f.write({...f.header,type:'subagent/descriptor'});
  assert.equal((await locateDshArtifact(f.source,f.target)).kind,'subagent');
  let shellCalls=0,bridgeCalls=0;
  const ordinary={eligible:()=>true,installed:async()=>{bridgeCalls++;return true;},open:async()=>{bridgeCalls++;return 'selected';}};
  const sub=await dshContinuation(f.source,f.target,'open',()=>true,async()=>{shellCalls++;return true;},ordinary);
  assert.equal(sub.reason,'dsh_session_unavailable');assert.equal(sub.canRevealDsh,true);
  assert.equal(shellCalls,0);assert.equal(bridgeCalls,0);
  f.write({...f.header,origin:'subagent'});
  assert.match((await dshContinuation(f.source,f.target,'copy',()=>true)).fallback,/子代理原会话文件/);
  f.write({...f.header,type:'subagent/descriptor',id:undefined});
  assert.equal(await locateDshArtifact(f.source,f.target),null);
  f.write(f.header);
  appendFileSync(f.file,zstdCompressSync(Buffer.alloc(3*1024*1024,'z')));
  assert.equal((await locateDshArtifact(f.source,f.target)).id,f.id,'do not decode huge turn after header frame');
  f.write({...f.header,padding:randomBytes(300*1024).toString('base64')});
  assert.equal(await locateDshArtifact(f.source,f.target),null,'bounded compressed header prefix');
  f.write(f.header);
  appendFileSync(f.file,zstdCompressSync(Buffer.from(JSON.stringify({
    type:'working-directory/change',data:{to:join(f.base,'new-cwd')}})+'\n')));
  assert.equal(await locateDshArtifact(f.source,{...f.target,cwd:join(f.base,'new-cwd')}),null,'do not guess original CWD');
});

// Manual interactive test, OFF by default. Does not navigate or close any
// existing window. Uniquely identify only newly created shell windows, and
// require the shell itself to report the exact selected synthetic artifact.
test('native Windows shell PIDL resolves the precise synthetic file (no GUI dispatch)',{skip:process.platform!=='win32'},async()=>{
  const f=fixture(),entry=await locateDshArtifact(f.source,f.target);
  assert.ok(entry);
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const code=`
  $ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AllDshPidlTest {
  [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern int SHParseDisplayName(string s,IntPtr ctx,out IntPtr pidl,uint flags,out uint attrs);
  [DllImport("shell32.dll")] static extern int SHGetNameFromIDList(IntPtr item,uint sigdn,out IntPtr name);
  public static bool Verify(string file) {
    uint flags;IntPtr item;
    if(SHParseDisplayName(file,IntPtr.Zero,out item,0,out flags)!=0||item==IntPtr.Zero)return false;
    try {
      IntPtr name;
      if(SHGetNameFromIDList(item,0x80058000,out name)!=0 || name==IntPtr.Zero)return false;
      try{return string.Equals(Marshal.PtrToStringUni(name),file,StringComparison.OrdinalIgnoreCase);}
      finally{Marshal.FreeCoTaskMem(name);}
    } finally{Marshal.FreeCoTaskMem(item);}
  }
}
'@
  if (![AllDshPidlTest]::Verify($env:ALL_TEST_DSH_FILE)) { exit 2 }
  [Console]::Write('exact-pidl')
  `;
  const proof=execFileSync(ps,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],
    {windowsHide:true,timeout:7000,encoding:'utf8',env:{...process.env,ALL_TEST_DSH_FILE:entry.file}});
  assert.equal(proof,'exact-pidl');
});
test('opt-in visible Explorer selects the synthetic original; OS receipt alone is insufficient for this assertion',
  {skip: process.platform!=='win32' || process.env.ALL_TEST_DSH_EXPLORER!=='1',timeout:20_000}, async t=>{
    const f=fixture(),ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const run=(s,extra={})=>execFileSync(ps,['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(
      "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';\n"+s,'utf16le').toString('base64')],{
      windowsHide:true,timeout:10_000,encoding:'utf8',env:{...process.env,...extra}}).trim();
    const before=run("(New-Object -ComObject Shell.Application).Windows() | ForEach-Object { [string]$_.HWND }");
    const result=await dshContinuation(f.source,f.target,'reveal',()=>true);
    assert.equal(result.reason,'dsh_file_selected_requested');
    assert.equal(run(`
      $old=@($env:ALL_TEST_OLD -split ',')
      $shell=New-Object -ComObject Shell.Application
      for($i=0;$i -lt 25;$i++){
        foreach($w in @($shell.Windows())){
          if($old -contains [string]$w.HWND){continue}
          try{
            if(![string]::Equals($w.Document.Folder.Self.Path,[IO.Path]::GetDirectoryName($env:ALL_TEST_DSH_FILE),[StringComparison]::OrdinalIgnoreCase)){continue}
            $sel=@($w.Document.SelectedItems())
            if($sel.Count -eq 1 -and [string]::Equals($sel[0].Path,$env:ALL_TEST_DSH_FILE,[StringComparison]::OrdinalIgnoreCase)){[Console]::Write('exact');exit 0}
          }catch{}
        }
        Start-Sleep -Milliseconds 180
      }
      [Console]::Write('not-verified')
    `,{ALL_TEST_OLD:before.split(/\s+/).join(','),ALL_TEST_DSH_FILE:f.file}),'exact',
    'did not verify a new Explorer window selected the exact artifact; never inspect or commandeer a preexisting window');
    t.diagnostic('Selected one native synthetic DSH artifact in a new Explorer window; this is file location, not native DSH session resume.');
  });
