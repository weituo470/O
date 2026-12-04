import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { safeDirs, snapshot } from './task-policy.mjs';

// Main process only. Roots/filenames are provider capabilities, not chat or IPC input.
// A positive result below means that the bytes exist, NOT that a model loaded them or replied.
type Spec = {id:string;name:string;docs:string;note:string;base?:string;env?:string;file?:string;dedicated?:boolean;front?:string;detect?:string};
const specs:readonly Spec[] = [
  {id:'codex',name:'Codex',base:'.codex',env:'CODEX_HOME',file:'AGENTS.md',docs:'https://learn.chatgpt.com/docs/agent-configuration/agents-md',note:'当前用户；非空 AGENTS.override.md 优先。新会话可核对，项目规则及上下文预算仍可能影响生效。'},
  {id:'dsh',name:'DeepSeek Harness',base:'.dsh',env:'DSH_HOME',file:'AGENTS.md',docs:'https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/context/agent-instructions/README.md',note:'当前用户的 DSH 指令插件读取；未涵盖禁用插件、其他 profile 或其他设备。'},
  {id:'antigravity',name:'Antigravity（反重力）',base:'.gemini',file:'config/rules/o-broadcasts.md',dedicated:true,front:'---\ntrigger: always_on\n---\n',docs:'https://antigravity.google/docs/learn/prompting',note:'当前用户的全局 always_on 规则；是否加载请以原工具为准。'},
  {id:'claude-code',name:'Claude Code',base:'.claude',env:'CLAUDE_CONFIG_DIR',file:'rules/o-broadcasts.md',dedicated:true,docs:'https://code.claude.com/docs/en/memory',note:'仅 Claude Code 用户规则；可用 /memory 核对，不代表桌面普通聊天。'},
  {id:'opencode',name:'OpenCode',base:'.config/opencode',env:'OPENCODE_CONFIG_DIR',file:'AGENTS.md',docs:'https://opencode.ai/docs/instructions/',note:'当前用户；不会新建文件而遮蔽已有 Claude 后备规则。'},
  {id:'hermes',name:'Hermes（当前实例）',base:'.hermes',env:'HERMES_HOME',file:'SOUL.md',docs:'https://hermes-agent.nousresearch.com/docs/guides/use-soul-with-hermes',note:'仅当前已初始化的实例，保留已有身份；新会话可用 /context 核对。'},
  {id:'cline',name:'Cline',base:'.cline',file:'rules/o-broadcasts.md',dedicated:true,docs:'https://docs.cline.bot/customization/cline-rules',note:'用户级 Rules；原工具可单独禁用，写入不等于已加载。'},
  {id:'cursor',name:'Cursor',detect:'.cursor',docs:'https://cursor.com/docs/rules',note:'请在原工具的 User Rules 中追加；O 不改内部设置。'},
  {id:'openclaw',name:'OpenClaw',detect:'.openclaw',docs:'https://docs.openclaw.ai/agent-workspace',note:'工作区文件不等于全局规则；可在原工具选择各 Agent 的工作区单独设置。'},
  {id:'trae-cn',name:'TRAE CN',detect:'.trae-cn',docs:'https://docs.trae.cn/ide_rules',note:'请在原工具选择本地「全局」规则；O 不改同步状态。'},
  {id:'claude',name:'Claude 桌面版（普通聊天）',docs:'https://support.claude.com/en/articles/10185728-understanding-claude-s-personalization-features',note:'没有已核实的本机全局文件。原工具的个人指令属于账户级，可能跨设备；请自行决定是否设置。'},
  {id:'grokbot',name:'Grok Bot',docs:'https://docs.x.ai/grok-bot/bots',note:'未核实全 Bot 通用的规则文件，请在对应 Bot 原生设置中配置；不改缓存。'},
];
export type BroadcastRuleTarget={id:string;name:string;status:'available'|'manual'|'absent'|'blocked';path:string|null;note:string;docs:string;revision:string|null};
export type BroadcastRuleResult={status:'written'|'already'|'manual'|'absent'|'blocked';path:string|null;note:string};
export type BroadcastRuleCheck={status:'verified'|'missing'|'manual'|'absent'|'blocked';path:string|null;note:string};
type Snap=ReturnType<typeof snapshot>;
type Place={file:string;base:string;original:Snap};
const tag='<!-- O:BROADCAST:', end=tag+'END -->';
const legalId=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const start=/^<!-- O:BROADCAST:BEGIN v1 ([a-zA-Z0-9][a-zA-Z0-9_-]{0,79}) ([a-f0-9]{64}) -->\n/;
const lf=(s:string)=>s.replaceAll('\r\n','\n');
const hash=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const fail=(msg:string):never=>{throw Error(msg)};
const describe=(e:unknown)=>(e as NodeJS.ErrnoException)?.code?'不能安全读写本机规则（'+(e as NodeJS.ErrnoException).code+'），未确认。':e instanceof Error?e.message:'无法确认规则。';
const targetSpec=(id:string)=>specs.find(s=>s.id===id)??fail('不支持的工具。');
const lstatIf=(p:string)=>lstatSync(p,{throwIfNoEntry:false});
const fingerprint=(p:Place)=>hash(p.file+'\0'+(p.original?`${p.original.dev}:${p.original.ino}:${p.original.ctime}:`+hash(p.original.buf):'not-present'));
const digest=(id:string,body:string)=>hash('v1\0'+id+'\0'+body);
function validate(id:string,speech:string){
  if(typeof id!=='string'||!legalId.test(id)||typeof speech!=='string')fail('广播编号或正文无效。');
  const body=lf(speech);
  // Do not allow the body to mint/corrupt structure owned by O or inject hidden transport characters.
  if(!body.trim()||body.length>4000||/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(body)||/<!--\s*(?:O:BROADCAST|ALL:TASK-SETTLEMENT):/iu.test(body)||Buffer.from(body).toString('utf8')!==body)fail('广播正文为空、过长或含不支持的控制字符／规则标记。');
  return body;
}
function locate(s:Spec,home?:string):Place|null{
  const owner=resolve(home??homedir());
  const redirect=home===undefined?(s.env&&process.env[s.env])||(s.id==='opencode'&&process.env.XDG_CONFIG_HOME&&join(process.env.XDG_CONFIG_HOME,'opencode')):undefined;
  if(redirect&&!isAbsolute(redirect))fail('工具使用相对配置目录，不能确认写入范围。');
  const base=redirect?resolve(redirect):join(owner,s.base!),rel=relative(owner,base);
  if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel))fail('配置目录不在本机当前用户主目录内，请在工具中手动设置。');
  if(!safeDirs(base)||(s.id==='antigravity'&&!safeDirs(join(base,'antigravity'))&&!safeDirs(join(base,'config'))))return null;
  let file=join(base,s.file!);
  if(s.id==='codex'){
    const override=join(base,'AGENTS.override.md');
    if(snapshot(override)?.buf.toString('utf8').trim()){
      if(snapshot(file)?.buf.includes(tag))fail('Codex 出现更高优先级的 override，原文件含 O 广播。请先核对两份文件。');
      file=override;
    }
  }
  const original=snapshot(file);
  if(s.id==='opencode'&&!original&&safeDirs(join(owner,'.claude'))&&lstatIf(join(owner,'.claude','CLAUDE.md')))fail('新建 OpenCode AGENTS.md 可能遮蔽现有 Claude 后备规则；请先在原工具整理。');
  if(s.id==='hermes'&&!original?.buf.toString('utf8').trim())fail('Hermes 尚无非空 SOUL.md，不能代替原工具初始化人格文件。');
  return {base,file,original};
}
// Parse all managed blocks, not just the requested ID. Corrupt/ambiguous files are never repaired automatically.
function entries(s:Spec,original:Snap){
  const found=new Map<string,string>();if(!original)return found;
  const text=lf(original.buf.toString('utf8'));let offset=0,next=text.indexOf(tag);
  if(s.dedicated&&(next<0||text.slice(0,next)!==(s.front??'')))fail('同名专属规则不属于 O，或其头部被改动；原文件已保留。');
  while(next>=0){
    if(s.dedicated&&offset>0&&next!==offset)fail('专属规则夹有其他内容，请人工复核。');
    const m=start.exec(text.slice(next));if(!m)return fail('O 广播规则标记已修改或不完整，不覆盖。');
    const at=next+m[0].length,close=text.indexOf('\n'+end+'\n',at);
    if(close<at||text.indexOf(tag,at)!==close+1)fail('O 广播规则边界有误，不覆盖。');
    const body=text.slice(at,close);if(digest(m[1],body)!==m[2]||found.has(m[1]))fail('O 广播规则已被修改或有重复编号，请人工复核。');
    found.set(m[1],body);offset=close+end.length+2;next=text.indexOf(tag,offset);
  }
  if(s.dedicated&&offset!==text.length)fail('专属规则另有手工内容，原文件已保留。');
  return found;
}
function assess(s:Spec,home?:string):{row:BroadcastRuleTarget;place?:Place;entries?:Map<string,string>}{
  const common={id:s.id,name:s.name,docs:s.docs,note:s.note,path:null,revision:null};let path:string|null=null;
  try{
    if(!s.base){const absent=s.detect&&!safeDirs(join(resolve(home??homedir()),s.detect));return {row:{...common,status:absent?'absent':'manual'}};}
    const place=locate(s,home);if(!place)return {row:{...common,status:'absent',note:'未检测到本机配置目录，不为未安装工具造一个规则文件。'}};
    path=place.file;const validated=entries(s,place.original);
    return {row:{...common,status:'available',path,revision:fingerprint(place)},place,entries:validated};
  }catch(e){return {row:{...common,path,status:'blocked',note:describe(e)}};}
}
export function listBroadcastRuleTargets(home?:string):BroadcastRuleTarget[]{return specs.map(s=>assess(s,home).row);}
export function inspectBroadcastRule(targetId:string,broadcastId:string,speech:string,home?:string):BroadcastRuleCheck{
  let path:string|null=null;
  try{
    const body=validate(broadcastId,speech),a=assess(targetSpec(targetId),home);path=a.row.path;
    if(a.row.status!=='available')return {status:a.row.status,path,note:a.row.note};
    const stored=a.entries!.get(broadcastId);
    if(stored!==undefined&&stored!==body)fail('此广播编号已经用于不同正文，不覆盖。');
    return {status:stored===undefined?'missing':'verified',path,note:stored===undefined?'当前规则文件没有这条广播。':'已从当前全局规则回读原文，不代表会话已经回复。'};
  }catch(e){return {status:'blocked',path,note:describe(e)};}
}
function addExclusive(p:string,data:Buffer){
  const fd=openSync(p,'wx',0o600);try{writeFileSync(fd,data);fsyncSync(fd)}finally{closeSync(fd)}
}
function sameInode(a:{dev:number;ino:number},b:{dev:number;ino:number}|undefined){return !!b&&a.dev===b.dev&&a.ino===b.ino;}
function unlinkOwn(file:string,identity:{dev:number;ino:number}){if(safeDirs(dirname(file))&&sameInode(identity,lstatIf(file)))unlinkSync(file);}

