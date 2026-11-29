import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { SETTLEMENT_RULE } from './task-settlement.mjs';

// Paths come from this main-process allowlist, never from the renderer or a chat.
export type TaskPolicyRow = {
  id:string; name:string; status:'available'|'installed'|'manual'|'blocked'|'absent';
  path:string|null; note:string; docs:string; updateAvailable?:boolean;
};
type Spec={id:string;name:string;base?:string;env?:string;file?:string;dedicated?:boolean;front?:string;detect?:string;docs:string;note:string};
const specs:Spec[]=[
  {id:'codex',name:'Codex',base:'.codex',env:'CODEX_HOME',file:'AGENTS.md',docs:'https://learn.chatgpt.com/docs/agent-configuration/agents-md',note:'用户级规则；新开的会话加载。项目指令、配置的字节限额或更高优先级指令可能改变结果。'},
  {id:'dsh',name:'DeepSeek Harness',base:'.dsh',env:'DSH_HOME',file:'AGENTS.md',docs:'https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/context/agent-instructions/README.md',note:'默认含 agent-instructions 的配置在新会话加载；禁用插件、覆盖 DSH_HOME 或不同运行环境的配置不保证覆盖。'},
  {id:'antigravity',name:'反重力 Antigravity',base:'.gemini',file:'config/rules/all-task-settlement.md',dedicated:true,front:'---\ntrigger: always_on\n---\n',docs:'https://antigravity.google/docs/learn/prompting',note:'Antigravity 的用户级 always_on 规则；用新会话验证，项目规则可能影响输出。'},
  {id:'claude-code',name:'Claude Code',base:'.claude',env:'CLAUDE_CONFIG_DIR',file:'rules/all-task-settlement.md',dedicated:true,docs:'https://code.claude.com/docs/en/memory',note:'Claude Code 的用户级规则，不代表 Claude 桌面版普通聊天。新会话中可用 /memory 检查；托管设置可能不加载用户规则。'},
  {id:'opencode',name:'OpenCode',base:'.config/opencode',env:'OPENCODE_CONFIG_DIR',file:'AGENTS.md',docs:'https://opencode.ai/docs/instructions/',note:'用户级指令；ALL 不修改项目 AGENTS.md，也不新建会遮住既有 Claude 后备指令的文件。独立服务的环境变量可能不同。'},
  {id:'hermes',name:'Hermes · 当前实例',base:'.hermes',env:'HERMES_HOME',file:'SOUL.md',docs:'https://hermes-agent.nousresearch.com/docs/guides/use-soul-with-hermes',note:'只追加到当前实例已有的 SOUL.md，不替换人格；新会话用 /context 核对来源。其他独立 profile 和远程实例不计入覆盖。'},
  {id:'cline',name:'Cline',base:'.cline',env:'CLINE_DIR',file:'rules/all-task-settlement.md',dedicated:true,docs:'https://docs.cline.bot/customization/cline-rules',note:'用户级规则（本机 Cline 扩展 / 默认配置）；可在 Cline 侧栏 Rules 核对启用开关，项目规则或当前任务禁用项仍可能影响输出。'},
  {id:'cursor',name:'Cursor · Agent Chat',detect:'.cursor',docs:'https://cursor.com/docs/rules',note:'复制规则到 Cursor → Customize → Rules → User Rules（旧版 Cursor Settings → Rules），保留已有规则。只影响 Agent Chat，不包括 Tab 补全；ALL 不修改 Cursor 的内部存储。'},
  {id:'openclaw',name:'OpenClaw',detect:'.openclaw',docs:'https://docs.openclaw.ai/agent-workspace',note:'不同 Agent 可使用不同工作区，未核实跨所有工作区的用户级规则文件。到 OpenClaw 控制界面 Settings → Agents → Files，为指定 Agent 的 AGENTS.md 追加规则。ALL 不批改工作区或远程网关。'},
  {id:'trae-cn',name:'TRAE CN',detect:'.trae-cn',docs:'https://docs.trae.cn/ide_rules',note:'TRAE 设置 → 规则与记忆 → 本地 → 创建「全局」规则并粘贴；仅本地任务/工作树。不要选择「云端」或「项目」。ALL 不修改 TRAE 内部规则注册与同步状态。'},
  {id:'claude',name:'Claude 桌面版 · 普通聊天',docs:'https://support.claude.com/en/articles/10185728-understanding-claude-s-personalization-features',note:'账户级，会影响同账户其他设备。若接受此范围，复制规则 → 头像 → Settings → Your Claude（旧版 Account）→ Instructions，追加到原指令并保存。重新打开设置仅能核对配置；ALL 不修改账户，也不声称所有聊天已执行。'},
  {id:'grokbot',name:'Grok Bot',docs:'https://docs.x.ai/grok-bot/bots',note:'没有已核实的全 Bot 指令入口。若愿意向对应 Bot 发送消息，逐个在原 Bot 的对话里说「请把以下内容记作今后任务的长期规则」，再附上复制的规则。Auto-review 管的是动作审批，不是输出格式；ALL 不代发或改缓存。'}
];
const LIMIT=256*1024;
const mark='<!-- ALL:TASK-SETTLEMENT:';
const end=mark+'END -->';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const lf=(s:string)=>s.replace(/\r\n/g,'\n');
const fail=(message:string):never=>{throw new Error(message);};
const isMissing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
function stat(p:string){try{return lstatSync(p);}catch(e){if(isMissing(e))return null;throw e;}}
export function safeDirs(path:string, create=false):boolean {
  // Refuse junctions and symlinks at *any* level, including the agent home.
  const root=parse(path).root;
  if(!root||root.startsWith('\\\\')||path.startsWith('//')) fail('仅支持本机绝对路径，不写入网络或设备路径。');
  let next=root;
  for(const part of relative(root,path).split(sep).filter(Boolean)){
    next=join(next,part);
    let st=stat(next);
    if(!st&&create){try{mkdirSync(next,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}st=stat(next);}
    if(!st)return false;
    if(!st.isDirectory()||st.isSymbolicLink())fail('路径经过链接、目录联接或非目录；ALL 未改写。');
  }
  return true;
}
type Snap={buf:Buffer;mode:number;ino:number;dev:number;ctime:number};
export function snapshot(path:string):Snap|null{
  if(!safeDirs(dirname(path)))return null;
  const st=stat(path);
  if(!st)return null;
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>LIMIT)fail('规则不是单链接普通小文件，已保留原文件。');
  const fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
  try {
    const a=fstatSync(fd);
    if(!a.isFile()||a.nlink!==1||a.size>LIMIT||a.dev!==st.dev||a.ino!==st.ino)fail('文件在读取前发生变化，请刷新。');
    const buf=readFileSync(fd),b=fstatSync(fd);
    if(buf.length!==a.size||a.ctimeMs!==b.ctimeMs||buf.length>LIMIT)fail('文件在读取时发生变化，请刷新。');
    if(buf.includes(0)||!Buffer.from(buf.toString('utf8')).equals(buf))fail('规则不是 UTF-8 文本，未改写原文件。');
    return {buf,mode:a.mode&0o777,ino:a.ino,dev:a.dev,ctime:a.ctimeMs};
  } finally {closeSync(fd);}
}
function location(s:Spec,home?:string){
  const owner=resolve(home??homedir());
  const custom=home===undefined ? (s.env?process.env[s.env]:undefined)||(s.id==='opencode'&&process.env.XDG_CONFIG_HOME?join(process.env.XDG_CONFIG_HOME,'opencode'):undefined) : undefined;
  if(custom&&!isAbsolute(custom))fail('工具使用相对配置目录，ALL 无法确认其作用域。');
  const base=custom?resolve(custom):join(owner,s.base!);
  const rel=relative(owner,base);
  if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel))fail('配置目录不在用户主目录内；请在原工具中手动配置。');
  let file=join(base,s.file!);
  const present=safeDirs(base)&&(s.id!=='antigravity'||safeDirs(join(base,'antigravity'))||safeDirs(join(base,'config')));
  if(present&&s.id==='codex'){
    const override=join(base,'AGENTS.override.md'),o=snapshot(override);
    if(o?.buf.toString('utf8').trim()){
      if(snapshot(file)?.buf.toString('utf8').includes(mark))fail('Codex 新增了更高优先级的 override；原 AGENTS.md 含 ALL 段。请先复核这两份文件，避免双重或无效配置。');
      file=override;
    }
  }
  if(present&&s.id==='opencode'&&!stat(file)){
    // Both current OpenCode and the locally shipped 1.14.40 pick the *first*
    // global file. Creating an AGENTS.md must not discard the user's fallback.
    const claude=join(owner,'.claude');
    if(safeDirs(claude)&&stat(join(claude,'CLAUDE.md')))fail('OpenCode 正在使用或可能使用 ~/.claude/CLAUDE.md 后备指令。新建 AGENTS.md 会遮住它；请先在原工具整理，ALL 未修改。');
  }
  if(present&&s.id==='hermes'&&!snapshot(file)?.buf.toString('utf8').trim())fail('此 Hermes 实例未设置非空 SOUL.md。新建会替换内置身份，ALL 不自动改写；请在原工具先完成初始化。');
  return {owner,base,file,present};
}
type Managed={start:number;stop:number;origin:'new'|'file';current:boolean};
function inspect(s:Spec,data:Snap|null):Managed|null{
  if(!data)return null;
  const t=data.buf.toString('utf8'),beg=t.indexOf(mark);
  if(beg===-1){if(s.dedicated)fail('同名规则文件不属于 ALL，已保留。');return null;}
  const m=/^<!-- ALL:TASK-SETTLEMENT:BEGIN v1 (new|file) ([01]) ([0-9a-f]{64}) -->(\r?\n)/.exec(t.slice(beg));
  if(!m||t.split(mark).length!==3) return fail('ALL 标记不完整或重复，已停止自动改写。');
  const origin=m[1] as 'new'|'file', pad=m[2], eol=m[4];
  const bodyStart=beg+m[0].length,tail=eol+end+eol,where=t.indexOf(tail,bodyStart);
  if(where===-1) return fail('ALL 结算规则边界有改动，请人工复核。');
  const body=lf(t.slice(bodyStart,where)),start=beg-(pad==='1'?eol.length:0),stop=where+tail.length;
  if((pad==='1'&&(start<0||t.slice(start,beg)!==eol))||m[3]!==hash([origin,pad,body].join('|')))fail('受管规则已被外部编辑，ALL 不覆盖也不删除。');
  if(s.dedicated&&(origin!=='new'||pad!=='0'||lf(t.slice(0,beg))!==(s.front??'')||stop!==t.length))fail('专属文件含额外内容，ALL 不会覆盖或删除你的修改。');
  return {start:s.dedicated?0:start,stop,origin,current:body===lf(SETTLEMENT_RULE).trimEnd()};
}
function block(s:Spec,before:string,origin:'new'|'file'){
  const eol=before.includes('\r\n')?'\r\n':'\n';
  const pad=before&&before!=='\uFEFF'?'1':'0';
  const body=lf(SETTLEMENT_RULE).trimEnd();
  return (s.front??'').replace(/\n/g,eol)+(pad==='1'?eol:'')+mark+'BEGIN v1 '+origin+' '+pad+' '+hash([origin,pad,body].join('|'))+' -->'+eol+body.replace(/\n/g,eol)+eol+end+eol;
}
function row(s:Spec,home?:string):TaskPolicyRow{
  const common={id:s.id,name:s.name,note:s.note,docs:s.docs};
  if(!s.base){
    try{if(s.detect&&!safeDirs(join(resolve(home??homedir()),s.detect)))return {...common,path:null,status:'absent',note:'未发现此工具的本机用户配置目录。'};}
    catch(e){return {...common,path:null,status:'blocked',note:safeError(e)};}
    return {...common,path:null,status:'manual'};
  }
  let path:string|null=null;
  try{
    const loc=location(s,home); path=loc.file;
    if(!loc.present)return {...common,path,status:'absent',note:'未发现本机工具配置目录；ALL 不创建虚假的安装记录。'};
    const b=inspect(s,snapshot(path));
    return {...common,path,status:b?.current?'installed':'available',...(b&&!b.current?{updateAvailable:true}:{}),note:(b&&!b.current?'已有旧版受管规则，可安全更新。':'')+s.note};
  }catch(e){return {...common,path,status:'blocked',note:safeError(e)};}
}
function safeError(e:unknown){return (e as NodeJS.ErrnoException)?.code?'本机文件无法安全读写（'+(e as NodeJS.ErrnoException).code+'）；未确认配置，请刷新。':e instanceof Error?e.message:'无法确认规则文件。';}
export function listTaskPolicies(home?:string):TaskPolicyRow[]{return specs.map(s=>row(s,home));}
function same(a:Snap|null,b:Snap|null){return !a||!b?a===b:a.ctime===b.ctime&&a.dev===b.dev&&a.ino===b.ino&&a.buf.equals(b.buf);}
function create(path:string,body:Buffer,mode:number){
  const fd=openSync(path,'wx',0o600);
  try{writeFileSync(fd,body);if(process.platform!=='win32')fchmodSync(fd,mode);fsyncSync(fd);}finally{closeSync(fd);}
}
/** Explicit user action only. Listing a source never writes. Backups are not .md rules. */
export function setTaskPolicy(id:string,enabled:boolean,home?:string):TaskPolicyRow{
  return changeTaskPolicy(id,enabled,false,home);
}
/** Update an existing, intact managed block only. Never re-enroll an agent,
 * even if its rule is removed between the initial status check and lock. */
