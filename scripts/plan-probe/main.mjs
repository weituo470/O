import {app,BrowserWindow,ipcMain,safeStorage,session,shell} from 'electron';
import {mkdirSync,readFileSync,writeFileSync,renameSync,lstatSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {isAbsolute,join} from 'node:path';
import {AUTH,browserAuthorization,exchange,revoke,catalog,inference,ProbeError} from './protocol.mjs';

// Standalone developer probe: never imports O's production workspace or auth.
const fixture=process.argv.includes('--fixture');
const qa=fixture&&isAbsolute(process.env.O_PLAN_PROBE_QA_ROOT??'')?process.env.O_PLAN_PROBE_QA_ROOT:null;
const dir=qa??join(app.getPath('appData'),fixture?'O-Plan-Probe-Fixture':'O-Plan-Probe');
mkdirSync(dir,{recursive:true,mode:0o700});app.setName('O · 连接总管实验');app.setPath('userData',dir);app.setPath('sessionData',dir);
if(!app.requestSingleInstanceLock()){app.exit(0);}
else void ready().catch(()=>{app.exit(1);});

async function ready(){
  await app.whenReady();
  const page=new URL('./index.html',import.meta.url).href,deadline=()=>AbortSignal.timeout(10_000);
  // Separate main-process networking from the fully offline renderer.
  const local=session.fromPartition('o-probe-ui',{cache:false});
  local.webRequest.onBeforeRequest((d,done)=>done({cancel:![page,new URL('./ui.js',import.meta.url).href,new URL('./ui.css',import.meta.url).href].includes(d.url)}));
  local.setPermissionCheckHandler(()=>false);local.setPermissionRequestHandler((_w,_p,re)=>re(false));
  const transport=fixture?null:session.fromPartition('o-probe-network',{cache:false});
  const fetcher=(u,init)=>transport.fetch(u,{...init,credentials:'omit'});
  const win=new BrowserWindow({title:'O · 连接总管实验',show:!qa,width:600,height:655,minWidth:390,minHeight:470,backgroundColor:'#f8f7fa',
    autoHideMenuBar:true,webPreferences:{session:local,preload:fileURLToPath(new URL('./preload.cjs',import.meta.url)),
      sandbox:true,contextIsolation:true,nodeIntegration:false}});
  win.removeMenu();win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  if(qa){win.webContents.setBackgroundThrottling(false);win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setSkipTaskbar(true);win.showInactive();}
  win.webContents.on('will-navigate',(e,to)=>{if(to!==page)e.preventDefault();});
  const hostFile=join(dir,'host-id'),bindingFile=join(dir,'registration.bin');
  const idRegex=/^urn:uuid:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u;
  function read(file){
    try{const s=lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>12_000)throw new ProbeError('store');
      return readFileSync(file);}
    catch(e){if(e.code==='ENOENT')return null;throw e;}
  }
  function hostId(){
    const old=read(hostFile)?.toString('utf8');
    if(old){if(!idRegex.test(old))throw new ProbeError('store');return old;}
    const id='urn:uuid:'+randomUUID();writeFileSync(hostFile,id,{mode:0o600,flag:'wx'});return id;
  }
  function storageReady(){return safeStorage.isEncryptionAvailable()&&(!['linux'].includes(process.platform)||safeStorage.getSelectedStorageBackend()!=='basic_text');}
  function registrations(){
    const raw=read(bindingFile);if(!raw)return [];
    if(!storageReady())throw new ProbeError('store');
    try{const p=JSON.parse(safeStorage.decryptString(raw));
      if(!Array.isArray(p)||p.length>12||p.some(x=>!x||typeof x.clientId!=='string'||!/^oaiapp_[A-Za-z0-9_-]{6,160}$/u.test(x.clientId)||typeof x.sub!=='string'||!x.sub||x.sub.length>250))throw Error();
      return p;
    }catch{throw new ProbeError('store');}
  }
  function saveBinding(p){
    if(!storageReady())throw new ProbeError('store');
    const tmp=bindingFile+'.'+randomUUID()+'.tmp';
    const previous=registrations();const next=[{clientId:p.clientId,sub:p.sub},...previous.filter(x=>x.clientId!==p.clientId)].slice(0,12);
    writeFileSync(tmp,safeStorage.encryptString(JSON.stringify(next)),{mode:0o600,flag:'wx'});
    renameSync(tmp,bindingFile);
  }
  const fixtureModels=[{id:'example-vision',label:'示例多模态模型',vision:true},{id:'example-text',label:'示例文本模型',vision:false}];
  let active=null,models=[],receipt=null,error=null,busy='',controller=null,signedOut=null;
  const state=()=>({fixture,busy,account:active?.identity.label??null,hasPlan:!!active?.plan,
    result:receipt,models,error,signOut:signedOut,expired:!!active?.plan&&active.expires<=Date.now()+2000});
  const allowed=new Set(['state','connect','different','models','text','image','disconnect','cancel']);
  ipcMain.handle('o:plan-probe',async(e,op,id)=>{
    if(e.sender!==win.webContents||e.senderFrame!==win.webContents.mainFrame||e.senderFrame.url!==page||!allowed.has(op))
      throw Error('不允许这个操作。');
    if(op==='state')return state();
    if(op==='cancel'){controller?.abort();return state();}
    if(busy)return state();
    receipt=null;error=null;signedOut=null;controller=new AbortController();const signal=controller.signal;busy=op;
    try{
      if(op==='connect'||op==='different'){
        if(active)throw new ProbeError('sign-out-first');
        if(fixture){
          active={identity:{label:'示例账号'},plan:true,expires:Date.now()+3600_000};
          models=fixtureModels;
        }else{
          if(!storageReady())throw new ProbeError('store');
          const saved=op==='different'?null:registrations()[0]??null;
          const response=await browserAuthorization(hostId(),url=>{
            if(new URL(url).origin!==AUTH)throw new ProbeError('authorization-failed');
            return shell.openExternal(url);
          },saved,signal);
          const next=await exchange(response,fetcher,signal);
          if(signal.aborted)throw new ProbeError('cancelled');
          saveBinding(next.identity);active=next;models=[];
          if(next.plan)models=await catalog(next,fetcher,signal);
        }
      }else if(op==='disconnect'){
        const old=active;active=null;models=[];
        try{signedOut=fixture||await revoke(old,fetcher,deadline())?'revoked':'local-only';}catch{signedOut='local-only';}
      }else if(op==='models'){
        models=fixture&&active?fixtureModels:await catalog(active,fetcher,signal);
      }else{
        const selected=typeof id==='string'&&models.find(m=>m.id===id);
        if(!active||!selected)throw new ProbeError('bad-model');
        if(fixture){
          if(op==='image'&&selected.vision===false)throw new ProbeError('no-vision');
          const expected=op==='image'?'BLUE':'O-TEST-333221';
          receipt={mode:op,requested:id,model:id,expected,text:expected,passed:true};
        }else{
          const r=await inference(active,models,id,op,fetcher,signal);
          if(!signal.aborted)receipt={mode:op,...r};
        }
      }
    }catch(e){error=e instanceof ProbeError?e.code:'unknown';}
    finally{busy='';controller=null;}
    return state();
  });
  app.on('second-instance',()=>{if(win.isMinimized())win.restore();win.show();win.focus();});
  app.on('before-quit',()=>{controller?.abort();active=null;models=[];});
  app.on('window-all-closed',()=>app.quit());
  await win.loadURL(page);
}
