import {createHash,randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,linkSync,openSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,join} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import type {ConnectorStatus} from '../shared/settlements.js';
import {safeDirs,snapshot} from './task-policy.mjs';
import {SETTLEMENT_RULE} from './task-settlement.mjs';

const key='all-task-settlement', hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const bridge=fileURLToPath(new URL('../../../integrations/settlement-bridge/server.cjs',import.meta.url));
export function connectorConfig(inbox:string) {
  if(!inbox||!isAbsolute(inbox))throw Error('请先开启该收件箱。');
  return {mcpServers:{[key]:{command:process.execPath,args:[bridge,'--inbox',inbox],
    ...(/^(?:electron|all|o)(?:\.exe)?$/i.test(basename(process.execPath))?{env:{ELECTRON_RUN_AS_NODE:'1'}}:{})}}};
}
export function deliveryRule(provider:string,inbox:string){
  const cfg=connectorConfig(inbox).mcpServers[key];
  return SETTLEMENT_RULE+'\n\n本机 ALL 收件箱 · '+provider+'\n'+
    '每次完成上述独立任务，在最终回复前，将同一张七行卡片投递一次。仅投卡，不传聊天正文。优先调用本机工具 submit_task_card({session_id,card})。'+
    'session_id 使用本会话稳定的非敏感标识（英文、数字、点、下划线、冒号、短横线，字母或数字开头，最多160字符）；宿主没有提供时为本会话生成并复用一个代号，不得把标题、路径或账户当编号。不同会话不可共用。重试保持任务号、会话代号、返工次数和卡片内容不变。'+
    '\n没有本机 MCP 时，仅在已获准的本设备执行环境，可按以下程序和参数启动单次投递，将 UTF-8 JSON 对象 {"session_id":"…","card":"…"} 作为标准输入（不要把正文拼成命令、不要联网）：\n'+
    JSON.stringify({command:cfg.command,args:[...cfg.args,'--submit'],...('env' in cfg?{env:cfg.env}:{})})+
    '\n若只有已获准的本机文件写入能力：在此专用目录 '+inbox+' 内，写 UTF-8 JSON 对象 {"v":1,"session_id":"…","card":"…"} 到随机 UUIDv4 的 .tmp 文件，关闭后同目录原子改名为该 UUID 的 .json 文件。不要创建缺失的收件目录，不得修改或读取其他文件。'+
    '\n收到 queued 只代表已排队；以 ALL 的「已入账」为准。不要自己填人评。不能投递时在卡片之前说明未投递原因，不能声称已收。不要自行安装扩展、改权限、改电脑配置或把目录暴露到网络。'+
    (provider==='other'?'\n此为多个未具名工具的共用入口，session_id 必须以本工具的固定英文代号和冒号开头，如 myagent:session-001。':'')+
    (provider==='grokbot'?'\nGrok Bot 默认的云端电脑不是这台 Windows 设备。仅在本人批准「在这台电脑上执行」后投递；没有许可时只展示卡片，不要请求整盘权限。':'');
}

