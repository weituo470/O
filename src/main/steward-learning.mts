import {createHash} from 'node:crypto';
import type {DatabaseSync, StatementSync} from 'node:sqlite';
import {resolve,posix,win32} from 'node:path';
import {StewardMemory} from './steward-memory.mjs';
import {discoverMemories,DISCOVERY_REVISION} from './steward-discovery.mjs';
import type {Provider, SourceConfig} from './sources/contracts.mjs';
import {prepareHistorySource,readHistorySlice,safeHistoryUserLines,type HistorySession} from './steward-history.mjs';
import {ProjectHistoryRebuild,emptyHistoryCoverage,type HistoryJob,type HistoryClaim,type HistoricalEvidence} from './project-history-rebuild.mjs';
import type {SessionRef} from '../shared/desktop.js';
import {sessionFingerprinter} from './items/tombstones.mjs';
import {EvidenceLookup,type ProjectEvidenceIndex} from './steward-search.mjs';
import {activeGrokProfile} from './sources/grokbot.mjs';
import {sourceConsentGenerationKey} from './sources/permissions.mjs';
import {PROVIDER_NAMES,metadataOnly} from '../shared/desktop.js';
import type {LocatedEvidence} from './steward-locate.mjs';

type Origin=Provider|'steward';
type Inv=Awaited<ReturnType<typeof prepareHistorySource>>;
type PCounts={provider:Origin;total:number;unread:number;done:number;partial:number;failed:number;excluded:number};
export type LearningStatus={enabled:boolean;running:boolean;total:number;unread:number;done:number;partial:number;failed:number;excluded:number;
  providers:PCounts[]; statements:number;candidates:number;updatedAt:number|null;error:string|null;permitted:string[];
  gaps:{provider:Origin;reason:string;count:number}[]};
type Options={workspace:DatabaseSync;local:DatabaseSync;memory:StewardMemory;sources:()=>readonly SourceConfig[];
  projectNames:()=>readonly string[];changed?:()=>void;
  /** Read-only acceptance snapshots keep the authoritative HMAC/withdrawal index in its original database. Never IPC input. */
  historyEvidence?:ProjectEvidenceIndex;
  /** Injection for isolated tests only, never supplied by renderer. */
  prepare?:typeof prepareHistorySource;read?:typeof readHistorySlice};
