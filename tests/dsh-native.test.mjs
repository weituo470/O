import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { dshNativeProbeScript, openDshNative, runDshBridgeProbe } from '../dist/desktop/main/launch/dsh-native.mjs';
const here=fileURLToPath(import.meta.url),base=resolve(dirname(here),'..');
const ps=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const windows=process.platform==='win32';

// Launch only a synthetic app and driver on a *separate, never switched-to*
// Windows desktop. No keyboard/mouse, clipboard, user data, real DSH or CDP.
// This positive end-to-end test substitutes ONLY the known application identity
// for our fixture + an extra PID constraint. UIA/gates/receipts are production.
const fixtureProgram='('+function syntheticApplication(){
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path');
const home=process.argv.at(-1);app.setPath('userData',path.join(home,'synthetic-electron'));
app.commandLine.appendSwitch('disable-gpu');app.commandLine.appendSwitch('disable-background-networking');
app.whenReady().then(async()=>{app.setAccessibilitySupportEnabled(true);
const w=new BrowserWindow({show:false,skipTaskbar:true,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
w.webContents.on("page-title-updated",(_event,title)=>{if(/^Verified fixture |^Expanded fixture$/.test(title))fs.appendFileSync(path.join(home,"actual.log"),title+"\n");});
await w.loadFile(path.join(home,"web","index.html"));
w.showInactive();fs.writeFileSync(path.join(home,'ready'),String(process.pid));setTimeout(()=>app.quit(),60000);
});
}.toString()+')()';
const desktopSpawner=String.raw`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class AllSyntheticDesktop {
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct SI {
 public int cb; public string reserved,desktop,title;public int x,y,w,h,charsx,charsy,fill,flags;public short show,cbReserved;
 public IntPtr res2,stdin,stdout,stderr; }
 [StructLayout(LayoutKind.Sequential)] struct PI {public IntPtr process,thread;public int pid,tid;}
 [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateDesktop(string n,IntPtr a,IntPtr b,int f,uint access,IntPtr sec);
 [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string app,StringBuilder command,IntPtr p,IntPtr t,bool inherit,uint flags,IntPtr env,string cwd,ref SI s,out PI pi);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h,uint ms);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 public static void Run(string app,string script,string dir){
 string desktop="ALL-DSH-"+Guid.NewGuid().ToString("N");
 IntPtr h=CreateDesktop(desktop,IntPtr.Zero,IntPtr.Zero,0,0x01ff,IntPtr.Zero);if(h==IntPtr.Zero)throw new System.ComponentModel.Win32Exception();
 try{SI si=new SI();si.cb=Marshal.SizeOf(si);si.desktop="winsta0\\"+desktop;PI pi;
 var cmd=new StringBuilder("\""+app+"\" \""+script+"\" --private-worker \""+dir+"\"");
 if(!CreateProcess(app,cmd,IntPtr.Zero,IntPtr.Zero,false,0x08000000,IntPtr.Zero,dir,ref si,out pi))throw new System.ComponentModel.Win32Exception();
 try{if(WaitForSingleObject(pi.process,52000)!=0)throw new Exception("private fixture timed out");}
 finally{CloseHandle(pi.thread);CloseHandle(pi.process);}
 }finally{CloseDesktop(h);}}
}
'@
[AllSyntheticDesktop]::Run($env:ALL_TEST_NODE,$env:ALL_TEST_FILE,$env:ALL_TEST_DIR)
`;

// Real plugin module and real client-side React. Only DSH's documented service
// snapshots/slot host are synthetic; no private route or app installation.
async function buildPluginFixture(dir){
 const {build}=await import('vite');
 const boundRoot='C:\\Synthetic\\DSH';
 const client=readFileSync(join(base,'integrations','dsh-locator','client.js'),'utf8');
 const bound=client.replace('"__ALL_DSH_SOURCE_ROOT_JSON__"',()=>JSON.stringify(boundRoot));
 assert.notEqual(bound,client);
 const html='<!doctype html><html><head><meta charset="utf-8"><title>Private host</title></head><body><main id="root"></main><aside>ALL selected:session-FAKE</aside><script type="module" src="./ui.js"></script></body></html>';
 const host=String.raw`
 import React from 'react';import {createRoot} from 'react-dom/client';
 let moduleDefinition,Bridge,toggle;
 window.__ModuleLoader__={load:m=>{moduleDefinition=m.factory(k=>{if(k!=='react')throw Error('unexpected module');return React})}};
 __PLUGIN_SOURCE__
 const source=initial=>{
   let snap=initial;const subs=new Set();
   return {getSnapshot:()=>snap,subscribe:f=>{subs.add(f);return ()=>subs.delete(f)},set:x=>{snap=x;for(const f of subs)f()}};
 };
 const ids=['session-ALPHA','session-BRAVO'];
 const make=active=>({phase:'ready',ids,byId:Object.fromEntries(ids.map(id=>[id,{id,title:'Same synthetic title',blank:false,origin:'user',retainedBy:{mainView:Number(id===active)}}]))});
 const sessions=source(make(null)),workspaces=source({phase:'ready',state:'idle',archivedSessionIds:[]}),panel=source({activePanelId:null});
 const services={sessions:{list:sessions},workspaces:{list:workspaces},layout:{panelInfo:panel,toggleSidebar:()=>{toggle();document.title='Expanded fixture';}},
 uiWorkspace:{openSession:id=>{if(!ids.includes(id))throw Error('not in fixture');
   sessions.set(make(id));document.title='Verified fixture '+id;}}};
 moduleDefinition.apply({get:key=>services[key],slots:{inject:(_slot,apply)=>apply(),register:(_slot,view)=>{Bridge=view}}});
 function Host(){const [wide,set]=React.useState(false);toggle=()=>set(w=>!w);
   return React.createElement(React.Fragment,null,ids.map(id=>React.createElement('div',{key:id},'Same synthetic title')),React.createElement(Bridge,{wide}));}
 createRoot(document.querySelector('#root')).render(React.createElement(Host));
 `.replace('__PLUGIN_SOURCE__',()=>bound);
 writeFileSync(join(dir,'index.html'),html);writeFileSync(join(dir,'ui.js'),host);
 await build({root:dir,base:'./',configFile:false,logLevel:'silent',build:{outDir:'web',emptyOutDir:false,minify:false}});
}

async function worker(dir){
 const exe=join(base,'node_modules','electron','dist','electron.exe');
 await buildPluginFixture(dir);
 const entry=join(dir,'fixture.cjs');writeFileSync(entry,fixtureProgram);
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const child=spawn(exe,[entry,dir],{env,windowsHide:true,stdio:'ignore'});
 try {
   for(let i=0;i<110&&!existsSync(join(dir,'ready'));i++)await sleep(80);
   assert.equal(Number(readFileSync(join(dir,'ready'),'utf8')),child.pid);
   const sub=dshNativeProbeScript.replace("$product='DeepSeek Harness';$fileVersion='0.2.0-rc.2';$procName='DeepSeek Harness'",
    "$product='Electron';$fileVersion='"+readFileSync(join(base,'node_modules','electron','dist','version'),'utf8').trim()+"';$procName='electron'")
    .replace("try{[string]::Equals($_.MainModule.FileName,$binary,","try{$_.Id -eq "+child.pid+" -and [string]::Equals($_.MainModule.FileName,$binary,");
   assert.notEqual(sub,dshNativeProbeScript);
   const run=(id,root='C:\\Synthetic\\DSH',auth=()=>true)=>runDshBridgeProbe(ps,sub,
      {...env,ALL_DSH_NATIVE_EXE:exe,ALL_DSH_NATIVE_ROOT:root,ALL_DSH_NATIVE_ID:id,ALL_DSH_NATIVE_START:'0'},auth,11000);
   const observed={wrongRoot:await run('session-ALPHA','C:\\Synthetic\\wrong'),
     first:await run('session-ALPHA'),second:await run('session-BRAVO'),
     outside:await run('session-FAKE')};
   let calls=0;observed.revoked=await run('session-ALPHA',undefined,()=>++calls===1);
   observed.receipts=readFileSync(join(dir,'actual.log'),'utf8').trim().split(/\r?\n/);
   writeFileSync(join(dir,'report.json'),JSON.stringify(observed));
 }catch(e){writeFileSync(join(dir,'report.json'),JSON.stringify({error:String(e)}));}
 finally{child.kill();} // Only the synthetic PID spawned above, on private desktop.
}
if(process.argv[2]==='--private-worker'){
 await worker(process.argv[3]);
}else{
 test('DSH native rejects invalid or non-default roots and revoked references without starting or probing an app',async()=>{
   for(const id of ['../x','id?prompt=','x\n', '', 'i'.repeat(161)]){
     assert.equal(await openDshNative('C:\\Synthetic\\DSH',id,()=>true,true),'absent');
   }
   assert.equal(await openDshNative('C:\\Synthetic\\Backup','session-ALPHA',()=>true,true),'absent');
   assert.equal(await openDshNative('C:\\Synthetic\\DSH','session-ALPHA',()=>false,true),'absent');
 });
 test('protocol needs precise gate, actual dispatch, current auth and positive receipt; rejects stale acknowledgments',
  {skip:!windows},async()=>{
    const s=(lines,auth=()=>true)=>runDshBridgeProbe(ps,lines,{...process.env,ALL_DSH_NATIVE_START:'0'},auth,7000);
    assert.equal(await s("[Console]::WriteLine('SELECTED')"),'absent');
    const gate=phase=>" [Console]::WriteLine('"+phase+"');if([Console]::ReadLine() -cne 'go'){[Console]::WriteLine('ABSENT');exit};";
    const start=gate('EDIT')+gate('INVOKE')+" [Console]::WriteLine('DISPATCH'); ";
    assert.equal(await s(start+"[Console]::WriteLine('FAIL')"),'unconfirmed');
    assert.equal(await s(start+gate('FOCUS')+"[Console]::WriteLine('SELECTED')"),'selected');
    let n=0;
    assert.equal(await s(start+gate('FOCUS')+"[Console]::WriteLine('SELECTED')",()=>++n<=2),'unconfirmed');
    assert.equal(await s(start+gate('FOCUS')+"[Console]::WriteLine('SELECTED')",()=>false),'absent');
  });
 test('private Windows desktop: real React plugin expands and opens exact IDs despite identical titles; wrong root / forged ACK / revoked gate fail closed',
 {skip:!windows || process.env.ALL_DSH_NATIVE_LIVE!=='1',timeout:65000},()=>{
   const qa=join(base,'.local','qa');mkdirSync(qa,{recursive:true});const dir=mkdtempSync(join(qa,'dsh-private-'));
   execFileSync(ps,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(desktopSpawner,'utf16le').toString('base64')],
     {timeout:57000,windowsHide:true,env:{...process.env,ALL_TEST_NODE:process.execPath,ALL_TEST_FILE:here,ALL_TEST_DIR:dir}});
   const r=JSON.parse(readFileSync(join(dir,'report.json'),'utf8'));
   assert.deepEqual(r,{wrongRoot:'absent',first:'selected',second:'selected',outside:'unconfirmed',revoked:'absent',
     receipts:['Expanded fixture','Verified fixture session-ALPHA','Verified fixture session-BRAVO']});
 });
}