/** To be called only by the explicit confirm path. A retry of a verified ID never rewrites the file. */
export function applyBroadcastRule(targetId:string,broadcastId:string,speech:string,home?:string,expectedRevision?:string):BroadcastRuleResult{
  let path:string|null=null;
  try{
    const s=targetSpec(targetId),body=validate(broadcastId,speech),a=assess(s,home);path=a.row.path;
    if(a.row.status!=='available')return {status:a.row.status,path,note:a.row.note};
    // In user-scope rule files Claude can import other files via @path without a dialog. The user
    // confirmed THIS speech, not the disclosure of other files. Ordinary e-mail addresses are fine.
    if(s.id==='claude-code'&&/(?:^|[\s([{])@[^\s@]+/u.test(body))fail('讲话含可能触发 Claude 文件导入的 @ 引用。请在原工具确认；O 未自动写入。');
    const {file,base,original}=a.place!,existing=a.entries!.get(broadcastId);
    if(existing!==undefined){if(existing!==body)fail('此广播编号已经用于不同正文，不覆盖。');return {status:'already',path,note:'已有完全相同的广播，已回读验证，没有重复写入。'};}
    if(expectedRevision!==undefined&&expectedRevision!==a.row.revision)fail('预览后工具路径或规则内容已改变，请重新预览再确认。');
    const before=original?.buf??Buffer.alloc(0), eol=before.includes('\r\n')?'\r\n':'\n';
    const prefix=!original?(s.front??''):before.length&&!before.toString('utf8').endsWith('\n')?'\n':'';
    const addition=Buffer.from((prefix+tag+'BEGIN v1 '+broadcastId+' '+digest(broadcastId,body)+' -->\n'+body+'\n'+end+'\n').replaceAll('\n',eol));
    if(before.length+addition.length>(s.id==='codex'?32768:262144)||(s.id==='hermes'&&before.toString('utf8').length+addition.toString('utf8').length>20000))fail('写入后将超过工具的安全体积预算，请先整理原规则。');
    const dir=dirname(file);safeDirs(dir,true);
    // Use the same lock as the task-settlement writer when both modify a common AGENTS.md.
    const lock=file+'.all-settlement.lock',lockfd=openSync(lock,'wx',0o600),lockIdentity=fstatSync(lockfd);
    const recheck=()=>{const now=locate(s,home);if(!now||!safeDirs(dir)||fingerprint(now)!==a.row.revision)fail('写入前检测到规则或路径已改变，请重新预览。');};
    try{
      recheck();
      if(original){
        const backups=join(base,'.o-broadcast-backups');safeDirs(backups,true);
        addExclusive(join(backups,basename(file)+'.'+randomUUID()+'.bak'),before);
        recheck();
        // One append, never replace user bytes/ACLs. No rollback over another editor's work.
        const fd=openSync(file,constants.O_WRONLY|constants.O_APPEND|(constants.O_NOFOLLOW||0));
        try{const st=fstatSync(fd);if(!sameInode(original,st)||st.nlink!==1||st.ctimeMs!==original.ctime||st.size!==before.length)fail('文件在写入前已变化，请重新预览。');
          if(writeSync(fd,addition)!==addition.length)fail('写入不完整，请从备份核对；未确认成功。');fsyncSync(fd);
        }finally{closeSync(fd)}
      }else{
        const tmp=join(dir,'.o-rule-'+randomUUID()+'.tmp');addExclusive(tmp,addition);const stat=lstatSync(tmp);
        try{recheck();linkSync(tmp,file)}finally{unlinkOwn(tmp,stat)}
      }
      const check=inspectBroadcastRule(targetId,broadcastId,speech,home);if(check.status!=='verified'||check.path!==file)fail('无法从当前生效路径回读这条规则，不能认定成功。');
      return {status:'written',path,note:'原文已写入并从全局文件回读；会话是否回应另计。'};
    }finally{closeSync(lockfd);unlinkOwn(lock,lockIdentity)}
  }catch(e){return {status:'blocked',path,note:describe(e)};}
}
