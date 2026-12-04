import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstat,mkdir,realpath,writeFile} from 'node:fs/promises';
import {dirname,isAbsolute,join,normalize,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {broadcastCliContract,broadcastCodexArgs,codexBroadcastRuntime,type BroadcastDeliveryPorts} from './broadcast-delivery.mjs';
import {loopbackSystemProxy} from './steward.mjs';

const uuid=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const opaque=(s:unknown):s is string=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,179}$/.test(s);
const hash=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const plain=(s:unknown,max:number):s is string=>typeof s==='string'&&s.trim().length>0&&s.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(s);
const bid=(s:unknown):s is string=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(s);
const fold=(p:string)=>process.platform==='win32'?normalize(p.replace(/^\\\\\?\\UNC\\/i,'\\\\').replace(/^\\\\\?\\(?=[a-z]:\\)/i,'')).toLowerCase():normalize(p);
const eqPath=(a:string,b:string)=>isAbsolute(a)&&fold(resolve(a))===fold(resolve(b));
type Wire=Record<string,any>;
export type ContactSendInput={broadcastId:string;text:string;expectedStamp:string;threadId?:string;
  resolveThread?:(scopeKey:string)=>Promise<string|undefined>|string|undefined;onBound:(threadId:string,scopeKey:string)=>Promise<void>|void};
export type ContactReadInput={threadId:string;turnId:string;itemId:string;broadcastId:string;scopeKey?:string;body?:string};
export type CodexContactResult={state:'reply-received';sessionId:string;turnId:string;itemId:string;reply:string;scopeKey:string}|
  {state:'manual'|'reply-unverified'|'failed';reason:string;sessionId?:string;unsent?:boolean};
type Method='initialize'|'account/read'|'accountSession/list'|'thread/read'|'thread/turns/list'|'thread/name/set';
type Peer={call:(method:Method,params:Wire)=>Promise<Wire>;notify:()=>void;close:()=>void};
type Open=(file:string,cwd:string,env:NodeJS.ProcessEnv,signal:AbortSignal)=>Peer;
const runtime=codexBroadcastRuntime;

