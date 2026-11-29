import {createHash,randomUUID} from 'node:crypto';
import {lstat,opendir,open,realpath} from 'node:fs/promises';
import {isAbsolute,join,relative,resolve,sep} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import type {SourceConfig} from './sources/contracts.mjs';
import {decodeZstdFrames} from './sources/zstd.mjs';
import {readZstdWindow} from './steward-zstd-reader.mjs';
import {SETTLEMENT_MARKER,parseTaskSettlement, type TaskSettlementStore} from './task-settlement.mjs';

const providers=['codex','dsh'] as const;
type Provider=typeof providers[number];
const valid=(s:unknown):s is Provider=>s==='codex'||s==='dsh';
type Final={eventId:string;at:number;text:string};
type Location={path:string;z:boolean};
type Candidate={nativeId:string;updatedAt:string};
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const fold=(s:string)=>process.platform==='win32'?s.toLowerCase():s;
const sourceKey=(s:SourceConfig)=>hash(JSON.stringify([s.provider,s.profile,fold(resolve(s.root))]));
const uuid='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const codexName=new RegExp('^rollout-\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d-('+uuid+')(?:_('+uuid+'))?\\.jsonl(?:\\.zstd?)?$','i');
const mib=1024*1024, inputLimit=20*mib, outputLimit=48*mib;
const sql=' FROM session_directory s JOIN index_source p ON s.origin=p.provider AND s.configured_profile=p.configured_profile '+
 'AND s.profile=p.active_profile AND p.enabled=1 AND p.status IN (\'ready\',\'partial\') AND s.last_seen=p.last_scan '+
 'WHERE s.origin=? AND s.configured_profile=? AND s.profile=? AND s.archived=0 AND s.visibility=\'local-log\' ';
