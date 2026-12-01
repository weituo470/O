import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import type {DatabaseSync,StatementSync} from 'node:sqlite';
import type {OpenLoopState,OpenLoopRow} from '../shared/open-loops.js';
import type {SessionRef} from '../shared/desktop.js';
import type {SourceConfig} from './sources/contracts.mjs';
import {sourceConsentGenerationKey} from './sources/permissions.mjs';
import {prepareOpenLoopSource,readOpenLoopTurns} from './open-loop-sources.mjs';
import {detectOpenLoops} from './open-loop-detect.mjs';
import {openLoopFolderIdentity,syncOpenLoopFolder,OPEN_LOOP_FILENAME} from './open-loop-folder.mjs';
import type {HistoryInventory} from './steward-history.mjs';

const hash=(...v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const supported=(s:SourceConfig)=>s.provider==='codex'||s.provider==='dsh';
const scopeSql=" FROM session_directory s JOIN index_source p ON s.origin=p.provider AND s.configured_profile=p.configured_profile AND s.profile=p.active_profile WHERE p.enabled=1 AND p.status IN ('ready','partial') AND s.last_seen=p.last_scan AND s.origin=? AND s.configured_profile=? AND s.profile=?";
const lookup="SELECT s.native_id,s.updated_at,s.title,s.archived"+scopeSql;
const FLAG='open-loops:v1:enabled',PIN='open-loops:v1:folder';
type Options={db:DatabaseSync;desktop:string;sources:()=>readonly SourceConfig[];prepare?:typeof prepareOpenLoopSource;read?:typeof readOpenLoopTurns};
type Scope={s:SourceConfig;profile:string;key:string};
type Work={scope:Scope;inv:HistoryInventory|null;ver:string;nativeId:string;updated:string;archived:boolean};
export class OpenLoopService{
 private stopped=false;private busy=false;private epoch=0;private timer?:NodeJS.Timeout;
 private cache=new Map<string,{inv:HistoryInventory|null;expires:number}>();
 private folderMsg='';private folderSig='';private syncedAt=0;
 private db:DatabaseSync;
 private statements=new Map<string,StatementSync>();
 private sql(query:string){let st=this.statements.get(query);if(!st){st=this.db.prepare(query);this.statements.set(query,st);}return st;}
 constructor(private o:Options){this.db=o.db;this.db.exec(`
 CREATE TABLE IF NOT EXISTS o_loop_grant(k TEXT PRIMARY KEY) STRICT;
 CREATE TABLE IF NOT EXISTS o_loop_scan(k TEXT NOT NULL REFERENCES o_loop_grant(k) ON DELETE CASCADE,n TEXT NOT NULL,ver TEXT NOT NULL,updated TEXT NOT NULL,state TEXT NOT NULL,scanned INTEGER NOT NULL,PRIMARY KEY(k,n)) STRICT;
 CREATE TABLE IF NOT EXISTS o_loop_entry(id TEXT PRIMARY KEY,k TEXT NOT NULL,n TEXT NOT NULL,kind TEXT NOT NULL,label TEXT NOT NULL,dt TEXT,FOREIGN KEY(k,n) REFERENCES o_loop_scan(k,n) ON DELETE CASCADE) STRICT;
 CREATE INDEX IF NOT EXISTS o_loop_by_session ON o_loop_entry(k,n);
 CREATE TABLE IF NOT EXISTS o_loop_decision(id TEXT PRIMARY KEY,k TEXT NOT NULL,n TEXT NOT NULL,d TEXT NOT NULL,FOREIGN KEY(k,n) REFERENCES o_loop_scan(k,n) ON DELETE CASCADE) STRICT;
 `);}
 private meta(k:string){return String(this.sql('SELECT value FROM workspace_meta WHERE key=?').get(k)?.value??'');}
 private set(k:string,v:string){this.sql('INSERT OR REPLACE INTO workspace_meta(key,value) VALUES (?,?)').run(k,v);}
 private enabled(){return !this.stopped&&this.meta(FLAG)==='1';}
 private scope(s:SourceConfig):Scope|null{
   const x=this.sql('SELECT active_profile FROM index_source WHERE provider=? AND configured_profile=? AND enabled=1').get(s.provider,s.profile);
   if(!x?.active_profile)return null;
   const profile=String(x.active_profile),p=resolve(s.root);
   return {s,profile,key:hash('scope-v1',s.provider,s.profile,process.platform==='win32'?p.toLowerCase():p,profile,this.meta(sourceConsentGenerationKey(s.provider)))};
 }
 private granted(k:string){return !!this.sql('SELECT 1 FROM o_loop_grant WHERE k=?').get(k);}
 private valid(g:Scope){
   return this.enabled()&&this.granted(g.key)&&this.o.sources().some(s=>s.provider===g.s.provider&&s.profile===g.s.profile&&s.root===g.s.root&&this.scope(s)?.key===g.key);
 }
 private active(g:Scope,n:string,updated:string){
   const r=this.sql(lookup+' AND s.native_id=?').get(g.s.provider,g.s.profile,g.profile,n);
   return !!r&&String(r.updated_at??'')===updated;
 }
 private transaction(fn:()=>void){this.db.exec('BEGIN IMMEDIATE');try{fn();this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}}
 enable(){
   const pin=this.o.desktop&&openLoopFolderIdentity(this.o.desktop);if(!pin)throw Error('找不到安全可写的桌面「未完成」文件夹。请先创建普通文件夹。');
   const grants=this.o.sources().filter(supported).map(s=>this.scope(s)).filter(g=>g!==null);
   if(!grants.length)throw Error('没有已接入并完成索引的受支持来源。请刷新 Codex 或 DSH 来源后再开启。');
   this.transaction(()=>{this.set(PIN,pin);this.set(FLAG,'1');for(const g of grants)this.sql('INSERT OR IGNORE INTO o_loop_grant VALUES (?)').run(g.key);});
   this.epoch++;this.cache.clear();this.folderSig='';this.mirror();return this.status();
 }
 pause(){
   const pin=this.meta(PIN);this.epoch++;this.cache.clear();
   this.transaction(()=>{this.set(FLAG,'0');this.db.exec('DELETE FROM o_loop_grant');});
   this.folderMsg=pin&&this.o.desktop?syncOpenLoopFolder(this.o.desktop,[],pin).message:'';this.folderSig='';
   return this.status('检测已关闭，候选和处理记录已清除。'+this.folderMsg);
 }
 private results(){
   const items:(OpenLoopRow&{ref:SessionRef;k:string})[]=[];
   if(this.enabled())for(const s of this.o.sources()){
     const g=this.scope(s);if(!g||!this.granted(g.key))continue;
     const q=`SELECT e.*,s.title,j.state AS coverage FROM o_loop_entry e JOIN o_loop_scan j ON e.k=j.k AND e.n=j.n JOIN session_directory s ON s.native_id=e.n
      JOIN index_source p ON p.provider=s.origin AND p.configured_profile=s.configured_profile AND p.active_profile=s.profile
      WHERE e.k=? AND s.origin=? AND s.configured_profile=? AND s.profile=? AND p.enabled=1 AND p.status IN ('ready','partial') AND p.last_scan=s.last_seen
      AND COALESCE(s.updated_at,'')=j.updated AND j.ver LIKE 'v2:%' AND j.state IN ('complete','suffix') AND NOT EXISTS(SELECT 1 FROM o_loop_decision d WHERE d.id=e.id)`;
     for(const r of this.sql(q).all(g.key,s.provider,s.profile,g.profile)){
       items.push({extent:r.coverage==='suffix'?'tail':'whole',id:String(r.id),kind:r.kind==='stalled'?'stalled':'verify',at:r.dt?String(r.dt):null,label:String(r.label),provider:s.provider,title:String(r.title||'未命名会话'),
         ref:{provider:s.provider,profile:g.profile,nativeId:String(r.n)},k:g.key});
     }
   }return items.sort((a,b)=>(b.at??'').localeCompare(a.at??'')||a.id.localeCompare(b.id));
 }
 find(id:string){return this.results().find(r=>r.id===id)?.ref??null;}
 count(){
   if(!this.enabled())return 0;
   let n=0;
   for(const s of this.o.sources()){
     const g=this.scope(s);if(!g||!this.granted(g.key))continue;
     n+=Number(this.sql(`SELECT COUNT(*) AS n FROM o_loop_entry e JOIN o_loop_scan j ON e.k=j.k AND e.n=j.n
       JOIN session_directory s ON s.native_id=e.n JOIN index_source p ON p.provider=s.origin AND p.configured_profile=s.configured_profile AND p.active_profile=s.profile
       WHERE e.k=? AND s.origin=? AND s.configured_profile=? AND s.profile=? AND p.enabled=1 AND p.status IN ('ready','partial') AND p.last_scan=s.last_seen
       AND COALESCE(s.updated_at,'')=j.updated AND j.ver LIKE 'v2:%' AND j.state IN ('complete','suffix') AND NOT EXISTS(SELECT 1 FROM o_loop_decision d WHERE d.id=e.id)`).get(g.key,s.provider,s.profile,g.profile)?.n??0);
   }return n;
 }
 review(id:string,decision:'done'|'dismissed'){
   if(decision!=='done'&&decision!=='dismissed')throw Error('无效的处理操作。');
   const match=this.results().find(x=>x.id===id);if(!match)throw Error('这一项已变化或已处理，请刷新。');
   this.sql('INSERT OR REPLACE INTO o_loop_decision VALUES(?,?,?,?)').run(id,match.k,match.ref.nativeId,decision);this.mirror();
   return this.status('已从候选移除；没有修改原会话。');
 }
 status(notice?:string):OpenLoopState{
   const enabled=this.enabled(),rows=this.results().map(({ref,k,...r})=>r);
   const sources=this.o.sources().map(s=>{
     const g=this.scope(s),auth=!!g&&enabled&&this.granted(g.key);
     const counts=g?this.sql(`SELECT COUNT(*) AS total, COALESCE(SUM(j.state='complete'),0) AS checked,COALESCE(SUM(j.state NOT IN ('complete','pending')),0) AS partial,COALESCE(SUM(j.state='excluded'),0) AS excluded,COALESCE(SUM(j.state='suffix'),0) AS tail,COALESCE(SUM(j.state='unavailable'),0) AS unavailable FROM session_directory s
       JOIN index_source p ON p.provider=s.origin AND p.configured_profile=s.configured_profile AND p.active_profile=s.profile
       LEFT JOIN o_loop_scan j ON j.k=? AND j.n=s.native_id AND j.ver LIKE 'v2:%' AND j.updated=COALESCE(s.updated_at,'')
       WHERE s.origin=? AND s.configured_profile=? AND s.profile=? AND p.status IN ('ready','partial') AND p.enabled=1 AND p.last_scan=s.last_seen`).get(auth?g.key:'',s.provider,s.profile,g.profile):undefined;
     const total=Number(counts?.total??0),checked=Number(counts?.checked??0),partial=Number(counts?.partial??0);
     return {provider:s.provider,authorized:auth,supported:supported(s),total,checked,partial,tail:Number(counts?.tail??0),excluded:Number(counts?.excluded??0),unavailable:Number(counts?.unavailable??0),pending:auth?total-checked-partial:0};
   });
   return {enabled,rows,total:rows.length,sources,running:this.busy,folder:join(this.o.desktop,'未完成',OPEN_LOOP_FILENAME),message:notice??this.folderMsg};
 }
 private mirror(){
   if(!this.enabled()||!this.o.desktop)return;
   const rows=this.results(),pin=this.meta(PIN);if(!pin)return;
   const sig=hash(pin,rows.map(r=>[r.id,r.title,r.kind,r.label,r.at,r.extent]));
   if(this.folderSig===sig&&Date.now()-this.syncedAt<60000)return;
   const r=syncOpenLoopFolder(this.o.desktop,rows,pin);this.folderMsg=r.message;this.syncedAt=Date.now();this.folderSig=r.ok?sig:'';
 }
 start(){if(this.timer||this.stopped)return;this.timer=setInterval(()=>{void this.tick().catch(()=>{this.folderMsg='本轮未能完成，将自动重试。';});},5000);this.timer.unref();}
 stop(){this.stopped=true;this.epoch++;clearInterval(this.timer);this.cache.clear();}
 async tick(limit=8,force=false){
   if(this.busy||!this.enabled())return;this.busy=true;const epoch=this.epoch;
   const alive=()=>!this.stopped&&epoch===this.epoch&&this.enabled();
   try{
     const sources=this.o.sources(),current=sources.filter(supported).map(s=>this.scope(s)).filter(g=>g!==null);
     for(const row of this.sql('SELECT k FROM o_loop_grant').all())if(!current.some(g=>g.key===row.k)){
       this.sql('DELETE FROM o_loop_grant WHERE k=?').run(row.k);this.cache.delete(String(row.k));
     }
     const queues:Work[][]=[];
     for(const g of current){
       if(!this.granted(g.key))continue;
       const rows=this.sql(lookup+' ORDER BY s.updated_at DESC,s.native_id').all(g.s.provider,g.s.profile,g.profile);
       // Do not erase checkpoints on transient source errors; actual forgotten/removed sessions are purged.
       this.sql('DELETE FROM o_loop_scan WHERE k=? AND n NOT IN (SELECT native_id FROM session_directory WHERE origin=? AND configured_profile=? AND profile=?)').run(g.key,g.s.provider,g.s.profile,g.profile);
       if(!rows.length)continue;
       let cached=this.cache.get(g.key);
       if(!cached||force||cached.expires<Date.now()){
         const inv=await (this.o.prepare??prepareOpenLoopSource)(g.s,()=>alive()&&this.valid(g));
         if(!alive())return;if(!this.valid(g))continue;
         cached={inv,expires:Date.now()+(inv?90000:15000)};this.cache.set(g.key,cached);
       }
       const jobs:Work[]=[];const checkpoints=new Map(this.sql('SELECT n,ver,state,scanned FROM o_loop_scan WHERE k=?').all(g.key).map(r=>[r.n,r]));
       for(const r of rows){
         const nativeId=String(r.native_id),updated=String(r.updated_at??''),archived=!!r.archived,files=cached.inv?.files.get(nativeId)??[];
         const ver='v2:'+hash('detect-v2',updated,archived,files.map(f=>f.stamp)),prior=checkpoints.get(nativeId);
         if(prior?.ver===ver&&(prior.state!=='unavailable'||Date.now()-Number(prior.scanned)<300000))continue;
         if(prior&&prior.ver!==ver&&(prior.state==='complete'||prior.state==='suffix'))this.sql("UPDATE o_loop_scan SET state='pending' WHERE k=? AND n=?").run(g.key,nativeId);
         jobs.push({scope:g,inv:cached.inv,ver,nativeId,updated,archived});
       }queues.push(jobs);
     }
     for(let i=0;queues.some(q=>q.length)&&i<limit;){
       for(const q of queues){const j=q.shift();if(!j||i>=limit)continue;i++;
         const {scope:g,nativeId,updated}=j;const allowed=()=>alive()&&this.valid(g)&&this.active(g,nativeId,updated);
         if(!allowed())continue;
         const read=j.inv?await (this.o.read??readOpenLoopTurns)(j.inv,{provider:g.s.provider,profile:g.profile,nativeId,archived:j.archived},allowed):null;
         if(!allowed())continue;const state=read?.coverage??'unavailable';
         const findings=read&&['complete','suffix'].includes(state)?detectOpenLoops(read.turns.map(t=>({id:t.id,role:t.role,text:t.text,...(t.at!==null?{at:new Date(t.at).toISOString()}:{})}))):[];
         this.transaction(()=>{
           // A second O process can revoke/forget between disk verification and this DB write.
           if(!allowed())return;
           this.sql('INSERT INTO o_loop_scan VALUES(?,?,?,?,?,?) ON CONFLICT(k,n) DO UPDATE SET ver=excluded.ver,updated=excluded.updated,state=excluded.state,scanned=excluded.scanned').run(g.key,nativeId,j.ver,updated,state,Date.now());
           this.sql('DELETE FROM o_loop_entry WHERE k=? AND n=?').run(g.key,nativeId);
           const ins=this.sql('INSERT INTO o_loop_entry VALUES(?,?,?,?,?,?)');for(const f of findings)ins.run(hash(g.key,nativeId,f.id),g.key,nativeId,f.kind,f.label,f.at);
         });
       }
     }
     if(alive())this.mirror();
   }finally{this.busy=false;}
 }
}
export function openLoopQuestion(text:string){
  // Strip known navigation words deterministically, not a nested whole-string regex.
  if(text.length>120||!/(?:未完成|未闭合|没(?:有)?收口|未闭环|没(?:有)?闭(?:环|合)|等我(?:验证|验收)|忘(?:了|记)(?:回应|验证|验收)|待我(?:验收|验证)|做到一半|干了一半)/u.test(text))return false;
  const rest=text.replace(/未完成事项|未完成|未闭合|未闭环|没有闭合|没闭合|没有闭环|没闭环|没有收口|没收口|做到一半|干了一半|忘了|忘记|等我|待我|我想知道|接下来|检查一下|有什么|有哪些|还有|任务|事项|事情|项目|会话|验证|验收|回应|结果|情况|部分|清单|列表|目前|现在|全部|所有|哪些|一下|请问|请|帮我|给我|我想|我|打开|展示|列出|查看|看看|看|查查|找找|整理|盘点|梳理|检查|显示|提醒|还有|那些|多少|关于|需要|要|的|还|没|有|事|了|中|在|里|呢|吗|[，,。！？?!\s]/gu,'');
  return !rest;
}