// Locate a *real*, unambiguous existing classic/MSIX profile; never create an app profile.
function target(home?:string){
  const h=home??homedir(),r=home?join(h,'AppData','Roaming'):(process.env.APPDATA??join(h,'AppData','Roaming'));
  const l=home?join(h,'AppData','Local'):(process.env.LOCALAPPDATA??join(h,'AppData','Local'));
  const dirs=[join(r,'Claude'),join(l,'Packages','Claude_pzs8sxrjxfjjc','LocalCache','Roaming','Claude')].filter(x=>safeDirs(x));
  if(dirs.length>1)throw Error('发现两处 Claude 配置，请在 Claude 开发者设置中确认生效位置后手工合并。');
  return dirs[0]?join(dirs[0],'claude_desktop_config.json'):null;
}
type Part={s:number;e:number;props?:Map<string,{s:number;node:Part}>};
// Keep raw tokens of unrelated settings (including large integers) byte-for-byte.
// JSON.parse checks syntax; duplicate keys in any object fail closed.
function parseLayout(text:string){
  JSON.parse(text);
  let p=0;const ws=()=>{while(/[ \t\n\r]/.test(text.charAt(p))&&p<text.length)p++;};
  const str=()=>{const s=p++;while(text[p]!=='"'){if(text[p]==='\\')p++;p++;}p++;return JSON.parse(text.slice(s,p)) as string;};
  function val(depth:number):Part{
    if(depth>100)throw Error();ws();const s=p;
    if(text[p]==='{'){
      const props=new Map<string,{s:number;node:Part}>();p++;ws();
      while(text[p]!=='}'){const start=p,k=str();if(props.has(k))throw Error();ws();p++;const node=val(depth+1);props.set(k,{s:start,node});ws();if(text[p]===','){p++;ws();}}
      return {s,e:++p,props};
    }
    if(text[p]==='['){p++;ws();while(text[p]!==']'){val(depth+1);ws();if(text[p]===','){p++;ws();}}p++;}
    else if(text[p]==='"')str();else while(p<text.length&&!/[\s,}\]]/.test(text[p]))p++;
    return {s,e:p};
  }
  const layout=val(0);if(!layout.props)throw Error();return layout;
}
const reject=()=>new Error('Claude 配置无效、过大、非普通文件或含重复键；未覆盖原配置。');
function read(file:string){
  const snap=snapshot(file),raw=snap?.buf.toString('utf8')??'{}',bom=raw.startsWith('\uFEFF')?'\uFEFF':'',text=raw.slice(bom.length);
  try {
    const root=parseLayout(text),servers=root.props!.get('mcpServers')?.node;
    if(servers&&!servers.props)throw Error();
    const field=servers?.props!.get(key);
    return {snap,text,bom,root,servers,field,fingerprint:field?hash(JSON.stringify(JSON.parse(text.slice(field.node.s,field.node.e)))):null};
  }catch{throw reject();}
}
function modify(target:ReturnType<typeof read>,entry:string|null){
  const {root,servers,field,text,bom}=target;
  const replace=(a:number,b:number,v:string)=>bom+text.slice(0,a)+v+text.slice(b);
  if(!field&&entry){const parent=servers??root,prop=JSON.stringify(key)+':'+entry;
    return replace(parent.e-1,parent.e-1,(parent.props!.size?',':'')+(servers?prop:'"mcpServers":{'+prop+'}'));}
  if(!field)return bom+text;
  if(entry)return replace(field.node.s,field.node.e,entry);
  const siblings=[...servers!.props!.values()],idx=siblings.indexOf(field);
  if(idx+1<siblings.length)return replace(field.s,siblings[idx+1].s,'');
  return replace(idx?text.indexOf(',',siblings[idx-1].node.e):field.s,field.node.e,'');
}
function checkSame(file:string,a:ReturnType<typeof snapshot>){
  const b=snapshot(file);
  if(a&&b?a.ino!==b.ino||a.dev!==b.dev||a.ctime!==b.ctime||!a.buf.equals(b.buf):a!==b)throw Error('Claude 正在修改配置，请稍后重试。');
}
export class ClaudeSettlementConnector{
  constructor(private db:DatabaseSync,private home?:string){db.exec('CREATE TABLE IF NOT EXISTS all_claude_receipt_owner (file TEXT PRIMARY KEY, fingerprint TEXT NOT NULL) STRICT');}
  private owned(file:string){return this.db.prepare('SELECT fingerprint FROM all_claude_receipt_owner WHERE file=?').get(file)?.fingerprint;}
  status(currentInbox?:string):ConnectorStatus{
    try{const file=target(this.home);if(!file)return {state:'absent',note:'未发现本机 Claude 桌面配置目录。可在已支持本机 MCP 的客户端使用下方配置。'};
      const {fingerprint}=read(file);
      if(!fingerprint)return {state:'available',note:'只增加一个本机投卡工具，保留现有设置。配置后请正常退出并重开 Claude，在聊天的连接工具中确认启用。'};
      if(currentInbox&&fingerprint===this.owned(file)&&fingerprint!==hash(JSON.stringify(connectorConfig(currentInbox).mcpServers[key])))
        return {state:'available',note:'ALL 的版本或投递地址已更新。请更新投递工具并重新打开 Claude；旧配置不代表当前收件箱已接通。'};
      return fingerprint===this.owned(file)?{state:'installed',note:'本机配置中已找到 ALL 管理的工具。Claude 需重新打开并允许调用。这里不代表已有任务送达。'}:
        {state:'blocked',note:'同名工具不归 ALL 管理或已被修改，未覆盖。请在 Claude 中自行核对。'};
    }catch{return {state:'blocked',note:'无法安全识别唯一的本机 Claude 配置；保留原配置，可手动核对。'};}
  }
  set(enabled:boolean,inbox:string){
    const file=target(this.home);if(!file)throw Error('本机未发现可接入的 Claude 桌面配置目录。');
    const lock=file+'.all-receipt.lock';let fd:number;
    try{fd=openSync(lock,'wx',0o600);}catch{throw Error('Claude 配置正在操作或不可写，未覆盖。');}
    try{
      const prev=read(file),old=this.owned(file);
      if(prev.fingerprint&&old!==prev.fingerprint)throw Error('同名配置已被修改或由其它工具管理；未覆盖。');
      const entry=enabled?JSON.stringify(connectorConfig(inbox).mcpServers[key]):null,stamp=entry?hash(entry):null;
      if(prev.fingerprint===stamp)return;
      const next=modify(prev,entry);if(Buffer.byteLength(next)>256*1024)throw reject();
      const name=join(dirname(file),'.all-receipt-'+randomUUID()+'.tmp');
      const out=openSync(name,'wx',prev.snap?.mode??0o600);
      try{
        try{writeFileSync(out,next);fsyncSync(out);}finally{closeSync(out);}
        if(target(this.home)!==file)throw Error('Claude 配置位置已更改。');checkSame(file,prev.snap);
        if(prev.snap)renameSync(name,file);else linkSync(name,file);
        if(stamp)this.db.prepare('INSERT OR REPLACE INTO all_claude_receipt_owner VALUES(?,?)').run(file,stamp);
        else this.db.prepare('DELETE FROM all_claude_receipt_owner WHERE file=?').run(file);
      }finally{try{unlinkSync(name);}catch{}}
    }finally{closeSync(fd);unlinkSync(lock);}
  }
}