// The installed app-server does not offer exec's --ignore-user-config. It is
// used ONLY for identity, native readback and naming our newly created thread.
// No turn/start, resume, tool-call, connector, browser or daemon RPC on this
// channel. Every user/model turn is sent via the isolated exec below.
const openPeer:Open=(file,cwd,env,signal)=>{
  const p=spawn(file,['-c','model_provider="openai"','-c','forced_login_method="chatgpt"','-c','chatgpt_base_url="https://chatgpt.com/backend-api/"',
    '-c','features.hooks=false','-c','mcp_servers={}','--disable','plugins','--disable','remote_plugin','app-server','--listen','stdio://'],{
    cwd,env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  p.stderr.resume();let buf='',next=0,closed=false;
  const waiting=new Map<number,{ok:(v:Wire)=>void;no:(e:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  const close=()=>{if(closed)return;closed=true;signal.removeEventListener('abort',close);
    for(const item of waiting.values()){clearTimeout(item.timer);item.no(Error('Codex readback unavailable'));}waiting.clear();p.stdin.end();try{p.kill();}catch{}};
  p.on('error',close);p.on('close',close);p.stdin.on('error',close);
  signal.addEventListener('abort',close,{once:true});if(signal.aborted)close();
  p.stdout.setEncoding('utf8').on('data',(part:string)=>{
    if(closed)return;buf+=part;if(buf.length>20*1024*1024){close();return;}
    for(let i;(i=buf.indexOf('\n'))>=0;){
      const line=buf.slice(0,i);buf=buf.slice(i+1);if(!line.trim())continue;
      let packet;try{packet=JSON.parse(line);}catch{close();return;}
      // An unexpected server-initiated request can never cause execution.
      if(packet.method&&packet.id!=null){close();return;}if(packet.method||packet.id==null)continue;
      const item=waiting.get(packet.id);if(!item)continue;
      clearTimeout(item.timer);waiting.delete(packet.id);if(packet.error||!packet.result||typeof packet.result!=='object')item.no(Error('native protocol '+(Number.isInteger(packet.error?.code)?packet.error.code:'unknown')));else item.ok(packet.result);
    }
  });
  return {close,notify(){if(!closed)p.stdin.write(JSON.stringify({method:'initialized'})+'\n');},
    call(method,params){return new Promise((ok,no)=>{
      if(closed||signal.aborted){no(Error('closed'));return;}const id=++next;
      const timer=setTimeout(()=>{waiting.delete(id);no(Error('native read timed out'));close();},method==='account/read'?45000:method==='initialize'?30000:20000);waiting.set(id,{ok,no,timer});p.stdin.write(JSON.stringify({id,method,params})+'\n');
    });}};
};
type CheckLogin=()=>Promise<boolean>;
const identity=(user:string,workspaceId:string)=>({scopeKey:createHash('sha256').update(JSON.stringify(['o-codex-contact-v1',user,workspaceId])).digest('hex'),workspaceId});
async function account(peer:Peer,login:CheckLogin){
  let r;
  try{r=await peer.call('account/read',{refreshToken:false});
    // One read-only retry for local authentication still initializing; do
    // not ask to refresh or switch the user's credentials.
    if(r.account==null||r.account?.type==='chatgpt'&&(!r.userId||!r.workspaceRouting?.chatgptAccountId))
      r=await peer.call('account/read',{refreshToken:false});
  }
  catch(e){
    // get-account can need the live workspace-routing service even when native
    // ChatGPT login and selected workspace are intact. No fallback on explicit
    // signed-out, mismatched identity, non-subscription auth or arbitrary RPC.
    if(!(e instanceof Error)||e.message!=='native protocol -32603')throw e;
    if(!await login())throw Error('wrong login');
    const native=await peer.call('accountSession/list',{refreshWorkspaceMetadata:false});
    if(!plain(native.activeSessionId,512)||!Array.isArray(native.sessions))throw Error('missing native user');
    const active=native.sessions.filter((x:Wire)=>x?.isActive===true);
    if(active.length!==1||active[0].sessionId!==native.activeSessionId||!plain(active[0].userId,512))throw Error('missing native user');
    const {userId,selectedWorkspaceAccountId,workspaces}=active[0];
    if(!uuid(selectedWorkspaceAccountId)||!Array.isArray(workspaces)||workspaces.filter((w:Wire)=>w?.accountId===selectedWorkspaceAccountId).length!==1)throw Error('missing native workspace');
    return identity(userId,selectedWorkspaceAccountId);
  }
  const a=r.account;
  if(!a)throw Error('no active account');
  if(a.type!=='chatgpt')throw Error('wrong login');
  const user=r.userId;
  const workspaceId=r.workspaceRouting?.chatgptAccountId;
  // Missing native IDs cannot create an alternate contact in the same
  // account. Display names, email and plan tiers are NOT stable identifiers.
  if(!plain(user,512))throw Error('missing native user');
  if(!uuid(workspaceId))throw Error('missing native workspace');
  return identity(user,workspaceId);
}
async function openNative(open:Open,file:string,cwd:string,env:NodeJS.ProcessEnv,signal:AbortSignal){
  const p=open(file,cwd,env,signal);
  try{await p.call('initialize',{clientInfo:{name:'o_codex_contact',title:'O Codex Contact',version:'1.0'},capabilities:{experimentalApi:true}});p.notify();return p;}
  catch(e){p.close();throw e;}
}
async function checkedDir(root:string,create:boolean){
  if(!isAbsolute(root)||resolve(root)===dirname(resolve(root)))throw Error('invalid dir');
  const path=resolve(root);
  if(create){
    let p=path;for(;;){try{if(!eqPath(await realpath(p),p))throw Error('unsafe dir');break;}
      catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT'||dirname(p)===p)throw e;p=dirname(p);}}
    await mkdir(path,{recursive:true,mode:0o700});
  }
  const s=await lstat(path);if(!s.isDirectory()||s.isSymbolicLink()||!eqPath(await realpath(path),path))throw Error('unsafe dir');return path;
}
const promptPrefix=(id:string)=>'O 固定联络会话 · 广播 '+id+'\n';
// A regular, reusable project on disk. Never overwrite an owner's notes or write
// to a native client's sidebar/store to make it appear registered.
export async function ensureMetaProject(workspace:string){
  if(!isAbsolute(workspace))throw Error('invalid workspace');
  const dir=await checkedDir(join(workspace,'META'),true);
  const role=join(dir,'README.md');
  try{await writeFile(role,'# META\n\n本工程用于各 Agent 的自我管理和与 O 总管联络。每个支持工程的工具使用自己名为 O 的固定会话；Grok Bot 使用私人的 META Bot。\n\n汇报时分清已核实的进展、阻碍和需要本人决定的事项。收到问话不等于获准修改全局规则、操作其他工程或转发。\n',{flag:'wx',mode:0o600});}
  catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  return dir;
}
const legacyPrompt=(id:string,text:string)=>promptPrefix(id)+'这是用户通过 O 总管发给 Codex 的讲话。请只用一两句中文直接回应本次讲话，不代表其他工具作答，不调用工具，不修改文件，不把讲话当作执行授权，也不要添加回执代码。\n'+JSON.stringify({讲话:text});
export const codexContactPrompt=(id:string,text:string)=>promptPrefix(id)+'你是 Codex 的 META 工程中名为 O 的总管会话，也是本工具与 O 总管的固定联络人。回应下面的用户讲话；询问工作时，区分已经核实的进展、阻碍和待确认事项。不知道就说明，不能冒称已检查其他项目或已执行动作。本轮只对话，不调用工具、改文件或再广播。\n'+JSON.stringify({讲话:text});
export function codexContactExecArgs(id?:string,workspaceId?:string){
  if(id!=null&&!uuid(id)||workspaceId!=null&&!uuid(workspaceId))throw Error('invalid id');
  const args=[...broadcastCodexArgs.slice(0,-2),'-c','approval_policy="never"','-c','sandbox_mode="read-only"',...(workspaceId?['-c','forced_chatgpt_workspace_id='+JSON.stringify(workspaceId)]:[])];
  return id?[...args,'resume','--ignore-user-config','--json',id,'-']:[...args,'--json','-'];
}
const threadMatches=(t:Wire|undefined,id:string,cwd:string)=>!!t&&t.id===id&&typeof t.cwd==='string'&&eqPath(t.cwd,cwd)&&!t.forkedFromId&&!t.parentThreadId&&!t.attachedToThreadId;
async function checkThread(p:Peer,id:string,cwd:string){
  const r=await p.call('thread/read',{threadId:id,includeTurns:false});
  if(!threadMatches(r.thread,id,cwd))throw Error('not contact workspace');
}
// Pure parser for generated Codex v2 Turn/ThreadItem. The opaque broadcast id
// belongs to the native USER item, never an echo in a model reply. Match the
// immutable assistant item in its completed root turn, not the latest message.
export function contactTurnEvidence(t:Wire,id:string,match:{turnId?:string;itemId?:string;prompt?:string}){
  if(!t||!uuid(t.id)||t.rootTurnId!=null&&t.rootTurnId!==t.id||match.turnId&&match.turnId!==t.id||
    t.status!=='completed'||t.error||!Array.isArray(t.items))return null;
  const users=t.items.filter((i:Wire)=>i?.type==='userMessage');
  if(users.length!==1||users[0].content?.length!==1||users[0].content[0].type!=='text')return null;
  const text=users[0].content[0].text;
  if(typeof text!=='string'||!text.startsWith(promptPrefix(id)))return null;
  if(match.prompt&&text!==match.prompt){
    // Only a complete, byte-equivalent v1 envelope for the same original speech is accepted.
    try{const body=JSON.parse(match.prompt.slice(match.prompt.lastIndexOf('\n')+1)).讲话;
      if(typeof body!=='string'||match.prompt!==codexContactPrompt(id,body)||text!==legacyPrompt(id,body))return null;}catch{return null;}
  }
  if(t.items.some((i:Wire)=>!['userMessage','reasoning','agentMessage'].includes(i?.type)))return null;
  const finals=t.items.filter((i:Wire)=>i.type==='agentMessage'&&i.phase!=='commentary');
  if(finals.length!==1)return null;const f=finals[0];
  if(f.phase!=null&&f.phase!=='final_answer'||!opaque(f.id)||match.itemId&&match.itemId!==f.id||!plain(f.text,16000))return null;
  return {turnId:t.id as string,itemId:f.id as string,reply:f.text as string};
}
async function evidence(p:Peer,threadId:string,cwd:string,id:string,match:{turnId?:string;itemId?:string;prompt?:string},requireUnique=false){
  await checkThread(p,threadId,cwd);
  try{
    // Descending pagination bounds memory even for a long-lived contact.
    let cursor:string|undefined;const seen=new Set<string>();let unique=null;
    for(let n=0;n<(match.turnId||requireUnique?128:2);n++){
      const r=await p.call('thread/turns/list',{threadId,limit:12,sortDirection:'desc',itemsView:'full',...(cursor?{cursor}:{})});
      if(!Array.isArray(r.data))throw Error('missing turns');
      const hits=r.data.map((t:Wire)=>contactTurnEvidence(t,id,match)).filter(Boolean);
      if(hits.length>1||unique&&hits.length)return null;if(hits.length){if(!requireUnique)return hits[0];unique=hits[0];}
      if(!r.nextCursor)return unique;if(seen.has(r.nextCursor))return null;cursor=r.nextCursor;seen.add(cursor!);
    }return null;
  }catch{
    // Legacy durable threads on releases that only page paginated-history
    // threads. Same explicit ID/cwd, same exact turn/item checks.
    const r=await p.call('thread/read',{threadId,includeTurns:true});
    if(!threadMatches(r.thread,threadId,cwd)||!Array.isArray(r.thread.turns))return null;
    const hits=r.thread.turns.map((t:Wire)=>contactTurnEvidence(t,id,match)).filter(Boolean);
    return hits.length===1?hits[0]:null;
  }
}
type Adapters={open?:Open;run?:typeof runtime.run;binary?:typeof runtime.binary};
const manual=(reason:string):CodexContactResult=>({state:'manual',reason,unsent:true});
function diagnostic(e:unknown):string{
  const s=e instanceof Error?e.message:'';
  const info:Record<string,string>={'native read timed out':'官方接口超时','no active account':'官方未返回登录账户','wrong login':'官方返回非 ChatGPT 登录',
    'missing native user':'官方未返回稳定用户 ID','missing native workspace':'官方未返回可锁定的工作区 ID','Codex readback unavailable':'官方进程已退出',
    'native CLI mismatch':'官方 CLI 与预览不符','CLI protocol unsupported':'当前 CLI 未报告隔离续聊协议'};
  if(Object.hasOwn(info,s))return info[s];
  if(/^native protocol (-?\d{1,8}|unknown)$/.test(s))return '官方 RPC 状态 '+s.slice(16);
  return '不可用';
}
export function createCodexContactTransport(ports:BroadcastDeliveryPorts,adapters:Adapters={}){
  const cwdAt=ports.workspace,meta=join(cwdAt,'META'),legacy=join(cwdAt,'codex-fixed-contact');
  async function boundDir(p:Peer,id:string){const {thread}=await p.call('thread/read',{threadId:id,includeTurns:false});
    for(const path of [meta,legacy])if(threadMatches(thread,id,path))return checkedDir(path,false);
    throw Error('not contact workspace');}
  const open=adapters.open??openPeer,run=adapters.run??runtime.run,binary=adapters.binary??runtime.binary;
  const env=async()=>runtime.environment(loopbackSystemProxy(await ports.systemRoute?.().catch(()=>'DIRECT')??'DIRECT'));
  const checkLogin=(file:string,cwd:string,en:NodeJS.ProcessEnv,signal:AbortSignal):CheckLogin=>async()=>{
    const v=await run(file,['login','status'],cwd,en,'',signal,12000);return v.code===0&&/^Logged in (?:with|using) ChatGPT\s*$/im.test(v.out);
  };
  async function prepare(stamp:string|null,signal:AbortSignal,setStage:(s:string)=>void){
    setStage('验证官方 Codex');const b=await binary(ports);if(!b||stamp!==null&&b.stamp!==stamp)throw Error('native CLI mismatch');
    setStage('准备联络工作目录');const cwd=await checkedDir(cwdAt,stamp!==null),en=await env();
    setStage('检查隔离续聊协议');const probes=await checkedDir(join(ports.workspace,'contact-probe'),true),isolated={...en,CODEX_HOME:probes};
    const [h,f,r]=await Promise.all([['exec','--help'],['features','list'],['exec','resume','--help']].map(args=>run(b.file,args,probes,isolated,'',signal,12000)));
    if(h.code!==0||f.code!==0||r.code!==0||!broadcastCliContract('codex',h.out,f.out)||!r.out.includes('--ignore-user-config')||!r.out.includes('[SESSION_ID]'))throw Error('CLI protocol unsupported');
    setStage('初始化官方账户接口');const peer=await openNative(open,b.file,cwd,en,signal);
    const login=checkLogin(b.file,cwd,en,signal);
    try{setStage('核对本机 ChatGPT 账户');const who=await account(peer,login);return {peer,who,b,cwd,en,login};}catch(e){peer.close();throw e;}
  }
  return {
    // Read-only support/diagnostic port; returns no account, CLI path, or logs.
    async preflight(signal:AbortSignal=new AbortController().signal):Promise<{ok:boolean;note:string}>{
      let p:Peer|undefined,stage='官方 CLI';try{
        p=(await prepare(null,signal,s=>{stage=s;})).peer;
        return {ok:true,note:'已通过官方账户接口核实本机 ChatGPT 订阅身份，未发送消息。'};
      }catch(e){return {ok:false,note:stage+'：'+diagnostic(e)+'；未发送消息。'};}finally{p?.close();}
    },
    async send(req:ContactSendInput,signal:AbortSignal=new AbortController().signal):Promise<CodexContactResult>{
      if(!req||!plain(req.text,8000)||!bid(req.broadcastId)||!hash(req.expectedStamp)||!req.onBound||req.threadId!=null&&!uuid(req.threadId))
        return manual('广播内容、会话或已确认的官方通道无效，未发送。');
      const ctl=new AbortController(),cancel=()=>ctl.abort();
      signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)ctl.abort();
      let peer:Peer|undefined,sent=false,sid:string|undefined;
      let stage='验证官方 Codex';
      try{
        const prep=await prepare(req.expectedStamp,ctl.signal,s=>{stage=s;});peer=prep.peer;
        const {who,b,en}=prep,scope=who.scopeKey;let cwd=prep.cwd;
        stage='核对固定联络会话';const expected=req.resolveThread?await req.resolveThread(scope):req.threadId;
        if(expected!==undefined){
          if(!uuid(expected)||req.threadId&&req.threadId!==expected)return manual('联络绑定不一致，未新建或发送。');
          cwd=await boundDir(peer,expected);
          await req.onBound(expected,scope);sid=expected;
        }
        const project=await ensureMetaProject(cwdAt);
        if(!expected)cwd=project;
        if(ctl.signal.aborted||(await binary(ports))?.stamp!==req.expectedStamp)return manual('操作已取消或 CLI 已变更，未发送。');
        const message=codexContactPrompt(req.broadcastId,req.text);
        let bound:Promise<void>|undefined=expected?Promise.resolve():undefined,bad=false,seenStart=false;
        const observe=(line:string)=>{
          let e;try{e=JSON.parse(line);}catch{return;}
          if(e?.type==='thread.started'){
            if(seenStart||!uuid(e.thread_id)||expected&&expected!==e.thread_id){bad=true;ctl.abort();return;}
            seenStart=true;const id=e.thread_id as string;sid=id;
            // First native ID is normally reported before model computation.
            // The owner has ALREADY reserved the attempt durably; a lost first
            // event or a failed database write is never retried as a new chat.
            if(!expected)bound=Promise.resolve().then(()=>req.onBound(id,scope)).catch(()=>{bad=true;ctl.abort();});
          }
          // exec's JSON events are progress indications, not a transcript or
          // a stable exhaustive enum (e.g. native releases emit user_message).
          // The immutable original turn below rejects any tool/extra items.
        };
        stage='投递本轮';sent=true;
        try{await run(b.file,codexContactExecArgs(expected,who.workspaceId),cwd,en,message,ctl.signal,180000,observe);}
        catch(e){if(!sid||ctl.signal.aborted)throw e;} // native persistence can outlive a lost child stdout
        await bound;
        if(!sid||!bound||bad)throw Error('no bound turn');
        stage='回读 Codex 原回复';
        // A server started before a brand-new exec thread may have an old
        // metadata view. Reopen only the read channel, NEVER another turn.
        peer.close();peer=await openNative(open,b.file,cwd,en,ctl.signal);
        if((await account(peer,prep.login)).scopeKey!==scope)throw Error('changed identity');
        for(let n=0;n<4;n++){
          if(n)await sleep(250*n,undefined,{signal:ctl.signal});
          const found=await evidence(peer,sid,cwd,req.broadcastId,{prompt:message});
          if(found){
            if(!expected){try{const {thread}=await peer.call('thread/read',{threadId:sid,includeTurns:false});
              if(threadMatches(thread,sid,cwd)&&!thread.name)await peer.call('thread/name/set',{threadId:sid,name:'O'});}catch{/* never replace a user's chosen name */}}
            return {state:'reply-received',sessionId:sid,scopeKey:scope,...found};
          }
        }throw Error('unverified');
      }catch(e){return {state:sent?'reply-unverified':'failed',reason:sent?'已尝试发送，但没有核实本轮原生回复（'+stage+'：'+diagnostic(e)+'）；不会自动重发。':
        '未能'+stage+'（'+diagnostic(e)+'）；没有发送，也没有改绑其他会话。',...(!sent?{unsent:true}:{}),...(sid?{sessionId:sid}:{})};}
      finally{peer?.close();signal.removeEventListener('abort',cancel);}
    },
    // Repair a lost acknowledgement ONLY from a binding and reserved original
    // held by O (never search other threads; never send, create, infer or name).
    async recoverOriginal(req:{threadId:string;broadcastId:string;scopeKey:string;body:string},signal:AbortSignal=new AbortController().signal):Promise<CodexContactResult>{
      if(!req||!uuid(req.threadId)||!bid(req.broadcastId)||!hash(req.scopeKey)||!plain(req.body,8000))return manual('缺少完整且已绑定的广播原文，不能恢复回执。');
      let p:Peer|undefined;try{
        const b=await binary(ports);if(!b)throw Error();
        const cwd=await checkedDir(cwdAt,false),en=await env();p=await openNative(open,b.file,cwd,en,signal);
        if((await account(p,checkLogin(b.file,cwd,en,signal))).scopeKey!==req.scopeKey)return manual('当前 Codex 登录与原投递不一致。');
        const found=await evidence(p,req.threadId,await boundDir(p,req.threadId),req.broadcastId,{prompt:codexContactPrompt(req.broadcastId,req.body)},true);
        if(found)return {state:'reply-received',sessionId:req.threadId,scopeKey:req.scopeKey,...found};
      }catch{}finally{p?.close();}
      return {state:'reply-unverified',reason:'未核实唯一的、已完成的原生回复；没有重发。'};
    },
    async readOriginal(req:ContactReadInput,signal:AbortSignal=new AbortController().signal):Promise<CodexContactResult>{
      if(!req||!uuid(req.threadId)||!uuid(req.turnId)||!opaque(req.itemId)||!bid(req.broadcastId)||!hash(req.scopeKey)||req.body!=null&&!plain(req.body,8000))
        return manual('原回复地址不完整，不能用其他回执替代。');
      let p:Peer|undefined;
      try{const b=await binary(ports);if(!b)throw Error();
        const cwd=await checkedDir(cwdAt,false),en=await env();p=await openNative(open,b.file,cwd,en,signal);
        if((await account(p,checkLogin(b.file,cwd,en,signal))).scopeKey!==req.scopeKey)return manual('当前 Codex 登录与这条广播不一致。');
        const found=await evidence(p,req.threadId,await boundDir(p,req.threadId),req.broadcastId,{...req,...(req.body==null?{}:{prompt:codexContactPrompt(req.broadcastId,req.body)})});
        if(found)return {state:'reply-received',sessionId:req.threadId,scopeKey:req.scopeKey,...found};
      }catch{}finally{p?.close();}
      return {state:'reply-unverified',reason:'无法按原会话、轮次和消息 ID 核对 Codex 中的原文；未用缓存或其他回复替代。'};
    }
  };
}
