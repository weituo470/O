import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, safeStorage, session, shell, Tray } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { existsSync,mkdirSync } from 'node:fs';
import { isAbsolute, join, relative, sep, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';

import { CONTINUE_CHANNEL, FLOW_CHANNEL, FLOW_CONTINUE_CHANNEL, FLOW_TRACK_CHANNEL, HAND_CHANNEL, HAND_REQUESTED, ITEMS_CHANNEL, REFRESH_CHANNEL,
  REVIEW_CHANNEL, SEARCH_CHANNEL, SOURCES_CHANNEL, STATUS_CHANNEL, STEWARD_CHANNEL, STEWARD_FOCUS, STEWARD_CHANGED, STEWARD_SHORTCUT } from '../shared/desktop.js';
import {isStewardEffort,PROVIDER_NAMES,type WorkspaceStatus,type StewardModelCatalog,type StewardModelState} from '../shared/desktop.js';
import { openWorkspace } from './db/workspace.mjs';
import { IndexReader } from './index/store.mjs';
import { RefreshLoop } from './index/refresh.mjs';
import { TrayRefresh } from './index/tray-refresh.mjs';
import { deviceScope, isScopeQuestion } from './device-scope.mjs';
import type { Provider, SourceConfig } from './sources/contracts.mjs';
import { SourceRegistry } from './sources/permissions.mjs';
import { ItemStore, isUuid, validatedRef } from './items/store.mjs';
import { ReturnSuggestionsStore } from './return-suggestions.mjs';
import { RETURN_SUGGESTIONS_CHANNEL, type ContinuationResult, type SessionRef } from '../shared/desktop.js';
import { FlowStore } from './items/flow.mjs';
import { defaultLaunchPorts, makeContinuation } from './launch/codex.mjs';
import { ReviewStore } from './items/review.mjs';
import { record } from './sources/contracts.mjs';
import { HandShortcut, isShortcut } from './shortcut.mjs';
import { dshHome, isDefaultDsh, manageDshBridge } from './launch/dsh-setup.mjs';
import type { ShortcutPort } from './shortcut.mjs';
import { askOfficialCodex, prepareBrief, StewardStore } from './steward.mjs';
import type { StewardEngine } from './steward.mjs';
import { readStewardCatalog } from './steward-models.mjs';
import {ApiConnectionStore, callStewardApi, StewardApiError, type ApiFetch} from './steward-api.mjs';
import {API_NAMES, type ApiSettings} from '../shared/steward-api.js';
import {isEvidenceQuestion} from './steward-search.mjs';
import {locateProjectTerm,locateProjectReply} from './steward-locate.mjs';
import {handoffQuery,handoffBrief} from './steward-handoff.mjs';
import {HandoffReminder} from './handoff-reminder.mjs';
import { StewardMemory, selectMemory, recallOpportunity } from './steward-memory.mjs';
import { readPersonCard,editPersonCard } from './steward-card.mjs';
import { discoverMemories } from './steward-discovery.mjs';
import { buildPortfolio, portfolioReply, portfolioIntent } from './steward-portfolio.mjs';
import { StewardInquiry, type Inquiry } from './steward-inquiry.mjs';
import {portraitIntent,portraitReply,exchangeExposesGap} from './steward-portrait.mjs';
import { StewardLearning } from './steward-learning.mjs';
import { registeredSources,addRegistered, type ProjectSourceReport } from './steward-project-sources.mjs';
import { SettlementService } from './settlement-service.mjs';
import {decodeChatMedia} from './chat-media.mjs';
import { approvedDirectory, Delegations, officialDispatch, type DispatchRunner } from './delegation.mjs';

const rendererRoot = fileURLToPath(new URL('../../renderer/', import.meta.url));
const indexPath = join(rendererRoot, 'index.html');
const indexUrl = pathToFileURL(indexPath).href;
const preloadPath = fileURLToPath(new URL('../preload/bridge.cjs', import.meta.url));

type DesktopIO = {
  writeClipboard: (text:string)=>void;
  mkdir: (path: string) => void;
  openDatabase: typeof openWorkspace;
  observeRequest: (url: string, allowed: boolean) => void;
};
const defaultIO: DesktopIO = {
  writeClipboard: (text)=>clipboard.writeText(text),
  mkdir: (path) => { mkdirSync(path, { recursive: true }); },
  openDatabase: openWorkspace,
  observeRequest: () => {},
};

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

// Same gate attached to Chromium requests in production and instrumented in QA.
export function createRequestGate(root: string, observe: DesktopIO['observeRequest']) {
  return (target: string): boolean => {
    let allowed = false;
    try {
      const url = new URL(target);
      allowed = url.protocol === 'file:' && !url.host && inside(root, fileURLToPath(url));
    } catch {
      // Reject malformed URLs and paths.
    }
    observe(target, allowed);
    return allowed;
  };
}

function trayIcon() {
  // Draw three white stepping marks on the brand's purple tile (Windows BGRA).
  const size = 32;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 3; y < 29; y++) {
    for (let x = 3; x < 29; x++) {
      const edge = (x < 5 || x >= 27) && (y < 5 || y >= 27);
      if (edge) continue;
      const mark = (x >= 8 && x < 12 && y >= 17 && y < 24)
        || (x >= 14 && x < 18 && y >= 13 && y < 24)
        || (x >= 20 && x < 24 && y >= 8 && y < 24);
      const i = (y * size + x) * 4;
      pixels.set(mark ? [255, 255, 255, 255] : [177, 67, 93, 255], i);
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}

export function configureDesktop(dataDir: string, mkdir = defaultIO.mkdir) {
  if (!isAbsolute(dataDir)) throw new Error('ALL_DATA_DIR must be an absolute directory');
  mkdir(dataDir);
  app.setName('O');
  app.setPath('userData', dataDir);
  app.setPath('sessionData', dataDir);
  app.enableSandbox();
  app.commandLine.appendSwitch('disable-background-networking');
}

export async function startDesktop(options: {
  show?: boolean;
  io?: Partial<DesktopIO>;
  sources?: readonly SourceConfig[];
  fixtureSources?: readonly SourceConfig[];
  shortcutPort?: ShortcutPort;
  sourcePicker?: (provider: Provider) => Promise<string | null>;
  sourceDefaults?: Partial<Record<Provider,string>>; // trusted main-process fixtures only
  policyHome?: string; // trusted main-process fixtures only, never accepted over IPC
  launchPorts?: ReturnType<typeof defaultLaunchPorts>;
  openDemo?: () => Promise<void>;
  stewardEngine?: StewardEngine; // test fixtures only; never exposed over IPC
  stewardModels?: StewardModelCatalog; // trusted main-process fixtures; demo never reads a real account's model list
  stewardApiFetch?: ApiFetch; // trusted main-process contract tests only; never exposed over IPC
  stewardShortcutPort?: ShortcutPort;
  dispatchFixture?: {run:DispatchRunner;pick:()=>Promise<string|null>;confirm:(directory:string,text:string)=>Promise<boolean>;directory?:(directory:string)=>Promise<string|null>}; // main-process isolated tests only
} = {}) {
  const io = { ...defaultIO, ...options.io };
  await app.whenReady();
  const localSession = session.fromPartition('all-local');
  localSession.setPermissionCheckHandler(() => false);
  localSession.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  const allowed = createRequestGate(rendererRoot, io.observeRequest);
  localSession.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !allowed(details.url) }));
  const dbPath = join(app.getPath('userData'), 'all.sqlite');
  const db = io.openDatabase(dbPath);
  const reader = new IndexReader(db);
  const home = homedir();
  const starts:Partial<Record<Provider,string>> = options.sourceDefaults ?? {
    codex: join(home,'.codex'), dsh: join(home,'.dsh'),
    // A missing Electron KnownFolder (e.g. a redirected/isolated profile)
    // must not prevent ALL starting just to offer an optional source.
    grokbot: join(process.env.APPDATA || join(home,'AppData','Roaming'),'Grok Bot'),
    antigravity:join(home,'.gemini','antigravity'),
    claude:join(home,'Downloads','Claude Export'),
  };
  const configured = new SourceRegistry(db, provider => starts[provider]);
  const fixed = options.fixtureSources ?? options.sources;
  const getSources = () => fixed ?? configured.enabled();
  const receiptPath=join(app.getPath('userData'),'settlement.sqlite');
  const policyHome=options.policyHome??(fixed?join(app.getPath('userData'),'isolated-agent-profiles'):undefined);
  let receipts:SettlementService|undefined;
  function settlements(){return receipts??=new SettlementService(db,receiptPath,getSources,policyHome,!!fixed,io.writeClipboard);}
  const receiptTimer=setInterval(()=>{if(!closing&&(receipts||existsSync(receiptPath))){
    try{settlements().background(()=>refresher.refresh());}catch{/* never interrupt native tools or block the rest of the workbench */}}},20000);
  receiptTimer.unref();
  const handoffReminder=new HandoffReminder(db,getSources);
  let priorHandoff=handoffReminder.updated();
  function syncHandoff(){if(closing)return;const value=handoffReminder.updated();
    if(value!==priorHandoff){priorHandoff=value;notifySteward();}}
  const refresher = new RefreshLoop(dbPath, getSources(),syncHandoff);
  const trayRefresh = new TrayRefresh(db);
  const items = new ItemStore(db);
  const flow = new FlowStore(db, getSources);
  const returns = new ReturnSuggestionsStore(db,flow,Date.now,!!options.fixtureSources);
  function noteReturn(ref:unknown,action:unknown,result:ContinuationResult){
    // Record an explicit request by the user, not proof of activity in another tool.
    // Copies, failed attempts, previews and background indexing do not train this signal.
    if(options.fixtureSources||!ref||(action!=='open'&&action!=='terminal')||
        (result.outcome!=='requested'&&result.outcome!=='selected')) return;
    try{returns.recordContinued(validatedRef(ref));}catch{/* recommendation bookkeeping must not fail a native continuation */}
  }
  const reviews = new ReviewStore(db);
  const launchPorts = options.launchPorts ?? {...defaultLaunchPorts(),openClaudeWeb:(url:string)=>shell.openExternal(url)};

  const win = new BrowserWindow({
    title: 'O',
    width: 1160,
    height: 800,
    minWidth: 380,
    minHeight: 405,
    show: false,
    backgroundColor: '#f6f8fb',
    icon: trayIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      session: localSession,
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  win.removeMenu();

  const panelUrl = indexUrl + '?panel=steward';
  let panel: BrowserWindow | undefined;
  let panelReady: Promise<void> | undefined;
  let steward: StewardStore | undefined;
  let stewardPending=false;
  let apiBusy=false;
  let connections:ApiConnectionStore|undefined;
  let apiTestAbort:AbortController|undefined;
  let stewardAbort:AbortController|null=null;
  let contextDialog=false;
  let closing = false;
  let stewardShortcut = false;
  const stewardPort = options.stewardShortcutPort ?? (options.shortcutPort ? undefined : globalShortcut);
  function store() {
    if(!steward){
      const opened=new StewardStore(join(app.getPath('userData'),'steward.sqlite'));
      try{opened.interruptWaiting();steward=opened;}catch(e){opened.db.close();throw e;}
    }
    return steward;
  }
  function apiStore(){
    return connections??=new ApiConnectionStore(join(app.getPath('userData'),'steward-api.local.json'),{
      async seal(key){
        if(!['win32','darwin'].includes(process.platform)||!await safeStorage.isAsyncEncryptionAvailable())throw Error('secure storage unavailable');
        return (await safeStorage.encryptStringAsync(key)).toString('base64');
      },
      async open(cipher){
        if(!['win32','darwin'].includes(process.platform)||!await safeStorage.isAsyncEncryptionAvailable())throw Error('secure storage unavailable');
        const result=await safeStorage.decryptStringAsync(Buffer.from(cipher,'base64'));
        if(!result.result)throw Error('secure storage unavailable');
        return result.result;
      },
    });
  }
  function legacyDefault(){
    return !!(options.stewardModels||options.stewardEngine||store().selectedModel()||store().selectedEffort());
  }
  function apiSettings():ApiSettings{
    try{return apiStore().view(legacyDefault());}catch{
      return {connections:[],active:null,legacy:false,error:'模型连接配置无法读取。原配置未覆盖；本机功能仍可使用。'};
    }
  }
  let lastModels:StewardModelCatalog|undefined,modelsAt=0;
  function modelInfo(fresh=false):StewardModelState{
    if(!lastModels||fresh||Date.now()-modelsAt>=30000){
      lastModels=options.stewardModels??(options.fixtureSources?{defaultModel:null,options:[],catalogNote:'示例工作区不读取真实模型目录。'}:readStewardCatalog());modelsAt=Date.now();
    }
    return {...lastModels,selected:store().selectedModel(),effort:store().selectedEffort()};
  }
  let memoryStore:StewardMemory|undefined;
  const memory=()=>memoryStore??=new StewardMemory(store().db);
  const questions=()=>inquiries??=new StewardInquiry(store().db);
  let inquiries:StewardInquiry|undefined,openQuestion:Inquiry|null=null;
  const askEnabled=()=>store().db.prepare("SELECT value FROM steward_settings WHERE key='ask-enabled'").get()?.value!==0;
  let catalog:ProjectSourceReport={entries:[],readFiles:0,skipped:0,present:false},catalogAt=0;
  function dossier(snap=flow.snapshot(),facts=memory().facts()){
    if(!options.fixtureSources&&!fixed&&learner?.status().enabled){
      if(Date.now()-catalogAt>300000){
        const desktop=app.getPath('desktop');
        catalog=registeredSources(join(desktop,'dist','projects.json'),[desktop,app.getPath('documents')]);catalogAt=Date.now();
      }
      return buildPortfolio(snap,facts,map=>addRegistered(map,catalog));
    }
    return buildPortfolio(snap,facts);
  }
  let learner:StewardLearning|undefined;
  const learning=()=>learner??=new StewardLearning({workspace:db,local:store().db,memory:memory(),sources:getSources,
    projectNames:()=>dossier().projects.map(p=>p.name),changed:()=>{if(!closing)notifySteward();}});
  const canInterview=()=>!options.fixtureSources&&askEnabled()&&learning().status().enabled;
  function openPortrait(map:ReturnType<typeof dossier>){
    if(!canInterview())return null;
    const q=questions().startPortrait(map);
    if(q?.mode==='portrait')openQuestion=q;
    return q?.mode==='portrait'?q:null;
  }
  function needsPortraitOnIdle(){
    if(questions().portraitState().active)return true;
    // Check the last exchange on an upgrade, rather than making the user repeat a question
    // that the previous version already answered with "I don't know you".
    const last=store().db.prepare('SELECT role,substr(text,1,1000) text FROM steward_message ORDER BY id DESC LIMIT 2').all();
    const user=last.find(r=>r.role==='user'),assistant=last[0]?.role==='assistant'?last[0]:undefined;
    if(user&&exchangeExposesGap(String(user.text),String(assistant?.text??'')))return true;
    // Sparse personal information is itself a signal, even absent a trigger phrase.
    // A single ready clue suffices; titles / directory names do not establish identity.
    const known=new Set(store().db.prepare("SELECT DISTINCT facet FROM steward_memory WHERE kind='person' AND status='confirmed' AND facet IN ('goal','background','preference')").all().map(r=>String(r.facet)));
    const about=store().profile().about.trim();
    if(about)known.add('background');
    if(/目标|愿景|志向|想实现|希望(?:成为|做到)/u.test(about))known.add('goal');
    if(/偏好|我(?:更)?喜欢|我习惯|我倾向/u.test(about))known.add('preference');
    return known.size<=1&&!!store().db.prepare("SELECT 1 FROM steward_memory WHERE (kind='person' AND status='pending') OR (kind='project' AND status='confirmed') LIMIT 1").get();
  }
  function state(){const api=apiSettings();return { nickname:store().nickname(),handoffUpdated:handoffReminder.updated(),
    model:api.active==='codex'?modelInfo():{defaultModel:null,options:[],catalogNote:'',selected:null,effort:null},api,
    profile:store().profile(),projectContext:store().enabled(),pending:stewardPending,
    messages:store().messages(),memory:memory().counts(),shortcut:stewardShortcut,demo:!!options.fixtureSources,
    learning:learning().status(),registry:{projects:catalog.entries.length,docs:catalog.readFiles,skipped:catalog.skipped},
    sourceCoverage:reader.status().details.map(s=>({provider:s.provider,available:s.status!=='unavailable',files:s.files.discovered,skipped:s.files.skipped,failed:s.files.failed})),
    inquiry:openQuestion,askEnabled:askEnabled(),portraitTask:questions().portraitState()};}
  function notifySteward(){
    for(const w of [win,panel]){
      if(w && !w.isDestroyed() && !w.webContents.isLoadingMainFrame())w.webContents.send(STEWARD_CHANGED);
    }
  }
  async function openSteward(){
    if(!panel || panel.isDestroyed()){
      panel=new BrowserWindow({ title:'O · 总管',width:650,height:660,minWidth:360,minHeight:440,show:false,
        alwaysOnTop:true,skipTaskbar:true,autoHideMenuBar:true,backgroundColor:'#faf9f7',icon:trayIcon(),
        webPreferences:{session:localSession,preload:preloadPath,contextIsolation:true,sandbox:true,nodeIntegration:false,webviewTag:false} });
      const view=panel;
      view.removeMenu();
      view.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      view.webContents.on('will-navigate',e=>e.preventDefault());
      view.webContents.on('will-redirect',e=>e.preventDefault());
      view.on('close',e=>{if(!closing){e.preventDefault();view.hide();}});
      panelReady=view.loadURL(panelUrl).catch(e=>{if(!view.isDestroyed())view.destroy();throw e;});
    }
    await panelReady;
    if(!panel || panel.isDestroyed())return;
    if(panel.isMinimized())panel.restore();
    panel.show();
    panel.focus();
    panel.webContents.send(STEWARD_FOCUS);
  }
  try{stewardShortcut=stewardPort?.register(STEWARD_SHORTCUT,()=>void openSteward().catch(()=>{}))??false;}catch{/* Tray remains available. */}

  function verify(event: IpcMainInvokeEvent, count: number, expected: number) {
    if (
      count !== expected
      || event.sender !== win.webContents
      || !event.senderFrame
      || event.senderFrame !== win.webContents.mainFrame
      || event.senderFrame.url !== indexUrl
    ) throw new Error('Workspace request not allowed');
  }
  const dispatchParent=()=>panel&&!panel.isDestroyed()&&panel.isFocused()?panel:win;
  const dispatch=new Delegations(db,!!options.fixtureSources,{
    run:options.dispatchFixture?.run??officialDispatch(async()=> (await launchPorts.discover()).codex,
      ()=>localSession.resolveProxy('https://chatgpt.com')),
    directory:options.dispatchFixture?.directory??approvedDirectory,
    pick:options.dispatchFixture?.pick??(async()=>{
      const r=await dialog.showOpenDialog(dispatchParent(),{title:'选择派单的本机项目目录',properties:['openDirectory','dontAddToRecent']});
      return r.canceled?null:r.filePaths[0]??null;
    }),
    confirm:options.dispatchFixture?.confirm??(async(directory,text)=>{
      const r=await dialog.showMessageBox(dispatchParent(),{title:'O · 确认新会话派单',type:'question',message:'在 Codex 新会话发送这项任务？',
        detail:directory+'\n\n'+text.slice(0,320)+(text.length>320?'…（完整内容见派单草稿）':'')+
        '\n\nALL 不附上总管聊天或人物卡。Codex 可按任务读取项目资料，使用本机 ChatGPT 登录与只读沙箱；这会消耗可用额度。',
        buttons:['取消','发给 Codex'],defaultId:0,cancelId:0,noLink:true});
      return r.response===1;
    }),
    copy:io.writeClipboard,
    open:async(id)=>{
      const expected=win32.normalize(join(home,'.codex')).replace(/\\+$/u,'').toLowerCase();
      const s=getSources().find(p=>p.provider==='codex'&&win32.normalize(p.root).replace(/\\+$/u,'').toLowerCase()===expected);
      if(s){
        const ref={provider:'codex' as const,profile:s.profile,nativeId:id};
        if(!flow.location(ref))await refresher.refresh();
        const r=await flow.continueSession(ref,'open',launchPorts,!!options.fixtureSources);
        if(r.reason!=='missing_source'){noteReturn(ref,'open',r);return r;}
      }
      return {outcome:'unavailable',reason:'missing_source',fallback:null};
    },
  });
  ipcMain.handle('all:steward-dispatch',(event,...args:unknown[])=>{
    const validWindow=event.sender===win.webContents?win:panel&&event.sender===panel.webContents?panel:null;
    if(!validWindow||args.length!==1||!event.senderFrame||event.senderFrame!==validWindow.webContents.mainFrame
        ||event.senderFrame.url!==indexUrl)throw Error('Dispatch request not allowed');
    return dispatch.execute(args[0],event.sender.id);
  });
  function layoutPreference(): {focus:boolean;share:number} {
    const raw=db.prepare("SELECT value FROM workspace_meta WHERE key='steward-layout'").get()?.value;
    if(typeof raw==='string')try{
      const x=JSON.parse(raw);
      if(typeof x?.focus==='boolean'&&Number.isFinite(x.share)&&x.share>=30&&x.share<=72)
        return {focus:x.focus,share:x.share};
    }catch{/* An unreadable visual preference must never prevent opening the workspace. */}
    return {focus:false,share:45};
  }
  function status(): WorkspaceStatus {
    const data = reader.status();
    return { ...data, sources: getSources().length, fixture: !!options.fixtureSources, demoAvailable: !fixed && !!options.openDemo,
      refreshing: refresher.busy, refreshFailed: refresher.failed,
      pendingSettlementRatings:receipts?.pendingRatings()??0,
      stewardCollapsed:db.prepare("SELECT value FROM workspace_meta WHERE key='steward-collapsed'").get()?.value==='1',
      stewardLayout:layoutPreference() };
  }
  ipcMain.handle(STEWARD_CHANNEL, async (event,...args:unknown[])=>{
    if(args.length!==1)throw new Error('总管请求不允许。');
    const floating=!!panel && !panel.isDestroyed() && event.sender===panel.webContents
      && event.senderFrame===panel.webContents.mainFrame && event.senderFrame?.url===panelUrl;
    if(!floating)verify(event,args.length,1);
    const raw=record(args[0]),localReport=raw?.op==='local-report';
    if(localReport&&(Object.keys(raw).length!==2||!['scope','handoff'].includes(String(raw.report))))throw Error('没有这个本机简报。');
    const req:ReturnType<typeof record>=localReport?{op:'send',text:raw.report==='scope'?'本机观察范围':'工作交接简报'}:raw;
    if(req?.op==='state')return state();
    if(req?.op==='api-test'||req?.op==='api-save'||req?.op==='api-default'||req?.op==='api-remove'){
      if(options.fixtureSources)throw Error('示例工作区不能配置或访问真实模型。');
      if(stewardPending||contextDialog||apiBusy)throw Error('还有操作正在进行，请稍后再试。');
      apiBusy=true;
      try{
        const registry=apiStore();
        if(req.op==='api-test'){
          const controller=new AbortController();apiTestAbort=controller;
          const access=await registry.testAccess(req.draft);
          const r=await callStewardApi(access,null,controller.signal,options.stewardApiFetch);
          return {...state(),apiNotice:'测试通过：'+access.profile.model+(r.reported&&r.reported!==access.profile.model?'（接口返回 '+r.reported+'）':'')+' 已返回文字。未发送个人资料或附件。'};
        }
        if(req.op==='api-save')await registry.save(req.draft,req.makeDefault===true);
        else if(req.op==='api-remove')registry.remove(req.id,req.revision);
        else registry.setDefault(req.id,req.revision);
        if(!closing)notifySteward();
        return closing?undefined:state();
      } finally {apiTestAbort=undefined;apiBusy=false;}
    }
    if(req?.op==='set-model'){
      if(stewardPending||contextDialog||apiBusy)throw Error('当前请求还没结束，请稍后切换模型。');
      if(options.fixtureSources&&!options.stewardModels)throw Error('示例工作区不能修改真实模型设置。');
      if(apiSettings().active!=='codex')throw Error('当前没有使用 Codex 通道。');
      const models=modelInfo(true);
      if(req.model!==null && (typeof req.model!=='string'||!models.options.some(m=>m.id===req.model)))throw Error('模型不在当前 Codex 目录中，未更改设置。');
      const effective=req.model??models.defaultModel;
      const strength=Object.hasOwn(req,'effort')?req.effort:models.effort;
      if(strength!==null&&(!isStewardEffort(strength)||!models.options.find(o=>o.id===effective)?.efforts?.includes(strength)))
        throw Error('该模型不支持所选思考强度，请重新选择。原设置未改变。');
      store().setModel(req.model as string|null,strength);notifySteward();return state();
    }
    if(req?.op==='person-card')return {...state(),personCard:readPersonCard(store().db)};
    if(req?.op==='edit-person-card'){
      if(options.fixtureSources||stewardPending||contextDialog)throw Error('当前无法更改人物卡。');
      memory();editPersonCard(store().db,req.edit);
      if(questions().portraitState().active){openQuestion=null;openPortrait(dossier());}
      notifySteward();return {...state(),personCard:readPersonCard(store().db)};
    }
    if(req?.op==='memories')return {...state(),memoryPage:memory().page(req.group,req.page,req.personOnly===true)};
    if(req?.op==='learning' && typeof req.enabled==='boolean'){
      if(contextDialog||stewardPending||options.fixtureSources)throw Error('请等当前操作结束。');
      if(req.enabled){
        contextDialog=true;
        try{
          const confirm=options.stewardEngine?{response:1}:await dialog.showMessageBox(floating?panel!:win,{type:'question',title:'让总管在本机整理',
            message:'持续整理当前已接入来源和登记项目？',
            detail:'逐条检查总管及已接入工具当前账户的本地会话（含归档）。保留你本人发言中的候选短句，不复制整段聊天。另读桌面 dist/projects.json 的项目字段，以及登记在桌面或文档下项目根的 README.md、STATUS.md。不会扫描整盘、登录云端或发送给模型。暂停后停止读取；新来源或新账户需要再次授权。',
            buttons:['取消','在本机开始'],cancelId:0,defaultId:0,noLink:true});
          if(closing)return;if(confirm.response!==1)return state();
        }finally{contextDialog=false;}
      }
      openQuestion=null;catalogAt=0;
      if(!req.enabled)catalog={entries:[],readFiles:0,skipped:0,present:false};
      learning().enable(req.enabled);notifySteward();return state();
    }
    if(req?.op==='ask-enabled'&&typeof req.enabled==='boolean'){
      store().db.prepare("INSERT OR REPLACE INTO steward_settings VALUES('ask-enabled',?)").run(+req.enabled);
      openQuestion=null;notifySteward();return state();
    }
    if(req?.op==='next-inquiry'){
      const st=learning().status();
      if(st.enabled&&askEnabled()&&!options.fixtureSources&&!stewardPending&&!contextDialog){
        const map=dossier(),portrait=needsPortraitOnIdle()?openPortrait(map):null;
        openQuestion=portrait??(!st.unread&&(st.total>0||catalog.present)?questions().next(map):null);
      }else if(!st.enabled||!askEnabled()||options.fixtureSources)openQuestion=null;
      return state();
    }
    if(req?.op==='pause-portrait'){
      if(!canInterview()||stewardPending||contextDialog||openQuestion?.mode!=='portrait'||req.id!==openQuestion.id)
        throw Error('当前没有这条可暂缓的了解任务。');
      questions().pausePortrait();openQuestion=null;notifySteward();
      return {...state(),memoryNotice:'已暂缓这轮了解任务，接下来两周不会主动重开。'};
    }
    if(req?.op==='respond-inquiry'){
      if(!learning().status().enabled||!askEnabled()||contextDialog||stewardPending||options.fixtureSources||typeof req.id!=='number'||
        !['answer','skip','never'].includes(String(req.action)))throw Error('当前无法处理补问。');
      const result=questions().respond(req.id,req.action as 'answer'|'skip'|'never',typeof req.text==='string'?req.text:undefined,dossier());
      openQuestion=null;
      if(questions().portraitState().active)openPortrait(dossier());
      notifySteward();return {...state(),memoryNotice:result.notice};
    }
    if(req?.op==='review-memory'||req?.op==='share-memory'){
      if(stewardPending||contextDialog||options.fixtureSources)throw Error('当前无法更改记忆。');
      if(req.op==='review-memory')memory().review(req.id,req.action,req.text,req.project);
      else if(typeof req.enabled==='boolean')memory().sharing(req.enabled);
      else throw Error('无效的共享选项。');
      notifySteward();return state();
    }
    if(!floating && req?.op==='layout'){
      if(typeof req.focus!=='boolean'||typeof req.share!=='number'||!Number.isFinite(req.share)||req.share<30||req.share>72)throw Error('无效的分栏设置。');
      db.prepare("INSERT INTO workspace_meta VALUES('steward-layout',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .run(JSON.stringify({focus:req.focus,share:Math.round(req.share*100)/100}));
      return state();
    }
    if(!floating && req?.op==='dock' && typeof req.collapsed==='boolean'){
      db.prepare("INSERT INTO workspace_meta VALUES('steward-collapsed',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .run(req.collapsed?'1':'0');
      return state();
    }
    if(req?.op==='hide' && floating){panel!.hide();return state();}
    if(req?.op==='rename'){
      store().rename(req.nickname);notifySteward();return state();
    }
    if(req?.op==='profile'){
      if(options.fixtureSources||contextDialog||stewardPending)throw new Error('当前无法修改个人资料。');
      if('expected' in req){
        const was=record(req.expected),now=store().profile();
        if(!was||was.address!==now.address||was.about!==now.about||was.share!==now.share)throw Error('资料已在另一处更新。请取消编辑并核对后再保存。');
      }
      store().saveProfile(req.profile);
      if(questions().portraitState().active){openQuestion=null;openPortrait(dossier());}
      notifySteward();return state();
    }
    if(req?.op==='project-context' && typeof req.enabled==='boolean'){
      if(stewardPending || contextDialog)throw new Error('请等当前操作完成。');
      if(options.fixtureSources && !options.stewardEngine)throw new Error('示例不会连接真实模型。');
      if(req.enabled && !store().enabled() && !options.stewardEngine){
        contextDialog=true;
        try{
          const yes=await dialog.showMessageBox(floating?panel!:win,{type:'question',title:'O · 参考本机项目',
            message:'允许总管回答时参考相关的本机项目？',
            detail:'开启后，在你发送消息且当前模型连接允许附带上下文时，才会附上相关项目的名称、目标、进展和会话标题。不会发送原工具的聊天全文。可随时关闭。',
            buttons:['取消','允许参考'],defaultId:0,cancelId:0,noLink:true});
          if(yes.response!==1)return state();
        }finally{contextDialog=false;}
      }
      store().enable(req.enabled);
      notifySteward();
      return state();
    }
    if(req?.op==='stop'){
      stewardAbort?.abort();
      return state();
    }
    if(req?.op==='copy-chat-text'){
      if(typeof req.text!=='string'||req.text.length>8000||!req.text.trim()||req.text.includes('\0'))throw Error('没有可复制的内容。');
      io.writeClipboard(req.text);return state();
    }
    if(req?.op==='send'){
      if(stewardPending || contextDialog || apiBusy)throw new Error('请等当前操作完成。');
      if(options.fixtureSources && !options.stewardEngine)throw new Error('示例不会连接真实模型。');
      const media=decodeChatMedia(req.attachments),hasMedia=media.length>0;
      const input=(typeof req.text==='string'?req.text.trim():'')||(hasMedia?'请描述并分析这些附件。':'');
      if(!hasMedia&&/^(?:(?:请)?(?:打开|查看|看看|展示|显示|给我看(?:看)?))?我的人物卡(?:片)?[。！!？?]?$/u.test(input))
        return {...state(),personCard:readPersonCard(store().db)};
      if(!input || input.length>2000 || input.includes('\0')) throw new Error('请输入不超过 2,000 字的消息。');
      const nick=store().nickname(),modelQuestion=input.startsWith(nick)?input.slice(nick.length).replace(/^[，,：:\s]+/u,''):input;
      if(isScopeQuestion(input)||(modelQuestion!==input&&isScopeQuestion(modelQuestion))){
        if(hasMedia)throw Error('本机观察范围不读取附件。请先移除附件再查询；没有发送。');
        const api=apiSettings(),conn=api.connections.find(p=>p.id===api.active), body=learning().status();
        const reply=deviceScope({sources:getSources(),details:reader.status().details,refreshFailed:refresher.failed,
          learning:body.enabled,permitted:body.permitted,tray:!fixed&&trayRefresh.enabled(),
          route:api.error?'unknown':api.active==='codex'?'context':!conn?'none':conn.shareContext?'context':'question-only',
          projectShare:store().enabled(),memoryShare:memory().counts().share,profileShare:store().profile().share});
        store().localReply(input,reply);notifySteward();return state();
      }
      const handoff=handoffQuery(input)??(modelQuestion!==input?handoffQuery(modelQuestion):null);
      if(handoff){
        if(hasMedia)throw Error('工作交接简报只查本机事项，不发送附件。请移除附件后重试，或另写普通聊天问题。');
        const brief=handoffBrief(db,flow,handoff);
        store().localReply(input,brief.reply,brief.links);
        if(brief.observedTakeovers){handoffReminder.seen(brief.observedTakeovers);priorHandoff=handoffReminder.updated();}
        notifySteward();return state();
      }
      if(localReport)throw Error('本机简报暂不可用，未发送给模型。');
      if(!hasMedia&&/^(?:\/model|(?:(?:你|总管)(?:现在|目前|当前)?|(?:现在|目前|当前)(?:你|总管)?)?(?:(?:用|使用|调用|配置)(?:的|的是|了)?(?:哪(?:个|款|一款)|什么)(?:大|语言)?模型|是(?:什么|哪个)(?:大|语言)?模型|(?:(?:使用|用)的|的)?模型(?:是什么|是哪(?:个|款))|模型设置|(?:的)?(?:思考|推理)强度(?:是什么|是多少|是(?:哪|几)(?:一)?档)?))[呢吗？?。！!\s]*$/iu.test(modelQuestion)){
        const api=apiSettings(), connection=api.connections.find(p=>p.id===api.active);
        if(api.active!=='codex'){
          store().localReply(input,connection?'总管使用 '+connection.label+' · '+connection.model+'（'+API_NAMES[connection.provider]+' API）。发送地址：'+connection.baseUrl+'。思考强度：'+(connection.effort??'跟随模型')+'。这条回答没有调用模型。':
            '还没有默认模型。点输入框下方「模型连接」配置 API；本机搜索和查找会话无需模型。');
          notifySteward();return state();
        }
        const m=modelInfo(true),selected=m.selected??m.defaultModel;
        const option=m.options.find(o=>o.id===selected);
        const choice=m.selected&&!option?'之前固定的模型不在当前最新系列，请重新选择后再发普通聊天。':
          selected?'下次需要模型时，会通过 Codex 订阅请求 '+selected+'（'+(m.selected?'你固定的模型':'按本机目录自动选择')+'）。':
          '现在是自动模式，本机没有可核对的模型目录，下一次由 Codex 决定。';
        const level=m.effort?(option?.efforts?.includes(m.effort)?'你设置的思考强度是 '+m.effort+'。':'原思考强度已不适用，需要重新选择。'):
          '思考强度跟随模型默认值'+(option?.defaultEffort?'（'+option.defaultEffort+'）':'')+'。';
        store().localReply(input,choice+level+' 点输入框下方的模型按钮可以更改。这条设置说明是本机回答，没有调用模型。');
        notifySteward();return state();
      }
      if(!hasMedia&&isEvidenceQuestion(input)){
        const engine=learning(), hits=engine.searchEvidence(input);
        const names={...PROVIDER_NAMES,steward:'总管'};
        const first=hits.find(h=>h.provider!=='steward');
        const reply=hits.length?'在本机已整理的本人发言里找到了相关会话（不是已确认的个人事实）：\n'+hits.map(h=>'· '+names[h.provider]+' · '+h.title+'（'+h.strength+'）').join('\n'):
          engine.status().enabled?'在目前可核对的本人发言里没找到。可能是措辞不同，也可能那段历史无法核对。':'本机整理已暂停，没有查询历史发言。';
        if(first&&first.provider!=='steward'){
          store().append(input,{reply,sessionKey:'S1'},{question:input,recent:[],projects:[{name:'',intent:'',progress:'',sessions:[{key:'S1',title:first.title,takeover:false,
            ref:{provider:first.provider,profile:first.profile,nativeId:first.nativeId}}]}]},-1,{kind:'local'});
        }else store().localReply(input,reply);
        notifySteward();return state();
      }
      const subjectTerm=hasMedia?null:locateProjectTerm(modelQuestion);
      if(subjectTerm){
        const engine=learning(), snapshot=flow.snapshot();
        const hits=engine.searchEvidence('本机查：'+subjectTerm)
          .flatMap(h=>h.provider!=='steward'&&h.strength==='完整短语'?[{provider:h.provider,profile:h.profile,nativeId:h.nativeId}]:[]);
        const match=locateProjectReply(subjectTerm,snapshot,hits,engine.projectProgress(subjectTerm),getSources().map(s=>s.provider));
        store().localReply(input,match.reply,match.links);
        notifySteward();return state();
      }
      if(!hasMedia&&/^(?:你|总管|本机)?(?:读了多少(?:记录|会话)?|整理(?:了多少|到哪了|进度(?:如何|怎么样)?)|资料收集进度|学习进度(?:如何|怎么样)?)[？?。！!\s]*$/u.test(input)){
        const s=learning().status();
        store().localReply(input,(s.enabled?'本机整理已开启':'本机整理已暂停')+'。共 '+s.total+' 条：完整 '+s.done+'，排除非本人 '+s.excluded+'，部分 '+s.partial+'，失败 '+s.failed+'，待读 '+s.unread+'。详情请看「记忆 → 看范围与缺口」。');
        notifySteward();return state();
      }
      const facts=memory().facts();
      const subject=hasMedia?null:portraitIntent(input);
      if(subject){
        const summary=portraitReply(subject,store().profile(),facts,memory().counts().pending);
        store().localReply(input,summary);
        const question=canInterview()?openPortrait(dossier(undefined,facts)):null;
        notifySteward();return {...state(),portraitOpened:!!question};
      }
      const personal=facts.filter(f=>f.kind==='person');
      const portrait=personal.length?'关于你，已确认 '+personal.length+' 条'+(personal.length>8?'（这里列最近 8 条，其余可在「记忆」查看）':'')+'：\n'+personal.slice(0,8).map(f=>'· '+f.text).join('\n'):'';
      if(!hasMedia&&store().answerIdentity(input,portrait)){
        notifySteward();
        return state();
      }
      const snapshot=flow.snapshot();
      const portfolio=dossier(snapshot,facts);
      const names=[...new Set(portfolio.projects.map(p=>p.name))];
      const deliberate=hasMedia?null:/^(?:请)?记住[：:]\s*(\S[\s\S]*)$/u.exec(input);
      if(deliberate){
        const candidates=discoverMemories({role:'user',text:deliberate[1],projectNames:names});
        const saved=candidates.filter(c=>memory().remember(c));
        store().localReply(input,saved.length?'好，你明确让我记住的 '+saved.length+' 条已保存在本机：\n'+saved.map(c=>'· '+c.value).join('\n'):
          '没有新增记忆。可能已记录或已忽略，或这句话还无法明确归为你的背景、偏好或某个项目的目标。');
        notifySteward();return state();
      }
      const saveDiscoveries=()=>{
        const candidates=discoverMemories({role:'user',text:input,projectNames:names});
        return candidates.reduce((n,c)=>n+memory().add(c,'你在总管对话中说'),0);
      };
      const local=hasMedia?null:recallOpportunity(facts,portfolio.projects,input)??(portfolioIntent(input)?portfolioReply(input,portfolio):null);
      if(local){store().localReply(input,local);notifySteward();return state();}
      const found=hasMedia?0:saveDiscoveries();
      if(found && !/[?？]|怎么办|建议|帮我|请你|如何|怎么做/u.test(input)){
        store().localReply(input,'我把你说的整理成了 '+found+' 条待确认记忆。在「记忆」里可以确认、改正或忽略；确认前我不会把它当作事实。');
        notifySteward();return state();
      }
      const api=apiSettings(), connection=api.connections.find(p=>p.id===api.active);
      const expected=record(req.destination);
      if(api.error)throw Error(api.error);
      if(connection&&(!expected||expected.route!==connection.id||expected.revision!==connection.revision)||
        expected&&expected.route!==api.active)throw Error('默认模型已更改。请核对输入框下方的新连接后再发送；没有发出请求。');
      if(api.active===null)throw Error('请先从输入框下方「模型连接」添加 API 并设为默认。你的草稿没有发送。');
      if(connection&&!connection.vision&&media.some(m=>m.png))
        throw Error('当前模型未启用图片输入。请切换至支持图片的模型或移除图片；没有发送。');
      const shareContext=!connection||connection.shareContext;
      const identity=shareContext?store().sharedProfile():null;
      const scope=identity?.scope??0;
      const brief=prepareBrief(shareContext&&store().enabled()?snapshot:{lanes:[]},shareContext?store().messages(scope):[],input,store().nickname());
      if(hasMedia)brief.media=media;
      if(connection){brief.model=connection.model;brief.effort=connection.effort;}
      else{
        const models=modelInfo(true);
        if(models.selected&&!models.options.some(m=>m.id===models.selected))
          throw Error('上次选择的模型不在当前最新系列。请切换模型；没有发送，也没有自动降级。');
        brief.model=models.selected??models.defaultModel;
        if(models.effort&&!models.options.find(m=>m.id===brief.model)?.efforts?.includes(models.effort))
          throw Error('当前模型不支持之前设置的思考强度。请重新选择；没有发送，也没有自动降低强度。');
        brief.effort=models.effort;
      }
      brief.settlementRule=db.prepare("SELECT value FROM workspace_meta WHERE key='steward-settlement-rule'").get()?.value==='1';
      if(identity)brief.aboutUser=identity.value;
      if(shareContext&&memory().counts().share){
        const selected=selectMemory(facts,input,brief.projects.map(p=>p.name));
        if(selected.length)brief.confirmedMemory=selected;
      }
      const token=typeof req.sendToken==='string'&&isUuid(req.sendToken)?req.sendToken:null;
      const queued=store().queue(input,token,media.map(a=>a.view));
      const controller=new AbortController();stewardAbort=controller;
      stewardPending=true;
      let sendNotice:string|undefined;
      let answered=false;
      try {
        notifySteward();
        const result=connection ? await callStewardApi(await apiStore().access(connection).catch(()=>{
          throw new StewardApiError('无法解锁此连接的 API Key。请检查系统密钥存储，或重新输入密钥。');
        }),brief,controller.signal,options.stewardApiFetch)
          : options.stewardEngine ? {answer:await options.stewardEngine(brief),reported:undefined}
          : await askOfficialCodex(brief,(await launchPorts.discover().catch(()=>null))?.codex ?? undefined,
            await localSession.resolveProxy('https://chatgpt.com').catch(()=> 'DIRECT'),controller.signal);
        if(controller.signal.aborted)throw Error('已停止等待。');
        if(!closing){
          store().append(input,result.answer,brief,brief.confirmedMemory?.length||brief.projects.length?-2:scope,
            {...(connection?{kind:'api' as const,provider:connection.provider,requested:connection.model}:
              {kind:'codex' as const,...(brief.model?{requested:brief.model}:{})}),
              ...(brief.effort?{requestedEffort:brief.effort}:{}),...(result.reported?{reported:result.reported}:{})},queued);
          answered=true;
          const answer=record(result.answer)?.reply;
          if(brief.settlementRule&&typeof answer==='string'){
            try{settlements().captureSteward(answer,queued);}catch{/* a card failure must not undo delivery of the answer */}
          }
          if(!hasMedia&&typeof answer==='string'&&exchangeExposesGap(input,answer)&&canInterview())openPortrait(portfolio);
        }
      }catch(e){
        if(!closing&&!answered){
          if(controller.signal.aborted)store().stopQueued(queued);else store().failQueued(queued);
          const hint=controller.signal.aborted?'已停止等待。':e instanceof StewardApiError||e instanceof Error&&/^(?:Codex (?:提示额度不足|未完成此次思考强度|未完成带图片的请求|不接受此次请求的型号|订阅通道|未返回可用)|未确认 Codex|未找到受支持的官方 Codex CLI|总管尝试了未授权工具|模型没有返回可用的回答)/u.test(e.message)?e.message.slice(0,180):'本次未收到可用回复。';
          sendNotice=hint+' 你的消息已保留。';
        }
      }finally{stewardAbort=null;stewardPending=false;if(!closing)notifySteward();}
      return closing?undefined:{...state(),...(sendNotice?{sendNotice}:{})};
    }
    if(req?.op==='continue' && typeof req.id==='number' && Number.isSafeInteger(req.id) && req.id>0){
      const ref=typeof req.index==='number'||req.index===undefined?store().target(req.id,req.index):null;
      if(!ref)throw new Error('没有可用的来源会话。');
      const r=await flow.continueSession(ref,'open',launchPorts,!!options.fixtureSources);
      noteReturn(ref,'open',r);
      if(floating && (r.outcome==='requested' || r.outcome==='selected')) panel?.hide();
      return r;
    }
    throw new Error('无效的总管操作。');
  });
  ipcMain.handle(STATUS_CHANNEL, (event, ...args: unknown[]) => {
    verify(event, args.length, 0);
    return status();
  });
  ipcMain.handle('all:task-settlements',(event,...args:unknown[])=>{
    verify(event,args.length,1);return settlements().execute(args[0]);
  });
  ipcMain.handle(REFRESH_CHANNEL, async (event, ...args: unknown[]) => {
    verify(event, args.length, 0);
    await refresher.refresh();
    return status();
  });
  ipcMain.handle(SEARCH_CHANNEL, (event, ...args: unknown[]) => {
    verify(event, args.length, 1);
    const query = args[0];
    if (typeof query !== 'string' || query.length > 256) throw new Error('Invalid search query');
    return reader.search(query);
  });
  ipcMain.handle(ITEMS_CHANNEL, (event, ...args: unknown[]) => {
    verify(event, args.length, 1);
    const result=items.execute(args[0]);syncHandoff();return result;
  });
  ipcMain.handle(CONTINUE_CHANNEL, async (event, ...args: unknown[]) => {
    verify(event, args.length, 2);
    const [id, action] = args;
    if (!isUuid(id) || (action !== 'open' && action !== 'copy' && action !== 'terminal' && action!=='reveal')) throw new Error('Invalid continuation request');
    const target = items.location(id);
    const result = !target || target.stale || target.inactive
      ? await makeContinuation(getSources(), launchPorts, !!options.fixtureSources)(target, action)
      : await flow.continueSession(target,action,launchPorts,!!options.fixtureSources);
    noteReturn(target,action,result);
    if (action === 'copy' && result.fallback) io.writeClipboard(result.fallback);
    return result;
  });
  ipcMain.handle(FLOW_CHANNEL, (event, ...args: unknown[]) => {
    verify(event,args.length,0);
    return flow.snapshot();
  });
  ipcMain.handle(RETURN_SUGGESTIONS_CHANNEL,(event,...args:unknown[])=>{
    verify(event,args.length,1);return returns.execute(args[0]);
  });
  ipcMain.handle(FLOW_TRACK_CHANNEL, (event, ...args: unknown[]) => {
    verify(event,args.length,2);
    return flow.setTrack(args[0],args[1]);
  });
  ipcMain.handle(FLOW_CONTINUE_CHANNEL, async (event, ...args: unknown[]) => {
    verify(event,args.length,2);
    const [ref,action] = args;
    const result = await flow.continueSession(ref,action,launchPorts,!!options.fixtureSources);
    noteReturn(ref,action,result);
    if (action === 'copy' && result.fallback) io.writeClipboard(result.fallback);
    return result;
  });

  const show = () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); };
  const openHand = () => {
    show();
    if (!win.webContents.isLoadingMainFrame()) win.webContents.send(HAND_REQUESTED);
  };
  const shortcut = new HandShortcut(db, options.shortcutPort ?? globalShortcut, openHand);
  ipcMain.handle(HAND_CHANNEL, async (event, ...args: unknown[]) => {
    verify(event, args.length, 1);
    const command = record(args[0]);
    if (command?.op === 'shortcut' && isShortcut(command.value)) return shortcut.trySet(command.value);
    if (command?.op === 'demo') {
      if (fixed || !options.openDemo) throw new Error('Demo is unavailable');
      await options.openDemo();
    } else if (command?.op === 'hide') win.hide();
    else if (command?.op === 'quit') setImmediate(() => app.quit());
    else if (command?.op !== 'status') throw new Error('Invalid hand command');
    return shortcut.status();
  });
  ipcMain.handle(REVIEW_CHANNEL, (event, ...args: unknown[]) => {
    verify(event, args.length, 1);
    const req=record(args[0]);
    const ref=req?.op==='approve'&&req.kind==='session'&&typeof req.id==='string'
      ?db.prepare('SELECT origin,profile,native_id FROM session_forget_review WHERE id=?').get(req.id):undefined;
    const result=reviews.execute(args[0]);
    if(ref)returns.forget({provider:ref.origin as SessionRef['provider'],profile:String(ref.profile),nativeId:String(ref.native_id)});
    if(ref&&(receipts||existsSync(receiptPath)))settlements().forget(String(ref.origin),String(ref.profile),String(ref.native_id));
    if(ref)syncHandoff();
    return result;
  });
  const sourcePicker = options.sourcePicker ?? (async (provider: Provider) => {
    const result = await dialog.showOpenDialog(win, {
      title: provider==='claude'?'选择含 conversations.json 的 Claude 导出目录':'选择来源目录（先预览，不立即扫描）',
      defaultPath: provider==='claude'&&!options.sourceDefaults?join(home,'Downloads'):starts[provider],
      buttonLabel: '选择此目录',
      properties: ['openDirectory', 'showHiddenFiles', 'dontAddToRecent'],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  let bridgeChanging=false;
  ipcMain.handle(SOURCES_CHANNEL, async (event, ...args: unknown[]) => {
    verify(event, args.length, 1);
    if (fixed) throw new Error('Source permissions are not available in synthetic mode');
    const req=record(args[0]);
    if(bridgeChanging && req?.op!=='list') throw new Error('Busy');
    if(req?.op==='set-tray-refresh'){
      trayRefresh.set(req);
      return {...await configured.execute({op:'list'},refresher,sourcePicker),trayRefresh:trayRefresh.enabled()};
    }
    if(req?.op==='dsh-bridge'){
      if(req.mode!=='Install' && req.mode!=='Remove') throw new Error('Unknown operation');
      const mode=req.mode;
      const approved=()=>mode==='Remove' || configured.enabled().some(s=>s.provider==='dsh' && isDefaultDsh(s.root));
      bridgeChanging=true;
      try{
        const bridgeNote=await manageDshBridge(mode,dshHome(),approved,async()=>{
          const enable=mode==='Install';
          const r=await dialog.showMessageBox(win,{type:'question',title:'O · DSH 会话跳转',
            message:enable?'允许为本机 DSH 启用一次会话跳转扩展？':'移除 O 的 DSH 跳转扩展？',
            detail:enable?'仅向当前用户的 DSH desktop 配置添加本地扩展，并备份原配置。不联网、不改聊天、不发送消息。启用后重新打开 DSH，可在来源管理里移除。':'只移除 O 添加的扩展和配置项，不删除会话。若配置被手工修改，宁可停止，也不覆盖。',
            buttons:['取消',enable?'允许启用':'确认移除'],cancelId:0,defaultId:0,noLink:true});
          return r.response===1;
        });
        return {...await configured.execute({op:'list'},refresher,sourcePicker),bridgeNote,trayRefresh:trayRefresh.enabled()};
      }finally{bridgeChanging=false;}
    }
    const result=await configured.execute(args[0], refresher, sourcePicker);
    if(req?.op==='disable'||req?.op==='enable'){openQuestion=null;learner?.wake();notifySteward();if(receipts||existsSync(receiptPath))settlements().changedSources();}return {...result,trayRefresh:trayRefresh.enabled()};
  });
  const tray = new Tray(trayIcon());
  tray.setToolTip('O');
  tray.on('click', openHand);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '和 O 总管对话', click: () => void openSteward().catch(()=>{}) },
    { label: '打开 O 手边', click: openHand },
    { type: 'separator' },
    { label: '退出 O', click: () => app.quit() },
  ]));

  win.on('close', (event) => {
    if (!closing) { event.preventDefault(); win.hide(); }
  });
  app.on('before-quit', () => { closing = true; });
  app.once('will-quit', () => {
    clearInterval(receiptTimer);receipts?.close();dispatch.close();stewardAbort?.abort();apiTestAbort?.abort();
    refresher.stop();
    shortcut.stop();
    if(stewardShortcut)stewardPort?.unregister(STEWARD_SHORTCUT);
    for (const channel of [STATUS_CHANNEL, REFRESH_CHANNEL, SEARCH_CHANNEL, ITEMS_CHANNEL, CONTINUE_CHANNEL,
      HAND_CHANNEL, REVIEW_CHANNEL, SOURCES_CHANNEL,FLOW_CHANNEL,RETURN_SUGGESTIONS_CHANNEL,FLOW_CONTINUE_CHANNEL,FLOW_TRACK_CHANNEL,STEWARD_CHANNEL,'all:task-settlements','all:steward-dispatch']) {
      ipcMain.removeHandler(channel);
    }
    tray.destroy();
    learner?.stop();steward?.db.close();
    db.close();
  });

  if(!options.fixtureSources)learning().start();
  refresher.activate(() => !closing && (fixed ? win.isVisible() && !win.isMinimized() : trayRefresh.mayTick(win.isVisible() && !win.isMinimized())));
  await win.loadFile(indexPath);
  if (options.show !== false) show();
  return { win, tray, db, requestGate: allowed, refresher, shortcut, openSteward, stewardWindow:()=>panel };
}
