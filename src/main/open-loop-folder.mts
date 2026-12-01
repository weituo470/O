import {createHash,randomUUID} from 'node:crypto';
import {closeSync,constants,fstatSync,fsyncSync,linkSync,lstatSync,openSync,readSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import type {BigIntStats} from 'node:fs';
import {dirname,isAbsolute,join,resolve} from 'node:path';

export type OpenLoopFolderRow={id:string;kind:'verify'|'stalled';label:string;at:string|null;provider:string;title:string;extent?:'tail'|'whole'};
export const OPEN_LOOP_FILENAME='O-未闭环索引.md';
const limit=4*1024*1024;
const prefix='<!-- O:open-loops:v1 ';
const format=/^<!-- O:open-loops:v1 ([0-9a-f]{64}) ([0-9a-f]{64}) ([0-9a-f]{64}) -->\n/;
const hash=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
class Refused extends Error{}
const refuse=(s:string):never=>{throw new Refused(s);};
const stamp=(s:BigIntStats)=>[s.dev,s.ino,s.birthtimeNs].join(':');
const snapshot=(s:BigIntStats)=>[stamp(s),s.nlink,s.size,s.ctimeNs,s.mtimeNs].join(':');
const stat=(p:string)=>lstatSync(p,{bigint:true});
const pins=new Map<string,string>();

function folder(desktop:string){
  if(!isAbsolute(desktop))refuse('无法确认桌面目录。');
  const path=join(resolve(desktop),'未完成');
  const parents:string[]=[];
  for(let p=path;;p=dirname(p)){parents.push(p);if(dirname(p)===p)break;}
  const chain=parents.reverse().map(p=>{
    let s:BigIntStats;try{s=stat(p);}catch{return refuse('桌面「未完成」目录不存在或不可访问；未创建目录。');}
    if(!s.isDirectory()||s.isSymbolicLink()||!s.ino)refuse('目录不是可验证的普通目录；不会跟随链接或写入。');
    return stamp(s);
  });
  return {path,identity:hash(chain.join('|'))};
}

/** Persist this when enabling the mirror; pass it back on every sync, including
 * after restart. Looking up the directory never creates, lists, or writes it. */
export function openLoopFolderIdentity(desktop:string):string|null{
  try{return folder(desktop).identity;}catch{return null;}
}

function indexFile(p:string,dirId:string):{stamp:string;body:string}|null{
  let st:BigIntStats;
  try{st=stat(p);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}
  if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1n||!st.ino)return refuse('同名入口不是单链接普通文件，已保留。');
  if(st.size>BigInt(limit))return refuse('同名文件过大，已保留。');
  const fd=openSync(p,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const opened=fstatSync(fd,{bigint:true});
    if(snapshot(opened)!==snapshot(st))return refuse('索引在读取时已变化，本次未覆盖。');
    const head=Buffer.alloc(Math.min(Number(st.size),256));
    const len=readSync(fd,head,0,head.length,0);
    const m=format.exec(head.subarray(0,len).toString('utf8'));
    if(!m)return refuse('同名文件不是 O 生成的索引或已被编辑；已保留，未覆盖。');
    if(m[1]!==dirId||m[2]!==hash(stamp(st)))return refuse('索引被复制或所在目录已更换；已保留，未覆盖。');
    const body=Buffer.alloc(Number(st.size)-m[0].length);let n=0;
    while(n<body.length){const k=readSync(fd,body,n,body.length-n,n+m[0].length);if(!k)break;n+=k;}
    if(n!==body.length||hash(body)!==m[3]||snapshot(fstatSync(fd,{bigint:true}))!==snapshot(st))
      return refuse('索引已由用户或其他程序修改；已保留，未覆盖。');
    return {stamp:snapshot(st),body:m[3]};
  }finally{closeSync(fd);}
}

