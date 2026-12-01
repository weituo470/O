import {closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {createHash} from 'node:crypto';
import type {Portfolio,PortfolioProject} from './steward-portfolio.mjs';

type Hint={source:string;text:string};
export type ProjectSourceReport={entries:{name:string;key:string;folderKey:string;hints:Hint[]}[];readFiles:number;skipped:number;present:boolean};
const fold=(s:string)=>process.platform==='win32'?s.toLowerCase():s;
function within(root:string,dir:string){const rel=relative(root,dir);return !!rel&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel);}
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
function read(path:string,max:number,all:boolean){
 if(fold(realpathSync(path))!==fold(resolve(path)))throw Error();
 const before=lstatSync(path,{bigint:true});
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||(all&&before.size>BigInt(max)))throw Error();
 const fd=openSync(path,'r');try{
  const after=fstatSync(fd,{bigint:true});
  if(after.dev!==before.dev||after.ino!==before.ino||after.nlink!==1n)throw Error();
  const buf=Buffer.alloc(Math.min(max,Number(after.size)));let n=0;
  while(n<buf.length){const k=readSync(fd,buf,n,buf.length-n,n);if(!k)break;n+=k;}
  return buf.subarray(0,n).toString('utf8').replace(/^\uFEFF/,'');
 }finally{closeSync(fd);}
}
function safeLine(v:unknown,limit=240){
 if(typeof v!=='string')return '';const t=v.trim();
 if(t.length<2||t.length>limit||/[\p{Cc}\p{Cf}<>`]|[a-z]:[\\/]|https?:|www\.|(?:密码|验证码|密钥|api.?key|secret|token\s*[:=]|BEGIN .*KEY)|[\w.+-]+@[\w.-]+\.|[a-z0-9=_-]{35,}/iu.test(t))return '';
 return t;
}
function summary(v:string){
 let block=false;
 for(const line of v.split(/\r?\n/)){
  if(/^\s*(?:```|~~~)/u.test(line)){block=!block;continue;}
  if(block||/^\s*(?:[|#!<>\[\]$]|[-*]\s*\[)/u.test(line))continue;
  const t=safeLine(line.replace(/\*\*/gu,'').replace(/^[-*]\s+/u,''));
  if(t.length>=12&&!/^(?:npm|pnpm|install|usage|license|copyright)\b/iu.test(t))return t;
 }
 return '';
}
// No recursive crawl; no commands, account files, dot folders or path obtained from a chat.
export function registeredSources(registry:string,bases:string[],focusName?:string):ProjectSourceReport{
 const out:ProjectSourceReport={entries:[],readFiles:0,skipped:0,present:false};let rows:unknown;
 try{rows=JSON.parse(read(registry,2*1024*1024,true)).projects;out.present=Array.isArray(rows);}catch{return out;}
 if(!Array.isArray(rows))return out;
 const seen=new Set<string>();
 for(const row of rows){
  const name=safeLine(row?.name,96);if(!name||typeof row.path!=='string'||!isAbsolute(row.path)){out.skipped++;continue;}
  const dir=resolve(row.path),key=hash(fold(dir)+'\0'+name);
  if(seen.has(key))continue;seen.add(key);
  const hints:Hint[]=[];
  // Retain identity counts for shared directories but don't visit unrelated project files in a scoped replay.
  if(focusName&&name.normalize('NFKC').trim().toLowerCase()!==focusName.normalize('NFKC').trim().toLowerCase()){
    out.entries.push({key,name,folderKey:'workspace:'+hash(fold(dir)),hints});continue;
  }
  for(const [f,desc] of [['role','角色'],['status','登记状态'],['lastTask','上次任务']] as const){const t=safeLine(row[f]);if(t)hints.push({source:'项目登记 · '+desc,text:t});}
  if(bases.some(base=>within(resolve(base),dir)&&!relative(resolve(base),dir).split(/[\\/]/u).some(x=>x.startsWith('.')||/^(?:AppData|node_modules)$/iu.test(x)))){
    for(const file of ['README.md','STATUS.md']){
      try{const txt=read(join(dir,file),48*1024,false);out.readFiles++;const t=summary(txt);if(t)hints.push({source:file,text:t});}
      catch{out.skipped++;}
    }
  }
  out.entries.push({key,name,folderKey:'workspace:'+hash(fold(dir)),hints});
 }
 return out;
}
export function addRegistered(map:Portfolio,report:ProjectSourceReport){
 const entries=[...new Map(report.entries.map(e=>[e.key,e])).values()];
 const counts=new Map<string,number>();
 for(const e of entries)counts.set(e.folderKey,(counts.get(e.folderKey)??0)+1);
 const byId=new Map(map.projects.map(p=>[p.id,p]));
 for(const e of entries){
  // A registered entry has its own identity. A shared directory only attests to the
  // directory's conversations, not to any specific project inside that directory.
  const shared=counts.get(e.folderKey)!>1;
  const existing=(!shared?byId.get(e.folderKey):undefined)??byId.get('registry:'+e.key);
  const hints=shared?e.hints.map(h=>/^(?:README|STATUS)\.md$/u.test(h.source)?{...h,source:'共享目录 '+h.source+' · 归属未确认'}:h):e.hints;
  if(existing){existing.kind='registered';existing.localEvidence=hints;existing.name=e.name;continue;}
  const p:PortfolioProject={id:'registry:'+e.key,name:e.name,kind:'registered',tracks:[],sessions:0,providers:[],intent:'',progress:'',facts:[],localEvidence:hints};
  map.projects.push(p);
  byId.set(p.id,p);
 }
 return map;
}
