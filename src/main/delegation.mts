import {spawn} from 'node:child_process';
import {realpath,stat} from 'node:fs/promises';
import {basename,win32} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {codexEnvironment,loopbackSystemProxy} from './steward.mjs';
import type {DispatchReceipt,DispatchState,FolderChoice} from '../shared/delegation.js';
import type {ContinuationResult} from '../shared/desktop.js';
import {PROVIDERS} from '../shared/desktop.js';

const key='dispatch-receipts:v1';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const validText=(input:unknown):input is string=>typeof input==='string'&&!!input.trim()&&input.length<=8000&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(input);
const phases=new Set(['starting','running','finished','failed','interrupted']);
export type DispatchRunner=(directory:string,text:string,onThread:(id:string)=>void,signal:AbortSignal)=>Promise<void>;
type Ports={pick:()=>Promise<string|null>;confirm:(directory:string,text:string)=>Promise<boolean>;copy:(text:string)=>void;
  open:(id:string)=>Promise<ContinuationResult>;run:DispatchRunner;directory:(path:string)=>Promise<string|null>};

export async function approvedDirectory(path:string):Promise<string|null>{
  if(!/^[a-z]:[\\/]/i.test(path)||/[\u0000-\u001f"<>|?*:]/u.test(path.slice(2)))return null;
  try{
    const r=await realpath(path);
    if(win32.normalize(path).toLowerCase()!==win32.normalize(r).toLowerCase()||r===win32.parse(r).root||!(await stat(r)).isDirectory())return null;
    return r;
  }catch{return null;}
}

// No shell, user-authored flags, inherited API keys, ephemeral mode, trust override,
// or automatic retry. Only the reviewed prompt goes to stdin.
export const dispatchArgs=['--ask-for-approval','never','exec','--strict-config','--ignore-user-config','--skip-git-repo-check','--sandbox','read-only',
  '-c','forced_login_method="chatgpt"','-c','model_provider="openai"','-c','chatgpt_base_url="https://chatgpt.com/backend-api/"',
  '-c','web_search="disabled"','-c','mcp_servers={}','-c','features.hooks=false','-c','features.memories=false','-c','shell_environment_policy.inherit="core"',
  '--disable','plugins','--disable','remote_plugin','--disable','multi_agent','--disable','multi_agent_v2',
  '--disable','in_app_browser','--disable','browser_use','--json','-'];

function child(file:string,args:string[],cwd:string,env:NodeJS.ProcessEnv,prompt:string,signal:AbortSignal,timeout:number,onLine?:(line:string)=>void){
  return new Promise<{code:number|null;snippet:string}>((resolve,reject)=>{
    const p=spawn(file,args,{cwd,env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe'],signal});
    let tail='',snippet='',dropping=false,done=false;
    const finish=(error?:Error,code:number|null=null)=>{if(done)return;done=true;clearTimeout(timer);if(error)reject(error);else resolve({code,snippet});};
    const timer=setTimeout(()=>{p.kill();finish(Error('等待超时，未重试。可核对已返回的新会话。'));},timeout);
    p.stdout.setEncoding('utf8').on('data',(part:string)=>{
      if(!onLine){snippet=(snippet+part).slice(0,4096);return;}
      const lines=part.split('\n');for(let i=0;i<lines.length;i++){
        if(tail.length+lines[i].length>131072){dropping=true;tail='';}
        if(!dropping)tail+=lines[i];
        if(i<lines.length-1){if(!dropping)onLine(tail);tail='';dropping=false;}
      }
    });
    p.stderr.setEncoding('utf8').on('data',(part:string)=>{if(!onLine)snippet=(snippet+part).slice(0,4096);});
    p.stdin.on('error',()=>{});
    p.once('error',()=>finish(Error('无法启动或继续本机 Codex。')));
    p.once('close',code=>{if(onLine&&tail&&!dropping)onLine(tail);finish(undefined,code);});
    p.stdin.end(prompt,'utf8');
  });
}
export function dispatchEvent(line:string):{threadId?:string;complete?:boolean;failed?:boolean}|null{
  try{
    const e=JSON.parse(line);
    if(e?.type==='thread.started'&&typeof e.thread_id==='string'&&uuid.test(e.thread_id))return {threadId:e.thread_id};
    if(e?.type==='turn.completed')return {complete:true};
    if(e?.type==='turn.failed')return {failed:true};
  }catch{/* diagnostics and chunked lines are not receipts */}
  return null;
}
export function officialDispatch(discover:()=>Promise<string|null>,systemRoute:()=>Promise<string>=async()=> 'DIRECT'):DispatchRunner{
  return async (folder,text,onThread,signal)=>{
    const exe=await discover();
    if(!exe)throw Error('未发现受支持的 Codex 桌面安装。没有发送任务。');
    if(signal.aborted)throw Error('派单已停止。');
    const env=codexEnvironment(process.env,homedir()),proxy=loopbackSystemProxy(await systemRoute().catch(()=> 'DIRECT'));
    if(proxy)env.HTTPS_PROXY=proxy;
    const login=await child(exe,['login','status'],homedir(),env,'',signal,8000);
    if(login.code!==0||!/^Logged in (?:with|using) ChatGPT\s*$/im.test(login.snippet))
      throw Error('未确认 Codex 的 ChatGPT 登录。没有发送任务，也没有切换 API。');
    if(await approvedDirectory(folder)!==folder)throw Error('项目目录已变化，没有发送。');
    let thread='',complete=false,failed=false;
    const result=await child(exe,dispatchArgs,folder,env,text,signal,10*60_000,line=>{
      const e=dispatchEvent(line);if(!e)return;
      if(e.threadId&&!thread){thread=e.threadId;onThread(thread);}
      complete||=!!e.complete;failed||=!!e.failed;
    });
    if(result.code!==0||!thread||!complete||failed)throw Error(thread?
      '已收到新会话 ID，但本轮没有确认完成；可打开原会话核对。':'Codex 没有回报新会话 ID。未自动重试，请核对登录或额度。');
  };
}
export class Delegations {
  private drafts=new Map<string,{directory:string;until:number;owner:number}>();
  private active:AbortController|null=null;
  private closed=false;
  private rows:DispatchReceipt[];
  constructor(private db:DatabaseSync,private demo:boolean,private ports:Ports){
    const value=db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(key)?.value;
    let raw:unknown;
    try{raw=typeof value==='string'&&value.length<100000?JSON.parse(value):null;}catch{}
    this.rows=Array.isArray(raw)?raw.slice(0,30).filter(r=>r&&uuid.test(r.id)&&phases.has(r.phase)&&typeof r.title==='string'&&typeof r.project==='string'
      &&typeof r.at==='number'&&(r.threadId===null||uuid.test(r.threadId))).map(r=>r.phase==='starting'||r.phase==='running'
        ?{...r,phase:'interrupted',note:'ALL 曾退出，未确认原任务是否完成。不会自动重发。'}:r):[];
  }
  private save(){this.db.prepare('INSERT INTO workspace_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,JSON.stringify(this.rows));}
  private update(r:DispatchReceipt,fields:Partial<DispatchReceipt>){if(this.closed)return;Object.assign(r,fields);this.save();}
  private state(notice?:string,continuation?:ContinuationResult):DispatchState{
    return {demo:this.demo,receipts:this.rows.map(x=>({...x})),...(notice?{notice}:{}),...(continuation?{continuation}:{})};
  }
  async execute(input:unknown,owner:number,ports:Ports=this.ports):Promise<DispatchState|FolderChoice>{
    const cmd=input&&typeof input==='object'&&!Array.isArray(input)?input as Record<string,unknown>:null;
    if(!cmd||this.closed)throw Error('派任务未就绪。');
    if(cmd.op==='list')return this.state();
    if(this.demo)throw Error('示例不会派发任务或复制到原工具。');
    if(cmd.op==='copy-draft'&&PROVIDERS.includes(cmd.target as typeof PROVIDERS[number])&&validText(cmd.text)){
      ports.copy(cmd.text.trim());return this.state('只复制了任务文本，还没有发送或创建会话。');
    }
    if(cmd.op==='choose-folder'){
      const raw=await ports.pick();if(!raw||this.closed)return null;
      const directory=await ports.directory(raw);if(!directory)throw Error('请选择一个可访问的本机项目目录，不使用磁盘根目录或目录联接。');
      for(const [k,d] of this.drafts)if(d.until<=Date.now()||d.owner===owner)this.drafts.delete(k);
      const token=randomUUID();this.drafts.set(token,{directory,until:Date.now()+15*60_000,owner});return {token,directory};
    }
    if((cmd.op==='open'||cmd.op==='copy-id')&&typeof cmd.id==='string'){
      const found=this.rows.find(x=>x.id===cmd.id);
      if(!found?.threadId)throw Error('没有已确认的原会话 ID。');
      if(cmd.op==='copy-id'){ports.copy(found.threadId);return this.state('已复制原会话 ID。');}
      return this.state(undefined,await ports.open(found.threadId));
    }
    if(cmd.op!=='start'||typeof cmd.folderToken!=='string'||!validText(cmd.text))throw Error('请检查项目目录和任务内容。');
    if(this.active)throw Error('已有一条任务正在派发或执行。');
    const draft=this.drafts.get(cmd.folderToken);if(!draft||draft.owner!==owner||draft.until<=Date.now())throw Error('项目目录的选择已过期，请重新选择。');
    const controller=new AbortController();this.active=controller;
    let started=false;
    try{
      const text=cmd.text.trim();
      if(!await ports.confirm(draft.directory,text)||this.closed)return this.state('已取消，没有发送任务。');
      if(await ports.directory(draft.directory)!==draft.directory||this.closed)throw Error('目录已变化，没有发送任务。');
      this.drafts.delete(cmd.folderToken);
      const r:DispatchReceipt={id:randomUUID(),title:text.split(/\r?\n/u,1)[0].slice(0,100),project:basename(draft.directory),at:Date.now(),phase:'starting',threadId:null,note:null};
      this.rows=[r,...this.rows].slice(0,30);this.save();
      const work=ports.run(draft.directory,text,threadId=>{if(uuid.test(threadId)&&!r.threadId)this.update(r,{threadId,phase:'running'});},controller.signal);
      started=true;
      void work.then(()=>this.update(r,{phase:r.threadId?'finished':'failed',note:r.threadId?null:'没有收到新会话 ID。'}),
        e=>this.update(r,{phase:'failed',note:e instanceof Error?e.message:'未完成。'})).finally(()=>{this.active=null;}).catch(()=>{});
      return this.state();
    }finally{if(!started)this.active=null;}
  }
  close(){this.closed=true;this.active?.abort();this.drafts.clear();}
}