// Dynamic text always stays single-line inline code: a title is never an
// executable Markdown link, embedded image, raw HTML or local file reference.
function cell(value:string,cap:number){
  const safe=value.replace(/https?:\/\/[^\s"'<>`]+/giu,'［网址已略］')
    .replace(/\b(?:sk[-_]|ghp_|github_pat_)[A-Za-z0-9_-]{8,}/gu,'［密钥已略］')
    .replace(/((?:密码|验证码|密钥|口令|api[ _-]?key|access[ _-]?token|authorization|password)\s*[:=：]\s*)(?:bearer\s+)?[^\s,，;；]+/giu,'$1［已略］')
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/gu,'［邮箱已略］');
  return '`'+Array.from(safe.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu,' ').replace(/\s+/gu,' ').trim())
    .slice(0,cap).join('').replace(/`/gu,'｀').replace(/</gu,'＜').replace(/>/gu,'＞')+'`';
}
const names:Record<string,string>={codex:'Codex',dsh:'DSH',grokbot:'Grok Bot',antigravity:'Antigravity',claude:'Claude',steward:'O 总管'};
const displayDate=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function render(rows:readonly OpenLoopFolderRow[]){
  const seen=new Set<string>(),sections={verify:[] as string[],stalled:[] as string[]};
  const ordered=rows.slice().sort((a,b)=>(Date.parse(b.at??'')||0)-(Date.parse(a.at??'')||0)||a.id.localeCompare(b.id)||a.provider.localeCompare(b.provider)||a.title.localeCompare(b.title));
  for(const r of ordered){
    if(!(r.kind==='verify'||r.kind==='stalled')||!r.id)continue;
    const key=JSON.stringify([r.provider,r.title,r.id]);if(seen.has(key))continue;seen.add(key);
    const t=Date.parse(r.at??'');
    sections[r.kind].push('- '+cell(r.label||'需核对的任务',150)+'  \n  来源：'+cell(names[r.provider]??r.provider,32)+' · '+cell(r.title||'未命名会话',120)+' · '+(Number.isFinite(t)?displayDate.format(t):'时间未知')+(r.extent==='tail'?' · 仅核对可信末段':''));
  }
  const text=['# 未完成 · O 总管','','只列已授权、已核对且有执行证据的候选。未列出不等于已完成；扫描中、无法核对或尚未支持的会话不作判断。',
    '打开 O → 总管 → 未完成，查看各来源覆盖、回到原会话，或标记已验证。此文件由 O 自动同步；自己的笔记可放在同一目录的其他文件里。','',
    '## 待我验证（'+sections.verify.length+'）','',...(sections.verify.length?sections.verify:['暂无候选。']),'',
    '## 执行中断或有余项（'+sections.stalled.length+'）','',...(sections.stalled.length?sections.stalled:['暂无候选。']),''].join('\n');
  if(Buffer.byteLength(text)+256>limit)return refuse('候选清单过大；未覆盖旧索引。');
  return text;
}

/** Never searches the user's folder. Only reads a bounded managed file and
 * publishes by same-directory rename (or no-clobber link on first creation). */
export function syncOpenLoopFolder(desktop:string,rows:readonly OpenLoopFolderRow[],expectedIdentity?:string):{ok:boolean;message:string}{
  try{
    const {path,identity}=folder(desktop),pin=pins.get(path);
    if((expectedIdentity!==undefined&&expectedIdentity!==identity)||(expectedIdentity===undefined&&pin&&pin!==identity))
      return refuse('桌面「未完成」目录已被替换；请在 O 重新确认目录。');
    const assertDir=()=>{if(folder(desktop).identity!==identity)refuse('目标目录在同步时变化；已停止。');};
    const dest=join(path,OPEN_LOOP_FILENAME),body=render(rows),digest=hash(body),old=indexFile(dest,identity);
    assertDir();
    if(old?.body===digest){pins.set(path,identity);return {ok:true,message:'桌面未闭环索引已是最新。'};}
    const tmp=join(path,'.o-未闭环-'+randomUUID()+'.tmp');
    const fd=openSync(tmp,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600);
    const mine=stamp(fstatSync(fd,{bigint:true}));
    try{
      try{
        writeFileSync(fd,prefix+identity+' '+hash(mine)+' '+digest+' -->\n'+body,'utf8');fsyncSync(fd);
      }finally{closeSync(fd);}
      assertDir();const stage=stat(tmp);
      if(!stage.isFile()||stage.isSymbolicLink()||stage.nlink!==1n||stamp(stage)!==mine)return refuse('临时索引已变化，本次未覆盖。');
      if(old){
        const curr=indexFile(dest,identity);
        if(!curr||curr.stamp!==old.stamp)return refuse('索引已变化，本次未覆盖。');
        assertDir();renameSync(tmp,dest);
      }else{assertDir();linkSync(tmp,dest);}
      pins.set(path,identity);
      return {ok:true,message:'已同步到桌面「未完成」中的 '+OPEN_LOOP_FILENAME+'。'};
    }finally{
      // A changed path is not ours. Never remove a user's replacement.
      try{assertDir();const s=stat(tmp);if(s.isFile()&&!s.isSymbolicLink()&&stamp(s)===mine)unlinkSync(tmp);}catch{/* moved, locked or replaced */}
    }
  }catch(e){return {ok:false,message:e instanceof Refused?e.message:'未能安全写入桌面索引，请检查目录、文件占用或写入权限。'};}
}