type Job={key:string;grant:string;src?:SourceConfig;provider:Origin;profile:string;nativeId:string;ver:string;archived:boolean;hint?:string;weakHint?:boolean;truncated?:boolean};
const hash=(...parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const labels:Record<Origin,string>={...PROVIDER_NAMES,steward:'总管对话'};
const fromLive=`FROM session_directory s JOIN index_source a ON a.provider=s.origin AND a.configured_profile=s.configured_profile AND a.active_profile=s.profile
    WHERE a.enabled=1 AND a.status IN ('ready','partial') AND a.last_scan=s.last_seen AND s.origin=? AND s.configured_profile=? AND s.profile=?`;
const revision=(r:Record<string,unknown>)=>JSON.stringify([DISCOVERY_REVISION,r.updated_at??'',r.compressed??0,r.archived??0,r.visibility??'']);
const whereLive='cursor=? AND version=? AND visible=1 AND state=\'unread\'';
/** No transcript cache. Only opaque job IDs, positions, permission receipts and coverage counters. */
export class StewardLearning {
 private o:Options; private local:DatabaseSync;
 private stopped=false;private started=false;private busy=false;private epoch=0;private timer?:NodeJS.Timeout;
 private planned=0;private stale=true;private err:string|null=null;private lastNotice=0;
 private jobs=new Map<string,Job>();private inventories=new Map<string,Inv>();
 private names:readonly string[]=[];private enabled=false;
 private live:StatementSync;private active:StatementSync;private remaining:StatementSync;
 private setting:StatementSync;private granted:StatementSync;private generation:StatementSync;
 private lookup?:EvidenceLookup;
 private history?:ProjectHistoryRebuild;
 private forgotten?:StatementSync;private fingerprint?:ReturnType<typeof sessionFingerprinter>;
 private historyForgotten(r:SessionRef){
  this.forgotten??=this.o.workspace.prepare('SELECT 1 FROM forgotten_session WHERE fingerprint=?');
  this.fingerprint??=sessionFingerprinter(this.o.workspace);
  return !!this.forgotten.get(this.fingerprint(r.provider,r.profile,r.nativeId));
 }
 constructor(o:Options){
  this.o=o;this.local=o.local;
  this.local.exec(`CREATE TABLE IF NOT EXISTS steward_learn_grant(key TEXT PRIMARY KEY, source_key TEXT NOT NULL, provider TEXT NOT NULL) STRICT;
   CREATE TABLE IF NOT EXISTS steward_learn_job(job TEXT PRIMARY KEY, provider TEXT NOT NULL, version TEXT NOT NULL,
    visible INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'unread', cursor TEXT NOT NULL DEFAULT '', omitted INTEGER NOT NULL DEFAULT 0,
    statements INTEGER NOT NULL DEFAULT 0, candidates INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '') STRICT;
   CREATE INDEX IF NOT EXISTS steward_learn_slice ON steward_learn_job(visible,state,(cursor<>'') DESC,updated,job);`);
  this.setting=this.local.prepare("SELECT value FROM steward_settings WHERE key='learning-v1'");
  this.granted=this.local.prepare("SELECT 1 FROM steward_learn_grant WHERE key=?");
  this.generation=o.workspace.prepare('SELECT value FROM workspace_meta WHERE key=?');
  this.enabled=this.setting.get()?.value===1;
  this.active=o.workspace.prepare("SELECT active_profile,status FROM index_source WHERE provider=? AND configured_profile=? AND enabled=1");
  this.live=o.workspace.prepare('SELECT s.updated_at,s.compressed,s.archived,s.visibility '+fromLive+' AND s.native_id=?');
  this.remaining=this.local.prepare("SELECT job,cursor,omitted,reason FROM steward_learn_job WHERE visible=1 AND state='unread' ORDER BY (cursor<>'') DESC,updated,job LIMIT 1");
 }
 private signal(force=false){
  if(!this.stopped&&(force||Date.now()-this.lastNotice>=1250)){this.lastNotice=Date.now();this.o.changed?.();}
 }
 private sourceKey(s:SourceConfig){
  // Unversioned body grants cannot prove there was no past disconnect: require
  // explicit learning consent once on upgrade, without changing the index ID.
  return hash('body-source-v2',s.provider,s.profile,process.platform==='win32'?resolve(s.root).toLowerCase():resolve(s.root),
   this.generation.get(sourceConsentGenerationKey(s.provider))?.value??null);
 }
 private allowedSources(){
  const grants=new Set(this.local.prepare('SELECT key FROM steward_learn_grant').all().map(r=>String(r.key)));
  return this.o.sources().flatMap(src=>{
   if(metadataOnly(src.provider))return [];
   const a=this.active.get(src.provider,src.profile);
   if(typeof a?.active_profile!=='string'||!['ready','partial'].includes(String(a.status)))return [];
   const active=a.active_profile,sk=this.sourceKey(src),grant=hash(sk,active);
   return grants.has(grant)?[{src,active,grant}]:[];
  });
 }
 start(){if(this.stopped)return;this.started=true;if(this.enabled)this.schedule(20);}
 private schedule(delay:number){
  if(!this.started||this.stopped||!this.enabled)return;
  clearTimeout(this.timer);this.timer=setTimeout(()=>{this.timer=undefined;void this.runOnce().then(more=>this.schedule(more?50:8000),()=>{this.err='本地整理遇到错误，将重试。';this.signal();this.schedule(8000);});},delay);
  this.timer.unref();
 }
 wake(){if(this.stopped)return;this.stale=true;if(!this.busy)this.schedule(30);}
 stop(){this.stopped=true;this.started=false;this.epoch++;clearTimeout(this.timer);this.inventories.clear();this.jobs.clear();}
 enable(yes:boolean){
  if(this.stopped)throw Error('学习引擎已停止。');
  ++this.epoch;clearTimeout(this.timer);this.stale=true;this.inventories.clear();
  this.local.exec('BEGIN IMMEDIATE');
  try{
   this.local.prepare("INSERT OR REPLACE INTO steward_settings VALUES('learning-v1',?)").run(+yes);
   this.local.prepare('DELETE FROM steward_learn_grant').run();
   if(yes)for(const src of this.o.sources().filter(s=>!metadataOnly(s.provider))){
    const a=this.active.get(src.provider,src.profile);
    // No dormant grant for an unknown account, unready or future source.
    if(typeof a?.active_profile!=='string'||!['ready','partial'].includes(String(a.status)))continue;
    const sk=this.sourceKey(src);this.local.prepare('INSERT OR IGNORE INTO steward_learn_grant VALUES(?,?,?)').run(hash(sk,a.active_profile),sk,src.provider);
   }
   if(yes)this.local.prepare("UPDATE steward_learn_job SET state='unread',cursor='',omitted=0,reason='',updated=0,statements=0 WHERE state IN('failed','partial')").run();
   this.local.exec('COMMIT');
  }catch(e){this.local.exec('ROLLBACK');throw e;}
  this.enabled=yes;this.err=null;this.signal(true);this.schedule(10);
 }
 private plan(){
  this.stale=false;this.planned=Date.now();this.names=this.o.projectNames();
  const targets=new Map<string,Job>();
  const names=new Map<string,Set<string>>();
  const bound=this.o.workspace.prepare(`SELECT x.origin,x.profile,x.native_id,i.name FROM
   (SELECT * FROM work_item_session UNION SELECT * FROM work_item_takeover) x JOIN work_item i ON x.item_id=i.id`).all();
  for(const r of bound){const key=hash(r.origin,r.profile,r.native_id),set=names.get(key)??new Set<string>();set.add(String(r.name));names.set(key,set);}
  const normalize=(s:string)=>s.normalize('NFKC').trim().toLowerCase();
  const projects=new Map(this.names.map(n=>[normalize(n),n]));
  const sourceKeys=new Set(this.o.sources().map(s=>this.sourceKey(s)));
  const removeGrant=this.local.prepare('DELETE FROM steward_learn_grant WHERE key=?');
  for(const g of this.local.prepare('SELECT key,source_key FROM steward_learn_grant').all())
   if(!sourceKeys.has(String(g.source_key)))removeGrant.run(String(g.key)); // Removing a source revokes its extra body grant.
  for(const {src,active,grant} of this.allowedSources()){
   const rows=this.o.workspace.prepare('SELECT s.native_id,s.updated_at,s.compressed,s.archived,s.visibility,s.cwd '+fromLive).all(src.provider,src.profile,active);
   for(const r of rows){
    const nativeId=String(r.native_id),key=hash(grant,nativeId),refs=names.get(hash(src.provider,active,nativeId));
    const cwd=typeof r.cwd==='string'?r.cwd:'';
    const base=win32.isAbsolute(cwd)&&!cwd.startsWith('/')?win32.basename(cwd):posix.isAbsolute(cwd)?posix.basename(cwd):'';
    const weak=refs?.size?undefined:projects.get(normalize(base));
    const job={key,grant,src,provider:src.provider,profile:active,nativeId,ver:revision(r),archived:r.archived===1,
      hint:refs?.size===1?[...refs][0]:weak,weakHint:!!weak,truncated:r.visibility==='local-partial'};
    // A new or changed item can point at a new log page. Refresh filename inventory once, not once per session.
    if(!this.jobs.has(key)||this.jobs.get(key)?.ver!==job.ver)this.inventories.delete(grant);
    targets.set(key,job);
   }
  }
  for(const r of this.local.prepare("SELECT id FROM steward_message WHERE role='user'").all()){
   const id=String(r.id),key='s:'+id;
   targets.set(key,{key,grant:'steward',provider:'steward',profile:'',nativeId:id,ver:DISCOVERY_REVISION,archived:false});
  }
  this.local.exec('BEGIN IMMEDIATE');
  try{
   const put=this.local.prepare(`INSERT INTO steward_learn_job(job,provider,version,visible) VALUES(?,?,?,1)
    ON CONFLICT(job) DO UPDATE SET visible=1,version=excluded.version,
     state=CASE WHEN version<>excluded.version THEN 'unread' ELSE state END,
     cursor=CASE WHEN version<>excluded.version THEN '' ELSE cursor END,
     omitted=CASE WHEN version<>excluded.version THEN 0 ELSE omitted END,
     statements=CASE WHEN version<>excluded.version THEN 0 ELSE statements END,
     reason=CASE WHEN version<>excluded.version THEN '' ELSE reason END WHERE version<>excluded.version OR visible=0`);
   for(const j of targets.values())put.run(j.key,j.provider,j.ver);
   this.local.prepare("UPDATE steward_learn_job SET visible=0,state='unread',cursor='',omitted=0,statements=0,reason='' WHERE visible=1 AND job NOT IN (SELECT value FROM json_each(?))").run(JSON.stringify([...targets.keys()]));
   this.local.exec('COMMIT');this.jobs=targets;
  }catch(e){this.local.exec('ROLLBACK');this.stale=true;throw e;}
 }
 private permitted(j:Job,ticket:number){
  if(this.stopped||!this.enabled||this.epoch!==ticket)return false;
  if(this.setting.get()?.value!==1)return false;
  if(!j.src)return true;
  if(!this.o.sources().some(s=>s.provider===j.provider&&s.profile===j.src!.profile&&s.root===j.src!.root))return false;
  if(hash(this.sourceKey(j.src),j.profile)!==j.grant||!this.granted.get(j.grant))return false;
  const r=this.live.get(j.provider,j.src.profile,j.profile,j.nativeId);
  return !!r&&revision(r)===j.ver;
 }
 /** Headless: do not call start(); enable(true); while(await runOnce(256)) {}. One tick yields between chunks. */
 async runOnce(limit=12):Promise<boolean>{
  if(this.busy)return this.enabled&&!this.stopped;
  if(this.stopped||!this.enabled)return false;
  if(this.setting.get()?.value!==1){this.enabled=false;return false;}
  const ticket=this.epoch,start=Date.now();this.busy=true;
  let exhausted=false;
  try{
   if(this.stale||Date.now()-this.planned>=20000)this.plan();
   for(let i=0;i<Math.min(256,Math.max(1,limit));i++){
    if(ticket!==this.epoch||this.stopped||!this.enabled)break;
    if(i&&Date.now()-start>=(this.started?130:1200))break;
    const row=this.remaining.get();
    if(!row){exhausted=true;break;}
    const job=this.jobs.get(String(row.job)),cursor=String(row.cursor);
    if(!job||!this.permitted(job,ticket)){this.stale=true;break;}
    const check=()=>this.permitted(job,ticket);
    let texts:string[]=[],next='',done=true,partial=!!row.omitted||!!job.truncated,reason=String(row.reason);
    let failed=false,excluded=false;
    try{
     if(job.src){
      let inv=this.inventories.get(job.grant);
      if(!inv){
       const prepare:(src:SourceConfig,guard:()=>boolean,visible:(s:HistorySession)=>boolean)=>Promise<Inv>=this.o.prepare??prepareHistorySource;
       inv=await prepare(job.src,check,s=>{
        if(this.stopped||ticket!==this.epoch||s.provider!==job.provider||s.profile!==job.profile)return false;
        const j=this.jobs.get(hash(job.grant,s.nativeId));
        return !!j&&this.permitted(j,ticket);
       });
       if(!check()){this.stale=true;break;}this.inventories.set(job.grant,inv);
      }
      const r=await (this.o.read??readHistorySlice)(inv,{provider:job.src.provider,profile:job.profile,nativeId:job.nativeId,archived:job.archived},cursor,check);
      if(!check()){this.stale=true;break;}
      texts=r.texts;next=r.cursor;done=r.done;partial||=!!r.partial;
      if(r.error){failed=!r.partial;reason=r.error.slice(0,100);if(failed||!next)done=true;}
      if(done&&('excluded' in r&&r.excluded===true||r.error?.startsWith('非本人会话（'))){excluded=true;texts=[];failed=false;partial=false;}
      if(!done&&(!next||next===cursor)){failed=true;done=true;reason='未能推进读取位置';}
     }else{
      const msg=this.local.prepare("SELECT text FROM steward_message WHERE id=? AND role='user'").get(Number(job.nativeId));
      if(msg)texts=[String(msg.text)];else {this.stale=true;break;}
     }
    }catch{
     if(!check()){this.stale=true;break;}
     failed=true;reason='无法读取本地记录，请检查格式或目录权限';
    }
    if(!check()){this.stale=true;break;}
    if(failed)texts=[];
    const state=excluded?'excluded':failed?'failed':!done?'unread':partial?'partial':'done';
    if(partial&&!reason)reason='部分内容受格式、裁剪或范围限制';
    let added=0;
    const lookup=this.lookup??=new EvidenceLookup(this.local);
    this.local.exec('BEGIN IMMEDIATE');
    try{
     // A second worker or an interrupted upgrade cannot duplicate a completed cursor.
     if(this.local.prepare('SELECT 1 FROM steward_learn_job WHERE job=? AND '+whereLive).get(job.key,cursor,job.ver)){
      for(const text of texts){
       const hint=!job.weakHint||/(?:这个|这款|本|该)(?:项目|产品|作品|工具|应用)|\bthis (?:project|product|app|tool)\b/iu.test(text)?job.hint:undefined;
       const candidate=discoverMemories({role:'user',text,projectNames:this.names,projectHint:hint});
       for(const c of candidate){
        const source=(labels[job.provider]+(job.weakHint&&hint&&c.project===hint?' · 项目据目录推定':'')+' · '+job.nativeId).slice(0,180);
        added+=this.o.memory.add(c,source);
       }
       lookup.add(job.key,text,candidate);
      }
      this.local.prepare(`UPDATE steward_learn_job SET state=?,cursor=?,omitted=?,statements=statements+?,candidates=candidates+?,updated=?,reason=? WHERE job=?`)
       .run(state,done?'':next,+partial,texts.length,added,Date.now(),reason,job.key);
     }
     this.local.exec('COMMIT');
    }catch(e){this.local.exec('ROLLBACK');throw e;}
   }
   this.err=null;return !exhausted&&this.enabled&&!this.stopped;
  }finally{this.busy=false;this.signal();}
 }
 searchEvidence(query:string):{provider:Origin;profile:string;nativeId:string;title:string;strength:'完整短语'|'关键词匹配';matched:number}[]{
  if(this.stopped||!this.enabled||this.setting.get()?.value!==1||typeof query!=='string'||query.length>200)return [];
  if(this.stale||!this.planned||Date.now()-this.planned>=20000)this.plan();
  const index=this.lookup??=new EvidenceLookup(this.local);
  const out:{provider:Origin;profile:string;nativeId:string;title:string;strength:'完整短语'|'关键词匹配';matched:number}[]=[];
  for(const hit of index.query(query)){
   const j=this.jobs.get(hit.job);if(!j||!this.permitted(j,this.epoch))continue;
   if(j.src?.provider==='grokbot'&&!activeGrokProfile(j.src,j.profile))continue;
   const raw=j.src?this.o.workspace.prepare('SELECT s.title '+fromLive+' AND s.native_id=?').get(j.provider,j.src.profile,j.profile,j.nativeId)?.title:'总管对话 #'+j.nativeId;
   if(j.src===undefined&&!this.local.prepare("SELECT 1 FROM steward_message WHERE role='user' AND id=?").get(Number(j.nativeId)))continue;
   out.push({provider:j.provider,profile:j.profile,nativeId:j.nativeId,title:typeof raw==='string'&&raw.trim()?raw.trim().slice(0,100):labels[j.provider]+' 会话',
    strength:hit.exact?'完整短语':'关键词匹配',matched:hit.matched});
   if(out.length>=12)break;
  }
  return out;
 }
 projectMentions(term:string){
  const out:{provider:Provider;profile:string;nativeId:string}[]=[];
  if(this.stopped||!this.enabled||this.setting.get()?.value!==1||!term||term.length>100)return out;
  if(this.stale||!this.planned||Date.now()-this.planned>=20000)this.plan();
  const index=this.lookup??=new EvidenceLookup(this.local);
  for(const job of index.exactJobs(term)){
   const j=this.jobs.get(job);
   if(!j?.src||j.provider==='steward'||j.archived||!this.permitted(j,this.epoch))continue;
   if(j.provider==='grokbot'&&!activeGrokProfile(j.src,j.profile))continue;
   out.push({provider:j.provider,profile:j.profile,nativeId:j.nativeId});
  }
  return out;
 }
 /** A separate ledger (not the search index). Re-read only scoped sources, and reconstruct from the human-authored span itself. */
 async rebuildProjectHistory(project:string,sessions:readonly SessionRef[],ingest:(c:HistoryClaim)=>unknown,limit=4){
  const ticket=this.epoch,alive=()=>!this.stopped&&this.enabled&&ticket===this.epoch&&this.setting.get()?.value===1;
  if(!alive()||typeof project!=='string'||!project.trim()||project.length>120)return emptyHistoryCoverage(false);
  if(this.stale||!this.planned||Date.now()-this.planned>=20000)this.plan();
  const lookup=this.o.historyEvidence??(this.lookup??=new EvidenceLookup(this.local)),history=this.history??=new ProjectHistoryRebuild(this.local);
  const term=project.normalize('NFKC').trim().toLowerCase(),refs=new Set(sessions.map(s=>hash(s.provider,s.profile,s.nativeId)));
  const hits=new Set(lookup.exactJobs(project)),spec:HistoryJob[]=[];
  const msg=this.local.prepare("SELECT text FROM steward_message WHERE role='user' AND id=?");
  // The steward store has a persistent per-message ID but no authoritative message date in this schema.
  const spoken=this.local.prepare("SELECT id,text FROM steward_message WHERE role='user' AND instr(lower(text),?)>0").all(term);
  const noted=new Map(spoken.map(r=>['s:'+r.id,hash(String(r.text))]));
  for(const j of this.jobs.values()){
   if(j.src&&j.provider!=='steward'){
    if(!hits.has(j.key)&&!refs.has(hash(j.provider,j.profile,j.nativeId))&&j.hint?.normalize('NFKC').trim().toLowerCase()!==term)continue;
    if(!this.permitted(j,ticket))continue;
    spec.push({key:j.key,version:j.ver,ref:{provider:j.provider,profile:j.profile,nativeId:j.nativeId},generation:'history:'+j.grant,
     label:labels[j.provider],strong:!!j.hint&&!j.weakHint&&j.hint.normalize('NFKC').trim().toLowerCase()===term,truncated:!!j.truncated});
   }else if(j.provider==='steward'&&noted.has(j.key)){
    spec.push({key:j.key,version:noted.get(j.key)!,ref:null,generation:'history:steward:'+j.nativeId,
     label:'O 总管对话',strong:false,truncated:false});
   }
  }
  const current=(j:HistoryJob)=>{
   if(!alive())return false;const job=this.jobs.get(j.key);if(!job||!this.permitted(job,ticket))return false;
   if(!job.src){const row=msg.get(Number(job.nativeId));return !!row&&hash(String(row.text))===j.version;}
   return job.ver===j.version&&!!j.ref&&!this.historyForgotten(j.ref)&&(job.provider!=='grokbot'||activeGrokProfile(job.src,job.profile));
  };
  // This call's inventory can hold a one-session sliced projection temporarily, never across permissions, requests or restart.
  const inventories=new Map<string,Inv>();
  return history.step({project,enabled:true,names:[...this.names,project],jobs:spec,limit,alive,current,suppressed:(j,text)=>lookup.withheld(j.key,text),stamp:text=>lookup.turnStamp(text),ingest,
   read:async(j,cursor)=>{
    const job=this.jobs.get(j.key)!;
    if(!job.src)return {cursor:'',done:true,turns:safeHistoryUserLines(msg.get(Number(job.nativeId))?.text).map(text=>({text,ord:Number(job.nativeId),at:null}))};
    let inv=inventories.get(job.grant);
    if(!inv){
     const prepare=this.o.prepare??prepareHistorySource;
     // Do not traverse another history file for corroboration on the targeted path; native event and explicit provenance suffice.
     // Older CLI user-shaped records without corroboration remain partial; no fallback to title/assistant text.
     const scoped=new Set(spec.filter(s=>s.generation===j.generation).map(s=>s.ref?.nativeId));
     inv=await prepare(job.src,()=>current(j),undefined,s=>s.profile===job.profile&&scoped.has(s.nativeId));
     if(!current(j))throw Error('来源授权已变化');inventories.set(job.grant,inv);
    }
    return (this.o.read??readHistorySlice)(inv,{...j.ref!,archived:job.archived,withTurns:true},cursor,()=>current(j));
   }});
 }
 projectHistoryVisible(e:Pick<HistoricalEvidence,'kind'|'generation'|'anchor'> & {ref?:SessionRef;quote?:string}){
  if(this.stopped||!this.enabled||this.setting.get()?.value!==1)return false;
  if(this.stale||!this.planned||Date.now()-this.planned>=20000)this.plan();
  const history=this.history??=new ProjectHistoryRebuild(this.local);
  const lookup=this.o.historyEvidence??(this.lookup??=new EvidenceLookup(this.local));
  if(e.kind==='workspace'){
   const id=/^history:steward:([1-9]\d*)$/.exec(e.generation)?.[1];if(!id)return false;
   const row=this.local.prepare("SELECT text FROM steward_message WHERE id=? AND role='user'").get(Number(id));
   return !!row&&history.isCurrent('s:'+id,e.anchor,hash(String(row.text)),stamp=>lookup.withheldStamp('s:'+id,stamp));
  }
  const r=e.ref;if(!r||!e.generation.startsWith('history:'))return false;
  const job=this.jobs.get(hash(e.generation.slice(8),r.nativeId));
  return !!job?.src&&job.provider===r.provider&&job.profile===r.profile&&'history:'+job.grant===e.generation&&!this.historyForgotten(r)&&this.permitted(job,this.epoch)&&
   (job.provider!=='grokbot'||activeGrokProfile(job.src,job.profile))&&history.isCurrent(job.key,e.anchor,job.ver,stamp=>lookup.withheldStamp(job.key,stamp));
 }
 projectProgress(project:string):LocatedEvidence[]{
  if(this.stopped||!this.enabled||this.setting.get()?.value!==1||!project||project.length>100)return [];
  if(this.stale||!this.planned||Date.now()-this.planned>=20000)this.plan();
  this.lookup??=new EvidenceLookup(this.local);
  const out:LocatedEvidence[]=[], seen=new Set<string>();
  for(const row of this.local.prepare(`SELECT t.job,m.text FROM steward_memory m
    JOIN evidence_fact f ON f.fact=m.id JOIN evidence_turn t ON t.id=f.turn
    JOIN steward_learn_job j ON j.job=t.job AND j.visible=1 AND j.state IN('done','partial','unread')
    WHERE m.status='confirmed' AND m.kind='project' AND m.facet='progress' AND trim(m.project)=? COLLATE NOCASE
    ORDER BY m.updated DESC,t.id DESC LIMIT 150`).all(project.trim())){
   const j=this.jobs.get(String(row.job));
   if(!j?.src||j.provider==='steward'||seen.has(j.key)||!this.permitted(j,this.epoch))continue;
   if(j.provider==='grokbot'&&!activeGrokProfile(j.src,j.profile))continue;
   seen.add(j.key);out.push({provider:j.provider,profile:j.profile,nativeId:j.nativeId,text:String(row.text)});
  }
  return out;
 }
 status():LearningStatus{
  const providers=new Map<Origin,PCounts>();let statements=0,candidates=0,updated=0;
  const count={total:0,unread:0,done:0,partial:0,failed:0,excluded:0};
  const permitted=this.stopped?[]:this.allowedSources().map(s=>s.src.provider);
  for(const row of this.local.prepare('SELECT provider,state,count(*) n,sum(statements) s,sum(candidates) c,max(updated) u FROM steward_learn_job WHERE visible=1 GROUP BY provider,state').all()){
   const provider=row.provider as Origin,state=row.state as 'unread'|'done'|'partial'|'failed'|'excluded',n=Number(row.n);
   const p=providers.get(provider)??{provider,total:0,unread:0,done:0,partial:0,failed:0,excluded:0};p.total+=n;p[state]+=n;providers.set(provider,p);
   count.total+=n;count[state]+=n;statements+=Number(row.s);candidates+=Number(row.c);updated=Math.max(updated,Number(row.u));
  }
  const gaps=this.local.prepare("SELECT provider,reason,count(*) n FROM steward_learn_job WHERE visible=1 AND state IN('partial','failed') GROUP BY provider,reason ORDER BY n DESC LIMIT 16").all()
   .map(r=>({provider:r.provider as Origin,reason:String(r.reason),count:Number(r.n)}));
  return {enabled:this.enabled,running:this.busy,...count,providers:[...providers.values()],statements,candidates,
   updatedAt:updated||null,error:this.err,permitted:[...new Set(permitted)],gaps};
 }
}
