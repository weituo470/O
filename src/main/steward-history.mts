import {open,lstat,realpath,readdir} from 'node:fs/promises';
import {relative,resolve,isAbsolute,join,sep,basename,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {decodeZstdFrames} from './sources/zstd.mjs';
import {readZstdWindow} from './steward-zstd-reader.mjs';
import {activeGrokProfile} from './sources/grokbot.mjs';
import type {Provider,SourceConfig} from './sources/contracts.mjs';

export type HistorySession={provider:Provider;profile:string;nativeId:string;archived?:boolean;withTurns?:boolean};
type File={path:string;key:string;version:number;mtime:number;size?:number;stamp:string;profile?:string};
export type HistoryTurn={text:string;ord:number|null;at:number|null};
type Result={texts:string[];turns?:HistoryTurn[];cursor:string;done:boolean;partial?:boolean;error?:string;excluded?:boolean};
type Projection={raw:HistoryTurn[];base:number|null;partial:boolean;excluded?:boolean};
type View={key:string;rows:HistoryTurn[];partial:boolean;error?:string;excluded?:boolean};
export type HistoryInventory={source:SourceConfig;files:Map<string,File[]>;issues:Set<string>;witness?:Map<string,Set<string>>;header?:{key:string;stub:Buffer;end:number};cache?:View};
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const norm=(s:string)=>process.platform==='win32'?resolve(s).toLowerCase():resolve(s);
const uuid='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const rollout=new RegExp('^(rollout-\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d)-('+uuid+')(?:_('+uuid+'))?\\.jsonl(?:\\.zstd?)?$','i');
const MiB=1024**2;
const abort=()=>new Error('来源授权、账户或可见范围发生变化');
const need=(check:()=>boolean)=>{if(!check())throw abort();};
const fingerprint=(s:{dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint})=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
async function inspect(root:string,path:string,dir:boolean){
 const rel=relative(root,path);if(!isAbsolute(root)||isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep)||norm(await realpath(path))!==norm(path))throw Error('路径受限');
 const st=await lstat(path,{bigint:true});
 if(st.isSymbolicLink()||!(dir?st.isDirectory():st.isFile()&&st.nlink===1n))throw Error('不支持链接或非普通文件');
 return st;
}
function grokKey(name:string){
 if(!/^[a-z2-7]+\.blob$/i.test(name))return null;
 let v=0,n=0;const bytes:number[]=[];
 for(const c of name.toLowerCase().slice(0,-5)){v=v<<5|'abcdefghijklmnopqrstuvwxyz234567'.indexOf(c);n+=5;if(n>=8){n-=8;bytes.push(v>>n&255);}}
 if(n>=5||(n&&(v&((1<<n)-1))))return null;
 const m=/^sand\.client\.slice\.account\.([^.]+)\.transcript\.replicas\.([\w-]{1,180})$/u.exec(Buffer.from(bytes).toString('utf8'));
 if(m)try{return {slot:decodeURIComponent(m[1]),id:m[2]};}catch{}
 return null;
}
/** Names and stat only: no transcript content is read at inventory time. */
export async function prepareHistorySource(source:SourceConfig,check:()=>boolean,visible?:(s:HistorySession)=>boolean,selected?:(s:HistorySession)=>boolean):Promise<HistoryInventory>{
 const inv:HistoryInventory={source,files:new Map(),issues:new Set()};
 const {provider,root}=source;
 const walk=async(dir:string,depth:number)=>{
   need(check);
   let entries;
   try{await inspect(root,dir,true);entries=await readdir(dir,{withFileTypes:true});}catch{inv.issues.add('目录缺失或不可读取');return;}
   for(const ent of entries){
     need(check); const p=join(dir,ent.name);
     if(ent.isSymbolicLink()){inv.issues.add('跳过链接');continue;}
     if(ent.isDirectory()){if(provider!=='grokbot'&&depth<4)await walk(p,depth+1);continue;}
     if(!ent.isFile())continue;
     let id:string|undefined,key=ent.name,version=0,prof:string|undefined;
     if(provider==='codex'){const m=rollout.exec(ent.name);if(!m)continue;id=m[2].toLowerCase();key=m[1]+(m[3]?'_'+m[3]:'');version=m[3]?1:0;}
     if(provider==='dsh'){const m=/^session(?:\.v(\d+))?\.jsonl(?:\.zstd?)?$/i.exec(ent.name);if(!m)continue;version=Number(m[1]??0);if(version>4){inv.issues.add('未支持的 DSH 版本');continue;}
       id=basename(dirname(p)).replace(/^session-/,'');if(!/^[\w-]{1,160}$/.test(id))continue;key='dsh-current';}
     if(provider==='grokbot'){if(ent.name.endsWith('.kblob'))inv.issues.add('未知哈希副本未读取');const k=grokKey(ent.name);if(!k)continue;
       prof=source.profile+':'+hash(source.profile+'\0'+k.slot).slice(0,32);id=k.id;key='grok-current:'+prof;}
     if(!id||selected&&!selected({provider,profile:prof??source.profile,nativeId:id}))continue;
     try{const st=await inspect(root,p,false);const f={path:p,key,version,mtime:Number(st.mtimeMs),size:Number(st.size),stamp:fingerprint(st),profile:prof};
       const arr=inv.files.get(id)??[];const ix=arr.findIndex(x=>x.key===key);
       if(ix<0)arr.push(f);else if(version>arr[ix].version||(version===arr[ix].version&&f.mtime>arr[ix].mtime))arr[ix]=f;
       inv.files.set(id,arr);
     }catch{inv.issues.add('有不可读取文件');}
   }
 };
 await inspect(root,root,true);need(check);
 if(provider==='grokbot')await walk(join(root,'sand-client-persistence'),0);
 else {await walk(join(root,'sessions'),0);if(provider==='codex')await walk(join(root,'archived_sessions'),0);}
 if(provider==='codex'&&visible){
   // Digest-only, same-session corroboration for old CLI records lacking provenance. Never use a cross-session text hit.
   try{const path=join(root,'history.jsonl');const st=await inspect(root,path,false);need(check);
     if(st.size>16*MiB)throw Error('超限');
     const bin=await readFileScoped(source,{path,key:'',version:0,stamp:fingerprint(st),mtime:Number(st.mtimeMs)},check);
     const byId=new Map<string,Set<string>>();
     for(const l of bin.toString('utf8').split('\n')){let v;try{v=JSON.parse(l);}catch{continue;}
       const id=v?.session_id;if(typeof id!=='string'||!inv.files.has(id)||typeof v.text!=='string'||v.text.length>64000||!visible({provider,profile:source.profile,nativeId:id}))continue;
       const set=byId.get(id)??new Set();set.add(hash(v.text));byId.set(id,set);
     }
     need(check);inv.witness=byId;
   }catch{inv.issues.add('历史输入旁证不可用');}
 }
 return inv;
}
export function safeHistoryUserLines(value:unknown):string[]{
 if(typeof value!=='string'||value.length>64*1024)return [];
 // Drop the whole submission if it embeds context, a document, an attachment, code, or recognisable credentials.
 if(/\d[\d -]{7,}\d/u.test(value.replace(/\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/gu,' ')))return [];
 if(/[<>{}`]|(?:^|\n)\s*(?:>|#|[-*] )|(?:^|\n)\s*(?:system|assistant|developer|tool|user|用户|助手|工具)\s*[:：]|(?:https?:\/\/|[a-z]:[\\/]|\\\\|\/home\/|\/Users\/|api[ _-]?key|password|passwd|-----BEGIN|private[ _-]?key|secret\s*[:=：]|(?:token|cookie|authorization|session[ _-]?id)\s*[:=：]|口令|密码|验证码|密钥|令牌|身份证|手机号|银行卡|私钥|bearer\s|sk-[a-z0-9]{6,}|gh[pousr]_|github_pat_|\w+@\w+\.|\b[\da-z_+=/-]{32,}\b)/iu.test(value))return [];
 return value.split(/\n+/u).map(x=>x.trim()).filter(x=>!!x&&x.length<=4000&&!/[\p{Cc}\p{Cf}]/u.test(x)&&!/(?:以下是|引述|引用|转述|转发|摘录|\[渠道[：:]|\[语音\]|他(?:说|要求)|她(?:说|要求)|“|”|「|」|…聊天记录)/u.test(x));
}
const safeText=safeHistoryUserLines;
function bodyOnly(input:string){
 const s=input.trim();
 // Only recognised, anchored client wrappers. Never treat text in the attachment declaration as a user utterance.
 if(/^# (?:Files mentioned by the user:|Context from my IDE setup:)/u.test(s)){
   const m=[...s.matchAll(/^## My request(?: for Codex)?:[ \t]*\r?$/gmu)];if(m.length!==1)return '';
   return s.slice(m[0].index!+m[0][0].length).split(/(?:^|\n)[ \t]*<image(?:\s|>)/iu)[0].trim();
 }
 return s.replace(/(?:^|\n)[ \t]*<image\s+name=[^\n]{0,2000}>[\s\S]*$/iu,'').trim();
}
function projectFile(input:Uint8Array,id:string,provider:Provider,compressed:boolean,witness?:Set<string>):Projection{
 const result:Projection={raw:[],partial:false,base:null};let bytes=Buffer.from(input.buffer,input.byteOffset,input.byteLength);
 if(compressed){const decoded=decodeZstdFrames(bytes,128*MiB);bytes=decoded.bytes;result.partial=decoded.partial;}
 let textBudget=0;
 const push=(v:unknown,ord:unknown,stamp:unknown)=>{
   const n=typeof stamp==='number'?stamp:typeof stamp==='string'&&/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/iu.test(stamp)?Date.parse(stamp):NaN;
   const at=Number.isSafeInteger(n)&&n>=946684800000&&n<=8640000000000000?n:null;
   for(const text of safeText(v)){textBudget+=text.length;if(textBudget>4*MiB||result.raw.length>=100_000){result.partial=true;return;}
     result.raw.push({text,ord:typeof ord==='number'&&Number.isSafeInteger(ord)?ord:null,at});}
 };
 if(provider==='grokbot'){const env=JSON.parse(bytes.toString('utf8'));if(env?.schemaVersion!==1||!Array.isArray(env.value?.entries))throw Error('未知 Grok 缓存格式');
   const v=env.value;result.partial=Number(v.precedingTimestampMs)>0;
   for(const e of v.entries){if(e?.kind==='message'&&e.role==='user'&&e.fromAgent==null&&e.toAgent==null&&!e.file_name&&!e.isStreaming)push(e.content,null,e.timestampMs);}
   return result;
 }
 let first=true,seeded=false;const eventProof=new Set<string>(),unknown=new Set<string>();
 for(let start=0;start<bytes.length;){
   let end=bytes.indexOf(10,start);if(end<0)end=bytes.length;const line=bytes.subarray(start,end);start=end+1;
   if(!line.length)continue;if(line.length>8*MiB){if(first)throw Error('日志头超过安全大小');if(provider==='codex'&&line.includes('thread_rolled_back'))throw Error('超长行无法验证会话回滚边界');result.partial=true;continue;}
   let r;try{r=JSON.parse(line.toString('utf8'));}catch{if(first)throw Error('日志头损坏');result.partial=true;continue;}
   if(first){first=false;
     if(provider==='codex'){const p=r?.payload;if(r?.type!=='session_meta'||p?.id?.toLowerCase?.()!==id)throw Error('Codex 原生日志头与索引不符');
       if(!['cli','vscode','appServer','app_server'].includes(p.source)||p.agent_role||p.agent_nickname||p.forked_from_id||p.parent_thread_id){result.excluded=true;return result;}
       result.base=Number.isSafeInteger(p.history_base?.end_ordinal_exclusive)?p.history_base.end_ordinal_exclusive:null;
     }else{if(r?.type==='subagent/descriptor'||Number(r?.delegationDepth)>0){result.excluded=true;return result;}
       if(r?.type!=='session'||String(r.id??id).replace(/^session-/,'')!==id||(r.version!=null&&(!Number.isInteger(r.version)||r.version<0||r.version>4)))throw Error('DSH 日志头与索引不符或版本未知');
       seeded=r.isSeeded===true;
     }continue;
   }
   if(provider==='codex'&&r?.type==='event_msg'&&r.payload?.type==='thread_rolled_back')throw Error('未支持的回滚边界');
   if(provider==='dsh'){if(r?.type==='session/end-seed'){seeded=false;continue;}if(seeded||r?.type!=='user/message')continue;
     const d=r.data;if(!d||d.role!=null&&d.role!=='user'||d.source!=null&&d.source.kind!=='user')continue;
     if(Array.isArray(d.content)&&d.content.every((p:any)=>p?.type==='text'&&typeof p.text==='string'))push(d.content.map((p:any)=>p.text).join('\n'),r.seq,r.time);
   }else if(r?.type==='event_msg'&&r.payload?.type==='user_message'){
     const p=r.payload;if(typeof p.message==='string')eventProof.add(hash(p.message));
     if(typeof p.message==='string'&&(p.text_elements==null||(Array.isArray(p.text_elements)&&!p.text_elements.length)))push(bodyOnly(p.message),r.ordinal,r.timestamp);
   }else if(r?.type==='response_item'&&r.payload?.type==='message'&&r.payload.role==='user'){
     const p=r.payload,prov=p.internal_chat_message_metadata_passthrough?.content_item_metadata;
     if(!Array.isArray(p.content))continue;
     if(Array.isArray(prov)&&prov.length===p.content.length){
       for(let j=0;j<p.content.length;j++){
         const part=p.content[j];
         if(prov[j]?.provenance?.type==='user'&&part?.type==='input_text'&&typeof part.text==='string')push(bodyOnly(part.text),r.ordinal,r.timestamp);
       }
     }else if(prov==null && p.content.length===1&&p.content[0]?.type==='input_text'&&typeof p.content[0].text==='string'){
       const raw=p.content[0].text;
       if(witness?.has(hash(raw)))push(bodyOnly(raw),r.ordinal,r.timestamp);
       else if(safeText(bodyOnly(raw)).length)unknown.add(hash(raw));
     }else if(p.content.some((part:any)=>part?.type==='input_text'&&typeof part.text==='string'&&safeText(bodyOnly(part.text)).length)){result.partial=true;}
   }
 }
 if(first)throw Error('日志没有可验证的头');if(seeded||[...unknown].some(h=>!eventProof.has(h)))result.partial=true;
 return result;
}
// Each decode is bounded and off the UI thread, including concatenated Zstd frames.
// The worker receives bytes only, never paths, credentials, search APIs or an open DB.
if(!isMainThread&&workerData?.task==='ALL_HISTORY_PROJECT'){
 parentPort!.on('message',({bytes,id,provider,z,witness})=>{
   try{parentPort!.postMessage({value:projectFile(bytes,id,provider,z,witness)});}catch(e){const m=e instanceof Error?e.message:'';parentPort!.postMessage({failed:true,rollback:m.includes('回滚')});}
 });
}
let idle:Worker|undefined,retire:ReturnType<typeof setTimeout>|undefined;
function project(bytes:Buffer,id:string,provider:Provider,z:boolean,witness?:Set<string>):Promise<Projection>{
 const w=idle??new Worker(new URL(import.meta.url),{execArgv:[],workerData:{task:'ALL_HISTORY_PROJECT'},resourceLimits:{maxOldGenerationSizeMb:256}});
 idle=undefined;clearTimeout(retire);w.ref();
 return new Promise((res,rej)=>{
   let finished=false;
   const fail=()=>end(false,()=>rej(Error('后台解析失败')));
   const arrived=(r:{failed?:boolean;rollback?:boolean;value:Projection})=>end(true,()=>r.failed?rej(Error(r.rollback?'未支持的会话回滚边界':'不支持的格式或文件损坏')):res(r.value));
   const timeout=setTimeout(()=>end(false,()=>rej(Error('解析超时'))),25_000);
   function end(healthy:boolean,fn:()=>void){
     if(finished)return;finished=true;clearTimeout(timeout);w.off('error',fail);w.off('exit',fail);w.off('message',arrived);
     if(!healthy||idle){void w.terminate().catch(()=>{});}else{
       idle=w;w.unref();retire=setTimeout(()=>{if(idle===w){idle=undefined;void w.terminate().catch(()=>{});}},1500);retire.unref();
     }
     fn();
   }
   w.once('error',fail);w.once('exit',fail);w.once('message',arrived);
   // Final windows may be a short pooled Buffer.concat; never transfer a pooled slab.
   try{const input=bytes.byteOffset===0&&bytes.length===bytes.buffer.byteLength&&bytes.length>=8192?new Uint8Array(bytes.buffer as ArrayBuffer):Uint8Array.from(bytes);
     w.postMessage({bytes:input,id,provider,z,witness},[input.buffer]);}catch{fail();}
 });
}
export async function readFileScoped(src:SourceConfig,file:File,check:()=>boolean){
 need(check);const before=await inspect(src.root,file.path,false);if(fingerprint(before)!==file.stamp)throw Error('会话内容刚变化，请重新索引');
 const fd=await open(file.path,'r');try{const st=await fd.stat({bigint:true});
   if(fingerprint(st)!==file.stamp||st.nlink!==1n)throw Error('会话文件已改变');
   const limit=src.provider==='grokbot'?8*MiB:64*MiB;
   if(st.size>limit)throw Error('单文件超过安全读取上限');
   const bytes=Buffer.alloc(Number(st.size));for(let offset=0;offset<bytes.length;){need(check);
     const {bytesRead}=await fd.read(bytes,offset,Math.min(MiB,bytes.length-offset),offset);if(!bytesRead)throw Error('读取时文件已变化');offset+=bytesRead;}
   if(fingerprint(await inspect(src.root,file.path,false))!==file.stamp)throw Error('读取时文件已变化');need(check);return bytes;
 }finally{await fd.close();}
}
type Anchor={p:number;b:number};
const blockBytes=512*1024;
function uniqueRows(rows:HistoryTurn[],withTurns?:boolean){
 const seen=new Set<string>();return rows.filter(r=>{const k=withTurns?JSON.stringify([r.at,r.ord,r.text]):r.text;if(seen.has(k))return false;seen.add(k);return true;});
}
/** Large files: durable offsets contain only compressed/plain byte offsets, row offset and stage (no plaintext).
 * Check every whole record for history rollback BEFORE any suggestions are released. */
async function streamLarge(inv:HistoryInventory,session:HistorySession,f:File,key:string,cursor:string,allowed:()=>boolean):Promise<Result>{
 const fd=await open(f.path,'r'),z=/\.zstd?$/i.test(f.path),provider=inv.source.provider;
 try{
   need(allowed);const st=await fd.stat({bigint:true});if(fingerprint(st)!==f.stamp||st.nlink!==1n||fingerprint(await inspect(inv.source.root,f.path,false))!==f.stamp)throw Error('文件已变化');
   const size=Number(st.size);
   async function read(at:number,limit:number){
     const n=Math.min(limit,size-at);if(n<=0)return Buffer.alloc(0);need(allowed);
     const buf=Buffer.alloc(n);let got=0;
     while(got<n){const r=await fd.read(buf,got,Math.min(MiB,n-got),at+got);need(allowed);if(!r.bytesRead)throw Error('文件内容已变化');got+=r.bytesRead;}return buf;
   }
   async function region(a:Anchor){const b=await read(a.p,blockBytes);return {bytes:b,next:a.p+b.length};}
   async function window(a:Anchor,dropping:boolean){
     if(z)return readZstdWindow(fd,size,a,dropping,allowed,f.stamp,{key});
     const segs:{a:Anchor;len:number;next:number}[]=[],bufs:Buffer[]=[];let pos=a,len=0;
     const stop=()=>pos.p>=size||len>8*MiB;
     for(;;){const s=await region(pos);segs.push({a:pos,len:s.bytes.length,next:s.next});bufs.push(s.bytes);len+=s.bytes.length;pos={p:s.next,b:0};
       if(stop()||s.bytes.includes(10)&&len>=blockBytes)break;}
     const buf=bufs.length===1?bufs[0]:Buffer.concat(bufs,len);
     const last=buf.lastIndexOf(10);let n=pos.p>=size?buf.length:last>=0?last+1:buf.length;
     let begin=0,skip=false,loss=false;
     if(dropping){const nl=buf.indexOf(10);if(nl<0){begin=n;skip=true;}else begin=nl+1;}
     if(last<0&&pos.p<size){begin=n;skip=true;loss=true;}
     let left=n,after=pos;
     for(const seg of segs){if(left<seg.len){after={p:seg.a.p+left,b:0};break;}left-=seg.len;}
     return {body:buf.subarray(begin,n),after,skip,loss};
   }
   let initial:Awaited<ReturnType<typeof window>>|undefined;
   if(inv.header?.key!==key){
     need(allowed);initial=await window({p:0,b:0},false);
     const nl=initial.body.indexOf(10),first=initial.body.subarray(0,nl<0?initial.body.length:nl);
     if(!first.length||first.length>8*MiB)throw Error('日志头过长或不完整');
     const h=JSON.parse(first.toString('utf8')),p=h?.payload??{};
     const stub=provider==='codex'?{type:h?.type,payload:{id:p.id,source:p.source,agent_role:p.agent_role,agent_nickname:p.agent_nickname,forked_from_id:p.forked_from_id,parent_thread_id:p.parent_thread_id}}:
       {type:h?.type,id:h?.id,version:h?.version,delegationDepth:h?.delegationDepth,isSeeded:h?.isSeeded};
     const hb=Buffer.from(JSON.stringify(stub)+'\n'),checked=projectFile(hb,session.nativeId,provider,false);
     if(checked.excluded)return {texts:[],done:true,partial:true,excluded:true,error:'非本人会话（代理、派生或自动运行）',cursor:''};
     if(h.isSeeded===true)throw Error('超大派生会话的种子边界未验证');
     // Store only the validated format/identity, never the actual system instructions in the header.
     inv.header={key,stub:hb,end:nl<0?initial.body.length:nl+1};
   }
   const {stub:hb,end:headerEnd}=inv.header;
   const m=/^L:([a-f0-9]{64}):(v|r):(\d+):(\d+):([01]):(\d+)$/.exec(cursor);
   const valid=m&&m[1]===key;
   const stage=valid?m[2]:'v',a:Anchor={p:valid?Number(m[3]):0,b:valid?Number(m[4]):0};
   const offset=valid?Number(m[6]):0,drop=!!valid&&m[5]==='1';
   const cur=(stage:string,a:Anchor,skip:boolean,idx=0)=>'L:'+key+':'+stage+':'+a.p+':'+a.b+':'+Number(skip)+':'+idx;
   const part=!a.p&&!a.b&&!drop&&initial?initial:await window(a,drop),last=part.after.p>=size;
   const unchanged=async()=>{need(allowed);if(fingerprint(await inspect(inv.source.root,f.path,false))!==f.stamp)throw Error('学习期间文件发生变化');need(allowed);};
   const body=a.p===0&&a.b===0?part.body.subarray(headerEnd):part.body;
   if(stage==='v'){
     if(part.loss&&provider==='codex')throw Error('超长行无法验证会话回滚边界');
     if(body.includes('thread_rolled_back')&&body.toString('utf8').split('\n').some(l=>{if(!l.includes('thread_rolled_back'))return false;try{const r=JSON.parse(l);return r?.type==='event_msg'&&r.payload?.type==='thread_rolled_back';}catch{return true;}}))throw Error('日志包含未经还原的回滚段');
     await unchanged();return {texts:[],done:false,partial:part.loss,cursor:last?cur('r',{p:0,b:0},false):cur('v',part.after,part.skip)};
   }
   const rp=await project(Buffer.concat([hb,body]),session.nativeId,provider,false,inv.witness?.get(session.nativeId));
   await unchanged();const all=uniqueRows(rp.raw,session.withTurns),turns=all.slice(offset,offset+80),texts=turns.map(r=>r.text),more=offset+texts.length<all.length;
   const done=!more&&last;
   return {texts,...(session.withTurns?{turns}:{}),done,partial:rp.partial||part.loss,cursor:done?'':more?cur('r',a,drop,offset+texts.length):cur('r',part.after,part.skip)};
 }finally{await fd.close();}
}
export async function readHistorySlice(inv:HistoryInventory,session:HistorySession,cursor:string,check:()=>boolean):Promise<Result>{
 const failed=(error:string,partial=false):Result=>({texts:[],done:true,partial,cursor:'',error});
 const src=inv.source,id=session.nativeId;
 const allowed=()=>check()&&src.provider===session.provider&&(src.provider==='grokbot'?activeGrokProfile(src,session.profile):src.profile===session.profile);
 try{
   need(allowed);
   const files=(inv.files.get(id)??[]).filter(f=>src.provider!=='grokbot'||f.profile===session.profile)
     .sort((a,b)=>a.version-b.version||a.mtime-b.mtime||a.key.localeCompare(b.key));
   if(!files.length)return failed('索引可见，但未找到匹配的本机文件');
   const key=hash(JSON.stringify([session.withTurns?'history-turns-v1':'native-zstd-v2',src.provider,src.root,session.profile,id,files.map(f=>f.stamp)]));
   if(src.provider!=='grokbot'&&(cursor.startsWith('L:')||files.some(f=>(f.size??0)>64*MiB))){
     if(files.length!==1)return failed('超大分页会话的回滚合并超过安全预算',true);
     return await streamLarge(inv,session,files[0],key,cursor,allowed);
   }
   const mat=/^([0-9a-f]{64}):(\d+)$/.exec(cursor);
   const offset=mat&&mat[1]===key?Number(mat[2]):0;
   if(inv.cache?.key!==key){delete inv.cache;let lines:Projection['raw']=[],partial=false;let error='';
     for(const f of files){
       const z=/\.zstd?$/i.test(f.path),bytes=await readFileScoped(src,f,allowed);let rp:Projection;
       try{rp=await project(bytes,id,src.provider,z,inv.witness?.get(id));}catch(e){if(z&&files.length===1&&!(e instanceof Error&&e.message.includes('回滚')))return await streamLarge(inv,session,f,key,'',allowed);throw e;}need(allowed);
       if(rp.excluded)return {...failed('非本人会话（代理、派生或自动运行）',true),excluded:true};
       if(rp.base!=null){const base=rp.base;partial ||= lines.some(l=>l.ord===null);lines=lines.filter(l=>l.ord!==null&&l.ord<base);}
       else if(src.provider==='codex'&&f.version&&lines.length)return failed('分页日志缺少可验证的接续位置');
       lines=lines.concat(rp.raw);partial ||=rp.partial;
       if(lines.length>200000)throw Error('会话规模超过单次安全内存预算');
     }
     if(partial)error='含未能验证、损坏、截断或超过安全上限的记录';
     inv.cache={key,rows:uniqueRows(lines,session.withTurns),partial,error};
   }
   const view=inv.cache;need(allowed);
   for(const f of files){ if(fingerprint(await inspect(src.root,f.path,false))!==f.stamp)throw Error('提交前文件已变化'); }
   need(allowed);
   const turns=view.rows.slice(offset,offset+80),texts=turns.map(r=>r.text),next=offset+texts.length,done=next>=view.rows.length;
   if(done)delete inv.cache;
   return {texts,...(session.withTurns?{turns}:{}),done,cursor:done?'':key+':'+next,...(done&&view.partial?{partial:true,error:view.error}:{})};
 }catch(e){delete inv.cache;const m=e instanceof Error?e.message:'';return failed(/^[\p{Script=Han}（）、，\s]+$/u.test(m)?m:'文件不可读取、范围变化或解析失败');}
}
