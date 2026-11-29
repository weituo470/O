import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const self=fileURLToPath(import.meta.url),root=fileURLToPath(new URL('../',import.meta.url));
if(!process.versions.electron){
  const {test}=await import('node:test');
  test('offline installed icons: fixed raster files, no unsafe output, actual SVG image and missing-icon fallback', {skip:process.platform!=='win32',timeout:50000},async()=>{
    const qa=path.join(root,'.local','qa');fs.mkdirSync(qa,{recursive:true});const sandbox=fs.mkdtempSync(path.join(qa,'mark-test-'));
    const entry=path.join(sandbox,'entry'),renderer=path.join(sandbox,'renderer');
    fs.mkdirSync(entry);
    fs.writeFileSync(path.join(entry,'index.html'),'<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; img-src \'self\'; style-src \'self\'"><div id="app"></div><script type="module" src="./entry.tsx"></script>');
    const component=path.relative(entry,path.join(root,'src','renderer','provider-logo.tsx')).replaceAll('\\','/');
    fs.writeFileSync(path.join(entry,'entry.tsx'),`import React from 'react';import {createRoot} from 'react-dom/client';import {ProviderLogo} from '${component}';
       createRoot(document.getElementById('app')).render(<><ProviderLogo provider="codex" labelled/><svg><ProviderLogo provider="claude" labelled/></svg></>);`);
    const {build}=await import('vite');await build({root:entry,configFile:false,logLevel:'silent',base:'./',build:{outDir:renderer,emptyOutDir:true}});
    const stage=(dir,...flags)=>spawnSync('pwsh.exe',['-NoLogo','-NoProfile','-File',path.join(root,'scripts','provider-marks.ps1'),'-Renderer',dir,'-Synthetic',...flags],{encoding:'utf8',timeout:12000,windowsHide:true});
    const good=stage(renderer);assert.equal(good.status,0,good.stderr);
    const marks=path.join(renderer,'provider-marks');
    assert.deepEqual(fs.readdirSync(marks).sort(),['antigravity.png','claude.png','codex.png','dsh.png','grokbot.png']);
    for(const name of fs.readdirSync(marks)){
      const b=fs.readFileSync(path.join(marks,name));assert.equal(b.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
      assert.equal(b.readUInt32BE(16),32);assert.equal(b.readUInt32BE(20),32);assert.ok(b.length<10000);
    }
    assert.notEqual(stage(path.join(root,'src','renderer')).status,0);
    // Never write through a junction into a different target, even under the .local root.
    const other=path.join(sandbox,'other'),link=path.join(sandbox,'link');
    fs.mkdirSync(path.join(other,'renderer'),{recursive:true});fs.writeFileSync(path.join(other,'renderer','index.html'),'');
    fs.symlinkSync(other,link,'junction');assert.notEqual(stage(path.join(link,'renderer')).status,0);
    assert.ok(!fs.existsSync(path.join(other,'renderer','provider-marks')));
    fs.unlinkSync(path.join(marks,'claude.png')); // test one missing optional application: no real logos or profiles
    const {default:electron}=await import('electron');
    const proc=spawnSync(electron,[self,renderer,sandbox],{windowsHide:true,timeout:13000,encoding:'utf8'});
    assert.equal(proc.status,0,[proc.error,proc.stdout,proc.stderr].filter(Boolean).join('\n'));
  });
}else{
  const {app,BrowserWindow}=await import('electron');
  const run=async()=>{
    const temporary=path.join(process.argv[3],'userdata');fs.mkdirSync(temporary,{recursive:true});app.setPath('userData',temporary);
    await app.whenReady();
    const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
    const seen=[];win.webContents.session.webRequest.onBeforeRequest((d,done)=>{seen.push(d.url);done({cancel:!d.url.startsWith('file:')});});
    await win.loadFile(path.join(process.argv[2],'index.html'));
    const end=Date.now()+8000;let ok=false;
    do{
      ok=await win.webContents.executeJavaScript(`document.querySelector('[data-provider="codex"] image')?.getAttribute('href')==='./provider-marks/codex.png'&&
        document.querySelector('[data-provider="claude"] text')?.textContent==='Cl'&&document.querySelector('[data-provider="claude"]')?.getAttribute('aria-label')==='Claude 桌面版'`);
      if(!ok)await new Promise(r=>setTimeout(r,50));
    }while(!ok&&Date.now()<end);
    assert.equal(ok,true,'actual Electron SVG must load a local image and render readable fallback if missing');
    assert.ok(seen.some(u=>u.endsWith('/provider-marks/codex.png')));assert.ok(seen.every(u=>u.startsWith('file:')));
    win.destroy();app.exit(0);
  };
  void run().catch(e=>{console.error(e);app.exit(1);});
}
