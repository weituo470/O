import { open, opendir, lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { SourceConfig } from './sources/contracts.mjs';

// Explicit, one-shot local import only; not a scan worker, projection, or background job.
type Evidence = { text:string; nativeId:string; title?:string };
const UUID='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const rollout=new RegExp('^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-('+UUID+')(?:_'+UUID+')?\\.jsonl$','i');
const headerBytes=256*1024, tailBytes=256*1024, maxSessions=16, maxRecords=80;
const SQL=`FROM session_directory s JOIN index_source p ON s.origin=p.provider AND s.configured_profile=p.configured_profile
 AND s.profile=p.active_profile AND p.enabled=1 AND p.status IN ('ready','partial') AND s.last_seen=p.last_scan
 WHERE s.origin='codex' AND s.configured_profile=? AND s.profile=? AND s.archived=0 AND s.compressed=0 AND s.visibility='local-log'`;
const fold=(s:string)=>process.platform==='win32'?s.toLowerCase():s;
function samePath(a:string,b:string){return fold(resolve(a))===fold(resolve(b));}
async function safe(root:string,path:string,dir:boolean){
  const rel=relative(root,path);
  if(isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep)||!samePath(await realpath(path),path))throw Error('scope');
  const st=await lstat(path,{bigint:true});
  if(st.isSymbolicLink()||!(dir?st.isDirectory():st.isFile()&&st.nlink===1n))throw Error('type');
  return st;
}
// Fail closed on common wrappers (including pasted roles/quotes), secrets, long
// opaque identifiers and machine paths. The importer intentionally misses prose
// rather than trying to reconstruct the author's intent from formatted documents.
function clean(value:unknown,max:number){
  if(typeof value!=='string'||value.length>max)return;
  const text=value.trim();
  if(!text||/[\p{Cc}\p{Cf}]/u.test(text)||/[<>{}`“”"「」『』]/u.test(text)
    ||/(?:https?:\/\/|[a-z]:[\\/]|\\\\|\/(?:home|users|mnt|tmp|etc)\/|www\.|password|passwd|secret|token\s*[:=：]|api[ _-]?key|private[ _-]?key|bearer\s|cookie|session[ _-]?id|验证码|密码|密钥|口令|令牌|身份证|手机号|卡号|邮箱|\w+@\w+\.|[\w+/=-]{24,}|\d[\d\s-]{7,}\d|(?:sk|gh[pousr]|pat)[-_][a-z0-9]{6,})/iu.test(text)
    ||/(?:引述|引用|摘录|原文|转述|转发|他说|她说|对方说|助手说|示例|举例|例如|聊天记录|(?:user|assistant|developer|system|用户|系统|助手)\s*[:：])/iu.test(text))return;
  return text;
}

function localLines(first:Buffer,last:Buffer,id:string,whole:boolean,quota:number){
  const head=first.toString('utf8').split('\n');
  if(!whole)head.pop(); // Do not trust partial lines at either slice boundary.
  let meta;
  try{meta=JSON.parse(head.shift()??'');}catch{return null;}
  const p=meta?.payload;
  if(meta.type!=='session_meta'||p?.id?.toLowerCase?.()!==id||
    !['cli','vscode','appServer','app_server'].includes(p.source)||p.agent_role||p.agent_nickname||p.forked_from_id)return null;
  const lines=[...head,...(last.length?last.toString('utf8').split('\n').slice(1):[])];
  const found=new Set<string>();
  for(const l of lines){
    if(l.length>8200||!l.includes('user_message'))continue;
    let r;
    try{r=JSON.parse(l);}catch{continue;}
    // A response_item with role=user may hold injected context. Only accept the
    // native user submission event, with no images or embedded attachment markup.
    if(r?.type!=='event_msg'||r.payload?.type!=='user_message')continue;
    const m=r.payload;
    if(['images','local_images','text_elements'].some(key=>m[key]!=null&&(!Array.isArray(m[key])||m[key].length)))continue;
    const t=clean(m.message,700);
    // "继续", "好的", etc. can dominate a long coding session. Give the local
    // review budget to descriptive statements, not acknowledgments/questions.
    if(t && t.length>=5 && !/[?？]$/u.test(t)){found.delete(t);found.add(t);}
  }
  const all=[...found], likely=all.filter(t=>/偏好|喜欢|习惯|看重|我是|从事|目标|动机|目的|为了|短期|长期|进展|已完成|打算/u.test(t));
  const chosen=new Set(likely.slice(-quota));
  for(let i=all.length-1;i>=0&&chosen.size<quota;i--)chosen.add(all[i]);
  return all.filter(t=>chosen.has(t));
}

export async function collectEvidence(db:DatabaseSync,sources:()=>readonly SourceConfig[],offset=0):Promise<{records:Evidence[];summary:string;nextOffset:number}>{
  const src=sources().find(s=>s.provider==='codex');
  const empty=(summary:string)=>({records:[],summary,nextOffset:0});
  if(!src||!isAbsolute(src.root))return empty('未启用 Codex 来源，本次没有读取会话。DSH 和 Grok Bot 正文暂不支持。');
  const root=resolve(src.root);
  const authorized=()=>sources().some(s=>s.provider==='codex'&&s.profile===src.profile&&samePath(s.root,root));
  const total=Number(db.prepare('SELECT count(*) AS n '+SQL).get(src.profile,src.profile)?.n??0);
  let at=Number.isSafeInteger(offset)&&offset>=0&&offset<total?offset:0;
  const current=db.prepare('SELECT s.native_id,s.title '+SQL+' ORDER BY s.updated_at DESC,s.native_id LIMIT ? OFFSET ?');
  const getPage=(n:number)=>new Map(current.all(src.profile,src.profile,maxSessions,n).map(r=>[String(r.native_id),clean(r.title,100)] as const));
  let visible=getPage(at);
  if(at&&!visible.size){at=0;visible=getPage(at);} // A concurrently shortened index may have removed an entire page.
  if(!visible.size)return empty('当前没有可学习的已索引 Codex 会话（不含归档、压缩或失效记录）。DSH 和 Grok Bot 正文暂不支持。');
  const quota=Math.min(10,Math.floor(maxRecords/visible.size));
  const check=db.prepare('SELECT 1 '+SQL+' AND s.native_id=?');
  const allowed=(id:string)=>authorized()&&!!check.get(src.profile,src.profile,id);
  let records:Evidence[]=[], entries=0;
  const done=new Set<string>(), attempted=new Set<string>(), visited=new Set<string>();
  const start=Date.now();
  const stop=()=>entries>=4096||attempted.size>=24||Date.now()-start>3500||done.size===visible.size||records.length>=maxRecords;
  async function read(path:string,id:string){
    if(stop()||attempted.has(path)||done.has(id)||!visible.has(id)||!allowed(id))return;
    attempted.add(path);
    try{
      const before=await safe(root,path,false);
      const handle=await open(path,'r');
      try{
        const st=await handle.stat({bigint:true});
        if(!st.isFile()||st.nlink!==1n||st.dev!==before.dev||st.ino!==before.ino||!allowed(id))return;
        const size=Number(st.size);
        async function slice(offset:number,count:number){
          const data=Buffer.alloc(count);
          const {bytesRead}=await handle.read(data,0,count,offset);
          return data.subarray(0,bytesRead);
        }
        const whole=size<=headerBytes+tailBytes;
        const first=await slice(0,whole?size:headerBytes);
        const tail=whole?Buffer.alloc(0):await slice(size-tailBytes,tailBytes);
        const after=await safe(root,path,false);
        if(after.dev!==st.dev||after.ino!==st.ino||after.size!==st.size||after.ctimeNs!==st.ctimeNs||!allowed(id))return;
        const snippets=localLines(first,tail,id,whole,quota);
        if(!snippets)return;
        done.add(id);
        for(const text of snippets){
          if(records.length>=maxRecords)break;
          records.push({nativeId:id,text,...(visible.get(id)?{title:visible.get(id)}:{})});
        }
      }finally{await handle.close();}
    }catch{/* A rotated log or removed/junction path is a normal skipped entry. */}
  }
  async function walk(path:string,depth:number){
    if(stop()||!authorized()||visited.has(path))return;
    visited.add(path);
    try{
      await safe(root,path,true);
      const dir=await opendir(path);
      const children:string[]=[];
      for await (const e of dir){
        if(stop()||(entries%64===0&&!authorized()))break;
        entries++;
        if(e.isSymbolicLink())continue;
        const child=join(path,e.name);
        if(e.isFile()){
          const id=rollout.exec(e.name)?.[1]?.toLowerCase();
          if(id)await read(child,id);
        }else if(e.isDirectory()&&depth<3&&(depth===0?/^\d{4}$/:/^\d{2}$/).test(e.name))children.push(child);
      }
      for(const c of children.sort().reverse()){if(stop())break;await walk(c,depth+1);}
    }catch{/* Never follow links, fallback outside the configured root, or return path details. */}
  }
  const sessions=join(root,'sessions');
  // An interactive v7 thread's date is a filename-discovery hint only, never proof
  // that we may read a file. Try tracked days first before the bounded directory walk.
  for(const id of visible.keys()){
    if(stop())break;
    if(id[14]!=='7'||!new RegExp('^'+UUID+'$','i').test(id))continue;
    const date=new Date(parseInt(id.slice(0,13).replace('-',''),16));
    for(const day of [date.toISOString().slice(0,10),[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-')])
      if(/^\d{4}-\d\d-\d\d$/.test(day))await walk(join(sessions,...day.split('-')),3);
  }
  await walk(sessions,0);
  if(!authorized())return empty('来源权限已改变，本次结果已丢弃。');
  const final=new Set([...visible.keys()].filter(allowed));
  records=records.filter(r=>final.has(r.nativeId));
  const usable=[...done].filter(id=>final.has(id)).length;
  const nextOffset=at+visible.size<total?at+visible.size:0;
  return {records,nextOffset,summary:`按最近活动抽样可见 Codex 会话第 ${at+1}–${at+visible.size} 条（本轮共 ${total} 条），核对 ${usable} 条，筛出 ${records.length} 条用户短句。下次${nextOffset?'从第 '+(nextOffset+1)+' 条继续':'从头开始'}；活动顺序变化时批次可能重叠。仅检查普通日志首尾，不含归档、压缩、代理输出或整段附件；DSH 和 Grok Bot 正文暂不支持。`};
}