const stamp=(s:{dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint})=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
async function checked(root:string,path:string,dir:boolean){
 const rel=relative(root,path);
 if(!isAbsolute(root)||isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep)||fold(await realpath(path))!==fold(resolve(path)))throw Error('unsafe path');
 const s=await lstat(path,{bigint:true});
 if(s.isSymbolicLink()||!(dir?s.isDirectory():s.isFile()&&s.nlink===1n))throw Error('unsafe file');
 return s;
}
// Bounded, name-only discovery. Do not open unindexed sessions to find their IDs.
export async function locateSettlementLog(s:SourceConfig,c:Candidate,ok:()=>boolean):Promise<Location|null>{
 const base=join(s.root,'sessions'), id=c.nativeId;
 await checked(s.root,s.root,true);await checked(s.root,base,true);
 let visited=0;const deadline=Date.now()+2000;
 async function names(dir:string,cap:number){
   if(Date.now()>deadline||!ok())throw Error('budget or revoked');
   try{await checked(s.root,dir,true);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return [];throw e;}
   const out=[];const h=await opendir(dir);
   for await(const ent of h){
     if(++visited>6000||out.length>=cap||(visited%32===0&&(Date.now()>deadline||!ok())))throw Error('directory budget');
     if(!ent.isSymbolicLink())out.push(ent);
   }return out;
 }
 if(s.provider==='dsh'){
   if(!/^[\w-]{1,160}$/.test(id))return null;
   const groups=(await names(base,512)).filter(e=>e.isDirectory()).map(e=>join(base,e.name));
   const matches:Location[]=[];let version=-1;
   for(const dir of [base,...groups]){
     for(const name of [id,'session-'+id]){
       const path=join(dir,name);
       for(const ent of await names(path,128)){
         if(!ent.isFile())continue;
         const m=/^session(?:\.v(\d+))?\.jsonl(?:\.zstd?)?$/i.exec(ent.name);
         if(!m)continue;
         const n=Number(m[1]??0);
         if(n>4)return null;
         if(n>version){version=n;matches.length=0;}
         if(n===version)matches.push({path:join(path,ent.name),z:/\.zstd?$/i.test(ent.name)});
       }
     }
   }return matches.length===1?matches[0]:null;
 }
 if(!new RegExp('^'+uuid+'$','i').test(id))return null;
 const dates=new Set<string>();
 const addDate=(t:number)=>{if(t>0&&Number.isFinite(t)){const d=new Date(t);dates.add(d.toISOString().slice(0,10));
   dates.add([d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-'));}};
 if(id[14]==='7')addDate(parseInt(id.slice(0,13).replace('-',''),16));
 addDate(Date.parse(c.updatedAt));const paths=[...dates].filter(v=>/^\d{4}-\d\d-\d\d$/.test(v)).map(v=>join(base,...v.split('-')));
 const found:Location[]=[];
 for(const dir of [...paths,base])for(const e of await names(dir,2048)){
   const m=codexName.exec(e.name);
   if(!m||m[1].toLowerCase()!==id||!e.isFile())continue;
   // Forked/edited history pages may supersede other turns; do not attribute them to the root.
   if(m[2])return null;
   found.push({path:join(dir,e.name),z:/\.zstd?$/i.test(e.name)});
 }
 return found.length===1?found[0]:null;
}

type Packet={provider:Provider;id:string;since:number;now:number;head:Uint8Array;tail?:Uint8Array;z:boolean;includeAccountScoped:boolean};
class Ineligible extends Error{}
// An approved local index is NOT proof that a currently logged-in Codex
// account owns an account-scoped thread. Decide native identity from the
// header first, BEFORE reading/decompressing a body. No credentials are read.
export function verifySettlementHeader(bytes:Buffer,provider:Provider,id:string,includeAccountScoped:boolean){
 const first=bytes.indexOf(10);if(first<1||first>2*mib)throw new Ineligible('unverified header');
 const h=JSON.parse(bytes.subarray(0,first).toString('utf8'));
 if(provider==='codex'){const p=h?.payload;
   if(h?.type!=='session_meta'||p?.id?.toLowerCase?.()!==id||!['cli','vscode','appServer','app_server'].includes(p?.source)||
      (p.account_scoped!=null&&p.account_scoped!==false&&!(includeAccountScoped&&p.account_scoped===true))||(p.thread_source!=null&&p.thread_source!=='user')||
      (p.session_id!=null&&p.session_id!==id)||p.agent_role||p.agent_nickname||p.forked_from_id||p.parent_thread_id||
      p.attached_thread||p.history_base||p.forked_from_ordinal_exclusive!=null)throw new Ineligible('unsupported thread scope');
 }else if(h?.type!=='session'||typeof h.id!=='string'||h.id.replace(/^session-/,'')!==id||
   h.isSeeded===true||h.parentSession||h.origin==='subagent'||Number(h.delegationDepth)>0||!Number.isInteger(h.version??0)||
   Number(h.version??0)<0||Number(h.version??0)>4)throw new Ineligible('unsupported session header');
 return first;
}
// A Codex final may append its structured memory citations after user-visible text.
// Strip only that exact bounded suffix; never persist citation notes/IDs or ignore
// ordinary trailing prose. Other providers and manual imports remain strict.
export function withoutCodexCitations(message:string):string{
 const end=message.trimEnd(),offset=end.lastIndexOf('\n<oai-mem-citation>');
 if(offset<0||end.length-offset>4096||!end.endsWith('</oai-mem-citation>'))return message;
 const footer=end.slice(offset+1).replace(/\r\n/g,'\n');
 const pattern=/^<oai-mem-citation>\n<citation_entries>\n(?:[\w./-]{1,200}:\d{1,8}-\d{1,8}\|note=\[[^<>\[\]\u0000-\u001f]{1,400}\]\n){1,12}<\/citation_entries>\n<rollout_ids>\n(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\n){0,12}<\/rollout_ids>\n<\/oai-mem-citation>$/u;
 return pattern.test(footer)?end.slice(0,offset).trimEnd():message;
}
// Projection runs off the Electron main thread. No raw chats, role metadata,
// reasoning, credentials, paths or unrelated prose are returned or persisted.
function project(v:Packet):Final[]{
 let bytes=Buffer.from(v.head.buffer,v.head.byteOffset,v.head.byteLength);
 if(v.z){const dec=decodeZstdFrames(bytes,outputLimit);if(dec.partial)throw Error('partial frame');bytes=dec.bytes;}
 const first=verifySettlementHeader(bytes,v.provider,v.id,v.includeAccountScoped);
 let body=bytes.subarray(first+1);
 if(v.tail){const t=Buffer.from(v.tail.buffer,v.tail.byteOffset,v.tail.byteLength);const n=t.indexOf(10);body=n<0?Buffer.alloc(0):t.subarray(n+1);}
 let pending:{turn:number;text:string}|undefined;
 const out:Final[]=[];const marker=Buffer.from(SETTLEMENT_MARKER,'utf8');
 function final(t:unknown,at:number,eventId:string){
   if(typeof t!=='string'||t.length>200_000||!t.includes(SETTLEMENT_MARKER)||!Number.isSafeInteger(at)||at<v.since||at>v.now+60_000)return;
   const message=v.provider==='codex'?withoutCodexCitations(t):t;
   if(!parseTaskSettlement(message))return;
   out.push({eventId,at,text:message.slice(message.lastIndexOf(SETTLEMENT_MARKER)).trim()});
 }
 for(let at=0;at<body.length;){
   const end=body.indexOf(10,at);if(end<0)break;
   const line=body.subarray(at,end);at=end+1;
   if(line.length>8*mib){if(v.provider==='dsh')pending=undefined;continue;}
   if(!line.includes(marker)&&!line.includes('turn/end')&&!line.includes('assistant/message')&&!line.includes('thread_rolled_back'))continue;
   let r;try{r=JSON.parse(line.toString('utf8'));}catch{pending=undefined;continue;}
   const t=typeof r?.timestamp==='string'?Date.parse(r.timestamp):typeof r?.time==='string'?Date.parse(r.time):r?.time;
   if(v.provider==='codex'){
     const p=r?.payload;
     if(r?.type==='event_msg'&&p?.type==='thread_rolled_back')throw new Ineligible('unsupported revert');
     // task_complete.last_agent_message is emitted by the actual final turn, not mid-turn commentary.
     if(r?.type==='event_msg'&&(p?.type==='task_complete'||p?.type==='turn_complete')&&!p.error&&typeof p.last_agent_message==='string')final(p.last_agent_message,t,hash(p.last_agent_message));
     else if(r?.type==='response_item'&&p?.type==='message'&&p.role==='assistant'&&p.phase==='final_answer'&&Array.isArray(p.content)&&p.content.every((x:any)=>x?.type==='output_text'&&typeof x.text==='string')){
       const text=p.content.map((x:any)=>x.text).join('\n');final(text,t,hash(text));
     }
   }else if(r?.type==='assistant/message'){
     pending=undefined;const d=r?.data,m=d?.message;
     if(m?.role!=='assistant'||m?.source?.kind!=='model'||!Number.isSafeInteger(d?.turn)||!Array.isArray(m.content)||!m.content.every((x:any)=>x?.type==='reasoning'||(x?.type==='text'&&typeof x.text==='string')))continue;
     const text=m.content.filter((x:any)=>x.type==='text').map((x:any)=>x.text).join('\n');
     if(text.includes(SETTLEMENT_MARKER)&&text.length<=200_000)pending={turn:d.turn,text};
   }else if(r?.type==='turn/end'){
     if(pending&&r?.data?.reason?.kind==='completed'&&r.data.turn===pending.turn)final(pending.text,t,'turn-'+pending.turn);
     pending=undefined;
   }
 }
 return out.slice(-100);
}
if(!isMainThread&&workerData?.task==='ALL_SETTLEMENT_PROJECT'){
 try{parentPort!.postMessage({rows:project(workerData.packet)});}catch{parentPort!.postMessage({failed:true});}
}
function parseOffThread(packet:Packet):Promise<Final[]>{
 const w=new Worker(new URL(import.meta.url),{execArgv:[],resourceLimits:{maxOldGenerationSizeMb:160},workerData:{task:'ALL_SETTLEMENT_PROJECT',packet}});
 return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{void w.terminate();reject(Error('parse budget'));},4000);
   w.once('message',v=>{clearTimeout(timer);if(!Array.isArray(v?.rows))reject(Error('format'));else resolve(v.rows);});
   w.once('error',()=>{clearTimeout(timer);reject(Error('format'));});w.once('exit',code=>{clearTimeout(timer);if(code)reject(Error('parser exit'));});
 });
}

export class SettlementCollector {
 private stopped=false;private flight?:Promise<{captured:number;skipped:number}>;
 private offsets=new Map<string,number>();
 constructor(private db:DatabaseSync,private store:Pick<TaskSettlementStore,'capture'>,private sources:()=>readonly SourceConfig[],private now:()=>number=Date.now,private consentDb:DatabaseSync=db){
   consentDb.exec('CREATE TABLE IF NOT EXISTS settlement_consent(provider TEXT PRIMARY KEY,scope TEXT NOT NULL,token TEXT NOT NULL,since INTEGER NOT NULL,all_accounts INTEGER NOT NULL DEFAULT 0 CHECK(all_accounts IN(0,1))) STRICT;'+
     'CREATE TABLE IF NOT EXISTS settlement_scan_seen(token TEXT NOT NULL,native_id TEXT NOT NULL,signature TEXT NOT NULL,PRIMARY KEY(token,native_id)) STRICT;');
   if(!consentDb.prepare('PRAGMA table_info(settlement_consent)').all().some(c=>c.name==='all_accounts'))
     consentDb.exec('ALTER TABLE settlement_consent ADD COLUMN all_accounts INTEGER NOT NULL DEFAULT 0 CHECK(all_accounts IN(0,1))');
 }
 private forget(provider:Provider){
   this.consentDb.prepare('DELETE FROM settlement_scan_seen WHERE token IN (SELECT token FROM settlement_consent WHERE provider=?)').run(provider);
   this.consentDb.prepare('DELETE FROM settlement_consent WHERE provider=?').run(provider);this.offsets.delete(provider);
 }
 status(){return providers.map(provider=>{
   const s=this.sources().find(x=>x.provider===provider);const g=this.consentDb.prepare('SELECT scope,all_accounts FROM settlement_consent WHERE provider=?').get(provider);
   if(g&&(!s||g.scope!==sourceKey(s)))this.forget(provider);
   const enabled=!!s&&!!g&&g.scope===sourceKey(s);
   return {provider,available:!!s,enabled,includeAccountScoped:enabled&&provider==='codex'&&g?.all_accounts===1};
 });}
 setEnabled(provider:unknown,enabled:unknown,options:{includeAccountScoped?:boolean}={}){
   if(this.stopped||!valid(provider)||typeof enabled!=='boolean')throw Error('无效结算卡采集操作');
   if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(k=>k!=='includeAccountScoped')||
      (Object.hasOwn(options,'includeAccountScoped')&&typeof options.includeAccountScoped!=='boolean')||
      (options.includeAccountScoped===true&&(provider!=='codex'||!enabled)))throw Error('无效的结算卡账号范围');
   const all=options.includeAccountScoped===true;
   const current=this.status().find(x=>x.provider===provider)!;
   if(!enabled)this.forget(provider);
   else if(!current.enabled||current.includeAccountScoped!==all){
     const s=this.sources().find(x=>x.provider===provider);
     if(!s||!isAbsolute(s.root))throw Error('请先启用此来源的会话索引');
     const prior=this.consentDb.prepare('SELECT since FROM settlement_consent WHERE provider=?').get(provider);
     this.consentDb.exec('SAVEPOINT all_card_consent');
     try{this.forget(provider);const since=Math.max(Math.trunc(this.now()),Number(prior?.since??0)+1);
       this.consentDb.prepare('INSERT INTO settlement_consent(provider,scope,token,since,all_accounts) VALUES (?,?,?,?,?)').run(provider,sourceKey(s),randomUUID(),since,+all);
       this.consentDb.exec('RELEASE all_card_consent');
     }catch(e){this.consentDb.exec('ROLLBACK TO all_card_consent; RELEASE all_card_consent');throw e;}
   }return this.status();
 }
 stop(){this.stopped=true;}
 refresh(){
   if(this.stopped)return Promise.resolve({captured:0,skipped:0});
   return this.flight??=this.run().finally(()=>{this.flight=undefined;});
 }
 private async run(){
   let captured=0,skipped=0;
   for(const conf of this.status().filter(x=>x.enabled)){
     if(this.stopped)break;
     const started=Date.now(),p=conf.provider,s=this.sources().find(x=>x.provider===p);if(!s)continue;
     const g=this.consentDb.prepare('SELECT * FROM settlement_consent WHERE provider=?').get(p);if(!g)continue;
     const cfg=()=>!this.stopped&&this.sources().some(x=>x.provider===p&&sourceKey(x)===g.scope)&&
       !!this.consentDb.prepare('SELECT 1 FROM settlement_consent WHERE provider=? AND token=?').get(p,g.token);
     const min=new Date(Number(g.since)-1000).toISOString();
     const sel=this.db.prepare('SELECT s.native_id,s.updated_at'+sql+' AND s.updated_at>=? ORDER BY s.updated_at DESC,s.native_id LIMIT 12 OFFSET ?');
     let offset=this.offsets.get(p)??0, tried=0;
     const page=(n:number)=>sel.all(p,s.profile,s.profile,min,n);
     let rows=page(offset);if(!rows.length&&offset){offset=0;rows=page(0);}
     const live=this.db.prepare('SELECT 1'+sql+' AND s.native_id=?');
     for(const row of rows){
       if(Date.now()-started>4500||!cfg())break;
       const id=String(row.native_id),ok=()=>cfg()&&!!live.get(p,s.profile,s.profile,id);tried++;
       try{
         if(!ok())continue;
         const loc=await locateSettlementLog(s,{nativeId:id,updatedAt:String(row.updated_at)},ok);
         if(!loc||!ok()){skipped++;continue;}
         const st=await checked(s.root,loc.path,false), signature=hash(loc.path+'\n'+stamp(st)),size=Number(st.size);
         const seen=this.consentDb.prepare('SELECT signature FROM settlement_scan_seen WHERE token=? AND native_id=?').get(g.token,id)?.signature;
         if(seen===signature)continue;
         if(seen==='skip:'+signature){skipped++;continue;}
         if(!ok())continue;
         if(loc.z&&size>inputLimit){skipped++;continue;}
         const fd=await open(loc.path,'r');
         let projected:Final[];
         try{
           if(stamp(await fd.stat({bigint:true}))!==stamp(st)||!ok())continue;
           const slice=async(pos:number,n:number)=>{if(!ok())throw Error('revoked');const b=Buffer.alloc(n);let i=0;
             while(i<n){if(!ok())throw Error('revoked');const {bytesRead}=await fd.read(b,i,n-i,pos+i);if(!bytesRead)throw Error('rotated');i+=bytesRead;}return b;};
           try{
             let header:Buffer;
             if(loc.z){const page=await readZstdWindow(fd,size,{p:0,b:0},false,ok,stamp(st),{targetBytes:1,maxLineBytes:2*mib,key:'settlement-header-'+id});
               if(page.loss)throw new Ineligible('large header');header=page.body;
             }else{header=await slice(0,Math.min(size,16*1024));if(header.indexOf(10)<0&&size>header.length)header=await slice(0,Math.min(size,2*mib));}
             verifySettlementHeader(header,p,id,p==='codex'&&g.all_accounts===1);
           }catch(error){
             if(error instanceof Ineligible&&ok()&&stamp(await checked(s.root,loc.path,false))===stamp(st)&&ok())
               this.consentDb.prepare('INSERT OR REPLACE INTO settlement_scan_seen VALUES (?,?,?)').run(g.token,id,'skip:'+signature);
             throw error;
           }
           const split=!loc.z&&size>6*mib;
           const head=await slice(0,split?2*mib:size);const tail=split?await slice(size-4*mib,4*mib):undefined;
           if(!ok())continue;
           projected=await parseOffThread({provider:p,id,since:Number(g.since),now:this.now(),head,tail,z:loc.z,includeAccountScoped:p==='codex'&&g.all_accounts===1});
           if(!ok()||stamp(await checked(s.root,loc.path,false))!==stamp(st))continue;
         }finally{await fd.close();}
         if(!ok())continue;
         let rejected=false;
         for(const f of projected){
           if(!ok())break;
           const res=this.store.capture({...f,provider:p,profile:s.profile,nativeId:id,role:'assistant',final:true});
           if(!res){skipped++;rejected=true;}else if(res.inserted)captured++;
         }
         if(ok())this.consentDb.prepare('INSERT OR REPLACE INTO settlement_scan_seen VALUES (?,?,?)').run(g.token,id,rejected?'skip:'+signature:signature);
       }catch{skipped++;}
     }
     this.offsets.set(p,tried===rows.length&&rows.length<12?0:offset+tried);
   }return {captured,skipped};
 }
}