export function upgradeManagedTaskPolicy(id:string,home?:string):TaskPolicyRow{
  const spec=specs.find(s=>s.id===id);
  if(!spec)throw Error('规则目标无效。');
  const before=row(spec,home);
  if(!before.updateAvailable)return before;
  return changeTaskPolicy(id,true,true,home);
}
function changeTaskPolicy(id:string,enabled:boolean,managedOnly:boolean,home?:string):TaskPolicyRow{
  const s=specs.find(s=>s.id===id);if(!s||typeof enabled!=='boolean')throw Error('规则目标或操作无效。');
  if(!s.base)throw Error('此工具仅支持原生手工设置；ALL 不会写入账户或缓存。');
  try{
    const loc=location(s,home);if(!loc.present)fail('尚未发现工具配置目录。');
    const {file}=loc,dir=dirname(file);
    if(!safeDirs(dir,enabled&&!managedOnly))return row(s,home);
    const lockFile=file+'.all-settlement.lock';
    let lock:number;
    try{lock=openSync(lockFile,'wx',0o600);}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')fail('另一操作正在修改规则或留下锁；请稍后刷新，不强行覆盖。');throw e;}
    try {
      const before=snapshot(file),managed=inspect(s,before),original=before?.buf.toString('utf8')??'';
      if(managedOnly&&!managed)return row(s,home);
      if((enabled&&managed?.current)||(!enabled&&!managed))return row(s,home);
      const prefix=managed?original.slice(0,managed.start):original,suffix=managed?original.slice(managed.stop):'';
      const origin=managed?.origin??(before?'file':'new');
      const next=prefix+(enabled?block(s,prefix,origin):'')+suffix;
      if(Buffer.byteLength(next)>LIMIT||(s.id==='codex'&&enabled&&Buffer.byteLength(next)>32768)||(s.id==='hermes'&&enabled&&next.length>20000))fail('规则将超过安全体积或原工具上下文预算；请整理原规则后重试。');
      const check=()=>{if(!safeDirs(dir)||location(s,home).file!==file||!same(before,snapshot(file)))fail('规则文件已由其他程序修改；为避免丢失内容，操作已取消。');};
      check();
      if(before){
        const backups=join(loc.base,'.all-task-settlement-backups');safeDirs(backups,true);
        create(join(backups,basename(file)+'.'+Date.now()+'-'+randomUUID()+'.bak'),before.buf,0o600);
      }
      if(!enabled&&!next&&origin==='new'){check();unlinkSync(file);}
      else{
        const temp=join(dir,'.all-settlement-'+randomUUID()+'.tmp');
        create(temp,Buffer.from(next),before?.mode??0o600);
        try{
          check();
          if(!before){linkSync(temp,file);} // exclusive commit: a file created by an editor wins
          else renameSync(temp,file);
        }finally{if(stat(temp))unlinkSync(temp);}
      }
    }finally{closeSync(lock);unlinkSync(lockFile);}
    return row(s,home);
  }catch(e){throw new Error(safeError(e));}
}
