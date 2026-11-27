import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, opendirSync, readSync, renameSync, unlinkSync } from 'node:fs';
import type { BigIntStats, Dir } from 'node:fs';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { parseTaskSettlement, SETTLEMENT_MARKER, TaskSettlementStore } from './task-settlement.mjs';

// These are direct self-reports, not authenticated native transcript events.
export const SETTLEMENT_INBOX_PROVIDERS = ['grokbot','claude','antigravity','claude-code','cursor','opencode','hermes','cline','openclaw','trae-cn','other'] as const;
export const SETTLEMENT_INBOX_PROFILE = 'agent-inbox:v1';
const allowed = new Set<string>(SETTLEMENT_INBOX_PROVIDERS);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sessionId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const otherId = /^[A-Za-z][A-Za-z0-9_-]{0,39}:[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const secret = /(?:^|[^A-Za-z0-9])(?:sk-|gh[pousr]_)[A-Za-z0-9_-]{14,}/i;
const sizeLimit = 16*1024;
export type InboxStatus = {provider:string;enabled:boolean;path:string;received:number;rejected:number;lastError:string|null};
type Enrollment = {provider:string;enabled:number;generation:string;identity:string;received:number;rejected:number;last_error:string|null};
type Incoming = {session_id:string;card:string};
type Receipt = {event:string;kind:'received'|'duplicate'|'rejected';reason:string|null};
const pathError='收件目录不存在、已被替换或含链接；请停用并重新授权。';
const retryError='收件暂未完成；投件保留，将在下次刷新重试。';
const badFile='已隔离：仅接受不含链接且不超过 16 KiB 的普通文件。';
const badCard='已隔离：需要合规的七行结算卡，不能代填人类评分。';
const badObject='已隔离：投件不是约定的 UTF-8 JSON，或含有额外字段、无效会话编号。';
const badNamespace='已隔离：其他 Agent 的会话编号需要带工具标识，例如 my-bot:session-7。';
const conflict='已隔离：任务号和返工版本与已收卡片冲突；原卡未被改动。';
const noent=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
const stat=(p:string)=>lstatSync(p,{bigint:true});
const key=(s:BigIntStats)=>[s.dev,s.ino,s.birthtimeNs].join(':');
function same(a:BigIntStats,b:BigIntStats){return key(a)===key(b)&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;}
function chain(p:string,create=false):string {
  // No recursive mkdir across unknown links; inspect every existing ancestor.
  const root=parse(p).root,segments=p.slice(root.length).split(/[\\/]/).filter(Boolean),ids:string[]=[];
  let cursor=root;
  for(const seg of segments){
    cursor=join(cursor,seg);
    let s:BigIntStats;
    try{s=stat(cursor);}catch(e){if(!create||!noent(e))throw e;mkdirSync(cursor,{mode:0o700});s=stat(cursor);}
    if(!s.isDirectory()||s.isSymbolicLink()||!s.ino)throw Error(pathError);
    ids.push(key(s));
  }
  return ids.join('/');
}
function decode(data:Buffer):Incoming|null {
  let v;
  try{v=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data));}catch{return null;}
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='card,session_id,v'||v.v!==1||
    typeof v.card!=='string'||typeof v.session_id!=='string'||!sessionId.test(v.session_id)||secret.test(v.session_id))return null;
  return {session_id:v.session_id,card:v.card.replace(/\r\n/g,'\n').replace(/\n$/,'')};
}
export class SettlementInbox {
  private readonly root:string;
  private readonly cursors=new Map<string,Dir>();
  private closed=false;
  constructor(private readonly db:DatabaseSync,private readonly store:TaskSettlementStore,root:string) {
    if(!isAbsolute(root)||resolve(root)===parse(root).root||(process.platform==='win32'&&!/^[A-Za-z]:[\\/]/.test(root)))throw Error('收件箱必须使用本机工作区的绝对目录。');
    this.root=resolve(root);
    db.exec(`CREATE TABLE IF NOT EXISTS all_task_inbox_registration(
      provider TEXT PRIMARY KEY,enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),generation TEXT NOT NULL,identity TEXT NOT NULL,
      received INTEGER NOT NULL DEFAULT 0,rejected INTEGER NOT NULL DEFAULT 0,last_error TEXT) STRICT;
      CREATE TABLE IF NOT EXISTS all_task_inbox_receipt(
        generation TEXT NOT NULL,event TEXT NOT NULL,kind TEXT NOT NULL,reason TEXT,digest TEXT,
        conflict_seen INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(generation,event)) STRICT;`);
  }
  private row(p:string):Enrollment|undefined{return this.db.prepare('SELECT * FROM all_task_inbox_registration WHERE provider=?').get(p) as Enrollment|undefined;}
  private path(p:string,r?:Enrollment){return r&&uuid.test(r.generation)?join(this.root,p,r.generation):join(this.root,p);}
  status():InboxStatus[]{return SETTLEMENT_INBOX_PROVIDERS.map(provider=>{
    const r=this.row(provider);return {provider,enabled:r?.enabled===1,path:this.path(provider,r),received:Number(r?.received??0),rejected:Number(r?.rejected??0),lastError:r?.last_error??null};
  });}
  private release(p:string){const d=this.cursors.get(p);if(d){this.cursors.delete(p);try{d.closeSync();}catch{/* already closed */}}}
  close(){this.closed=true;for(const p of this.cursors.keys())this.release(p);}
  setEnabled(provider:string,enabled:boolean):void{
    if(this.closed)throw Error('收件箱已关闭。');
    if(!allowed.has(provider)||typeof enabled!=='boolean')throw Error('无效的投递来源或授权。');
    const r=this.row(provider);
    if((r?.enabled===1)===enabled)return;
    this.release(provider);
    if(!enabled&&r){
      this.db.prepare('UPDATE all_task_inbox_registration SET enabled=0,last_error=NULL WHERE provider=?').run(provider);
      // Preserve previously queued files offline, while invalidating the old sender.
      const old=this.path(provider,r);
      try{if(uuid.test(r.generation)&&chain(old)===r.identity)renameSync(old,join(dirname(old),'paused-'+r.generation));}
      catch{/* The database revocation already applies, even for a missing or open directory. */}
      return;
    }
    const generation=randomUUID(),base=join(this.root,provider),folder=join(base,generation);
    chain(base,true);mkdirSync(folder,{mode:0o700});const identity=chain(folder);
    this.db.prepare(`INSERT INTO all_task_inbox_registration(provider,enabled,generation,identity) VALUES(?,1,?,?)
      ON CONFLICT(provider) DO UPDATE SET enabled=1,generation=excluded.generation,identity=excluded.identity,last_error=NULL`).run(provider,generation,identity);
  }
  // All local I/O per call is bounded; no concurrent awaits while SQLite savepoints
  // are open. A directory cursor avoids starvation behind .tmp or unrelated files.
  async drain():Promise<void>{
    if(this.closed)return;
    for(const provider of SETTLEMENT_INBOX_PROVIDERS){
      const r=this.row(provider);if(!r?.enabled)continue;
      const folder=this.path(provider,r);
      try{
        if(!uuid.test(r.generation)||chain(folder)!==r.identity)throw Error(pathError);
      }catch{this.release(provider);this.fail(provider,pathError);continue;}
      try{
        const d=this.cursors.get(provider)??opendirSync(folder);this.cursors.set(provider,d);
        let count=0,retry=false;
        for(let scanned=0;scanned<96&&count<12;scanned++){
          const ent=d.readSync();if(!ent){this.release(provider);break;}
          if(!ent.name.endsWith('.json')||!uuid.test(ent.name.slice(0,-5)))continue;
          count++;
          try{this.ingest(folder,r,ent.name);}
          catch(e){
            if(noent(e))continue;
            if(e instanceof Error&&e.message===pathError)throw e;
            // A locked/still-writing item must not block another independent
            // delivery that happens to sort after it in this source.
            retry=true;
          }
        }
        if(retry)this.fail(provider,retryError);
        else this.db.prepare('UPDATE all_task_inbox_registration SET last_error=NULL WHERE provider=? AND last_error IN (?,?)').run(provider,pathError,retryError);
      }catch{this.release(provider);this.fail(provider,retryError);}
    }
  }
  private fail(p:string,msg:string){this.db.prepare('UPDATE all_task_inbox_registration SET last_error=? WHERE provider=? AND (last_error IS NULL OR last_error<>?)').run(msg,p,msg);}
  private ingest(folder:string,r:Enrollment,name:string){
    if(chain(folder)!==r.identity)throw Error(pathError);
    const p=join(folder,name),s=stat(p),event=name.slice(0,-5).toLowerCase();
    // Write the accounting + canonical card + receipt in one transaction BEFORE
    // removing the file. Replays after a crash neither duplicate nor double-count.
    const old=this.db.prepare('SELECT kind,digest,conflict_seen FROM all_task_inbox_receipt WHERE generation=? AND event=?').get(r.generation,event);
    if(!old||(old.kind!=='rejected'&&old.conflict_seen!==1)){
      let payload:Incoming|null=null,reason:string|null=null;
      if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.size<=0n||s.size>BigInt(sizeLimit))reason=badFile;
      else {
        const fd=openSync(p,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
        try{
          if(!same(s,fstatSync(fd,{bigint:true})))throw Error(retryError);
          const buf=Buffer.alloc(Number(s.size)),bytes=readSync(fd,buf,0,buf.length,0);
          if(bytes!==buf.length||!same(s,fstatSync(fd,{bigint:true})))throw Error(retryError);
          payload=decode(buf);
          if(!payload)reason=badObject;
          else if(r.provider==='other'&&!otherId.test(payload.session_id))reason=badNamespace;
          else if(payload.card.length>2400||!payload.card.startsWith(SETTLEMENT_MARKER)||payload.card.split('\n').length!==7||!parseTaskSettlement(payload.card))reason=badCard;
        }finally{closeSync(fd);}
      }
      if(chain(folder)!==r.identity||!same(s,stat(p)))throw Error(retryError);
      const digest=payload&&!reason?createHash('sha256').update(JSON.stringify([payload.session_id,payload.card])).digest('hex'):null;
      this.db.exec('SAVEPOINT inbox_item');
      try{
        if(old){
          // A reused transport id may not move an already-rated card to another
          // session or silently replace its payload. Record at most one warning.
          if(old.digest!==digest){
            this.db.prepare('UPDATE all_task_inbox_receipt SET conflict_seen=1,reason=? WHERE generation=? AND event=?').run(conflict,r.generation,event);
            this.db.prepare('UPDATE all_task_inbox_registration SET rejected=rejected+1,last_error=? WHERE provider=?').run(conflict,r.provider);
          }
        }else{
        let kind:Receipt['kind']='rejected';
        if(!reason&&payload){
          const got=this.store.capture({provider:r.provider,profile:SETTLEMENT_INBOX_PROFILE,nativeId:payload.session_id,eventId:event,at:Date.now(),role:'assistant',final:true,text:payload.card});
          if(got)kind=got.inserted?'received':'duplicate';else reason=conflict;
        }
        this.db.prepare('INSERT INTO all_task_inbox_receipt(generation,event,kind,reason,digest) VALUES(?,?,?,?,?)').run(r.generation,event,kind,reason,digest);
        this.db.prepare(`UPDATE all_task_inbox_registration SET received=received+?,rejected=rejected+?,last_error=COALESCE(?,last_error) WHERE provider=?`)
          .run(kind==='received'?1:0,kind==='rejected'?1:0,reason,r.provider);
        }
        this.db.exec('RELEASE inbox_item');
      }catch(e){this.db.exec('ROLLBACK TO inbox_item; RELEASE inbox_item');throw e;}
    }
    // No raw invalid contents in quarantine; retain only the reason/receipt.
    // Never unlink directories, symlinks or hard links (including foreign files).
    if(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&chain(folder)===r.identity&&same(s,stat(p)))unlinkSync(p);
  }
}
