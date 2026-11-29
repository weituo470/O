import {createHash,randomUUID} from 'node:crypto';
import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {record,type SourceConfig} from './sources/contracts.mjs';
import {ScopedDisk,localIO} from './sources/disk.mjs';
import {locateSettlementLog,verifySettlementHeader,withoutCodexCitations} from './settlement-collector.mjs';
import {parseTaskSettlement,SETTLEMENT_MARKER,type TaskSettlementStore} from './task-settlement.mjs';
import {parseNativeRating} from './native-task-rating.mjs';
import type {CodexAutoStatus} from '../shared/settlements.js';

export const isCodexRatingThread=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(x);
const eid=(x:unknown):x is string=>typeof x==='string'&&/^[\da-z][\w:-]{0,179}$/iu.test(x);
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const sourceKey=(s:SourceConfig)=>sha(JSON.stringify([s.profile,process.platform==='win32'?resolve(s.root).toLowerCase():resolve(s.root)]));
const maxDelta=12*1024*1024, maxLine=4*1024*1024, windowMs=30*60_000;
type Card={eventId:string;at:number;text:string;key:string;revision:number};
type Rating={eventId:string;cardEvent:string;at:number;score:number};
type Projection={cards:Card[];ratings:Rating[];unmatched:number;blocked:boolean};
type RootTurn={id:string;composer:boolean;users:number};
const date=(v:unknown)=>typeof v==='string'?Date.parse(v):NaN;
const wireText=(value:unknown,kind:string)=>Array.isArray(value)&&value.length===1&&value[0]?.type===kind&&typeof value[0].text==='string'?value[0].text as string:null;

/** New, contiguous records only. A final is a phase-tagged output corroborated
 * by its own root completion, and a rating is a composer-authored native user
 * block (never a response quoting the user, a hook, or a tool result). */
export function projectCodexRatings(bytes:Uint8Array, since:number, now:number):Projection {
  const out:Projection={cards:[],ratings:[],unmatched:0,blocked:false};
  const emptyBlocked=():Projection=>({cards:[],ratings:[],unmatched:0,blocked:true});
  const buf=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let turn:RootTurn|null=null,lastCard:Card|null=null;
  let final:{id:string;text:string}|null=null, lastOrdinal=-1;
  const seenUsers=new Set<string>();
  for(let i=0;i<buf.length;){
    const end=buf.indexOf(10,i);if(end<0)break; // wait for persisted complete line
    if(end===i){i++;continue;}
    if(end-i>maxLine)return emptyBlocked();
    let r;try{r=record(JSON.parse(buf.subarray(i,end).toString('utf8')));}catch{return emptyBlocked();}
    i=end+1;if(!r)return emptyBlocked();
    if(typeof r.ordinal==='number'){
      if(!Number.isSafeInteger(r.ordinal)||r.ordinal<=lastOrdinal)return emptyBlocked();
      lastOrdinal=r.ordinal;
    }
    const p=record(r.payload);if(!p)continue;
    const at=date(r.timestamp);
    if((!Number.isFinite(at)||at>=since)&&(r.type==='compacted'||
      r.type==='event_msg'&&['thread_rolled_back','history_reset','turn_rolled_back'].includes(String(p.type))))return emptyBlocked();
    if(!Number.isSafeInteger(at)||at<since||at>now+60_000)continue;
    if(r.type==='event_msg'){
      if(p.type==='task_started'||p.type==='turn_started'){
        const a=record(p.turn_attribution);
        if(!eid(p.turn_id)||p.root_turn_id!==p.turn_id){turn=null;final=null;lastCard=null;continue;}
        if(turn){lastCard=null;} // missing a prior terminal event makes adjacency unsafe
        turn={id:p.turn_id,composer:!!a&&a.turn_trigger==='composer'&&a.turn_id===p.turn_id&&a.root_turn_id===p.turn_id&&
          a.parent_turn_id==null&&a.initiating_agent_path==null,users:0};
        final=null;
      }else if(p.type==='turn_aborted'||p.type==='task_aborted'){
        turn=null;final=null;lastCard=null;
      }else if(p.type==='task_complete'||p.type==='turn_complete'){
        lastCard=null;
        if(final&&eid(p.turn_id)&&p.turn_id===p.root_turn_id&&final.id===p.turn_id&&(!turn||turn.id===p.turn_id)&&
          !p.error&&typeof p.last_agent_message==='string'&&p.last_agent_message.trimEnd()===final.text){
          const text=withoutCodexCitations(final.text), start=text.indexOf(SETTLEMENT_MARKER);
          const card=start>=0&&text.indexOf(SETTLEMENT_MARKER,start+1)<0?parseTaskSettlement(text):null;
          if(card){
            lastCard={eventId:'codex-turn:'+p.turn_id,at,text:text.slice(start).trimEnd(),key:card.taskKey,revision:card.reworks+1};
            out.cards.push(lastCard);
          }
        }
        turn=null;final=null;
      }
      continue;
    }
    if(r.type!=='response_item'||p.type!=='message')continue;
    const meta=record(p.internal_chat_message_metadata_passthrough);
    if(p.role==='assistant'){
      if(p.phase==='final_answer'&&p.status==='completed'&&eid(meta?.turn_id)&&(!turn||turn.id===meta.turn_id)){
        const text=wireText(p.content,'output_text');
        if(text&&text.length<=120_000)final={id:meta.turn_id,text:text.trimEnd()};
      }
      continue;
    }
    if(p.role!=='user')continue;
    const parts=meta?.content_item_metadata;
    const tagged=Array.isArray(parts)&&parts.length>=1&&parts.some(x=>x?.provenance?.type==='user');
    if(!tagged)continue; // harness/developer inputs do not become human evidence
    const cardAdjacent=lastCard;lastCard=null;
    if(!turn?.composer||meta?.turn_id!==turn.id)continue;
    turn.users++;
    if(turn.users!==1||!eid(p.id)||seenUsers.has(p.id)||!Array.isArray(parts)||parts.length!==1)continue;
    seenUsers.add(p.id);
    const vote=parseNativeRating(wireText(p.content,'input_text'));if(!vote)continue;
    const hits=vote.key?out.cards.filter(c=>c.key===vote.key&&(!vote.revision||c.revision===vote.revision)):
      out.cards.filter(c=>at-c.at<=windowMs);
    const match=hits.length===1&&(vote.key||hits[0]===cardAdjacent)?hits[0]:null;
    if(!match){out.unmatched++;continue;}
    out.ratings.push({eventId:'codex-user:'+p.id,cardEvent:match.eventId,at,score:vote.score});
  }
  return out;
}
if(!isMainThread&&workerData?.task==='codex-native-ratings'){
  try{parentPort!.postMessage(projectCodexRatings(workerData.bytes,workerData.since,workerData.now));}
  catch{parentPort!.postMessage(null);}
}
function worker(bytes:Buffer,since:number,now:number):Promise<Projection>{
  const w=new Worker(new URL(import.meta.url),{execArgv:[],workerData:{task:'codex-native-ratings',bytes,since,now},resourceLimits:{maxOldGenerationSizeMb:90}});
  return new Promise((ok,no)=>{
    const timer=setTimeout(()=>{void w.terminate();no(Error('budget'));},4200);
    w.once('message',p=>{clearTimeout(timer);if(p&&Array.isArray(p.cards))ok(p);else no(Error('projection'));});
    w.once('error',()=>{clearTimeout(timer);no(Error('worker'));});
    w.once('exit',()=>{clearTimeout(timer);no(Error('exit'));});
  });
}

type Candidate={source:SourceConfig;nativeId:string;updatedAt:string};
type Grant={generation:string;scope:string;profile:string;thread:string;file:string;identity:string;offset:number;since:number;skipFirst:number};
type NativeFD=Awaited<ReturnType<typeof open>>;
async function read(fd:NativeFD,pos:number,n:number){
  const bytes=Buffer.alloc(n);let got=0;
  while(got<n){const r=await fd.read(bytes,got,n-got,pos+got);if(!r.bytesRead)throw Error('file changed');got+=r.bytesRead;}
  return bytes;
}
const identity=(i:{dev:bigint;ino:bigint})=>i.dev+':'+i.ino;
const exact=(i:{dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint})=>[i.dev,i.ino,i.size,i.mtimeNs,i.ctimeNs].join(':');
function header(bytes:Buffer,id:string){
  const first=verifySettlementHeader(bytes,'codex',id,true);
  const p=record(record(JSON.parse(bytes.subarray(0,first).toString('utf8')))?.payload);
  if(!p||p.thread_source!=='user'||p.session_id!==id||p.account_scoped!==true||!['vscode','appServer','app_server','cli'].includes(String(p.source)))
    throw Error('Only the native account-scoped root format is supported');
  if(!eid(p.creator_user_id)||!eid(p.creator_account_id))throw Error('ambiguous account');
  return sha(JSON.stringify([p.id,p.session_id,p.source,p.creator_user_id,p.creator_account_id]));
}

export class CodexRatingCollector {
  private stopped=false;
  private flight?:Promise<{cards:number;ratings:number}>;
  private mark='';private checkedAt:number|null=null;
  private state:CodexAutoStatus['state']='waiting';
  private unmatched=0;
  constructor(private db:DatabaseSync,private store:TaskSettlementStore,
    private readonly choose:(thread:string)=>Candidate|null,private readonly available:()=>boolean,
    private readonly now=Date.now){
    db.exec(`CREATE TABLE IF NOT EXISTS codex_task_rating_grant (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1),generation TEXT NOT NULL,scope TEXT NOT NULL,profile TEXT NOT NULL,
      thread TEXT NOT NULL,file TEXT NOT NULL,identity TEXT NOT NULL,offset INTEGER NOT NULL,since INTEGER NOT NULL,skipFirst INTEGER NOT NULL
    ) STRICT`);
  }
  private grant(){return this.db.prepare('SELECT generation,scope,profile,thread,file,identity,offset,since,skipFirst FROM codex_task_rating_grant WHERE singleton=1').get() as Grant|undefined;}
  status():CodexAutoStatus{
    const g=this.grant();
    return {available:this.available(),enabled:!!g,thread:g?.thread??null,since:g?.since??null,lastChecked:this.checkedAt,
      state:g?(!this.choose(g.thread)?'scope-changed':this.state):'off',unmatched:this.unmatched};
  }
  async start(id:unknown){
    if(this.stopped||!isCodexRatingThread(id))throw Error('请填写完整的 Codex 原会话 ID。');
    if(this.grant())throw Error('请先停止当前 Codex 会话的自动评分。');
    const c=this.choose(id);if(!c)throw Error('未找到当前已授权、未归档的 Codex 会话。');
    const still=()=>!this.stopped&&!!this.choose(id)&&sourceKey(this.choose(id)!.source)===sourceKey(c.source);
    let loc;try{loc=await locateSettlementLog(c.source,c,still);}catch{loc=null;}
    if(!loc||loc.z||!still())throw Error('找不到唯一的原生未压缩会话日志。此试点不读取转存或压缩历史。');
    const disk=new ScopedDisk(c.source.root,localIO),path=loc.path, mark=disk.checkFile(path).fingerprint;
    const f=await open(path,'r');
    let size:number,stamp:string,skip:number;
    try{
      const stat=await f.stat({bigint:true});if(exact(stat)!==mark)throw Error('日志已变化，请重试。');
      size=Number(stat.size);
      let h:string;try{h=header(await read(f,0,Math.min(size,64*1024)),id);}
      catch{throw Error('无法核实此 Codex 日志的原会话与账号范围。');}
      skip=size>0&&!(await read(f,size-1,1)).equals(Buffer.from('\n'))?1:0;
      stamp=h+':'+identity(stat);
    }finally{await f.close();}
    if(!still()||this.grant())throw Error('当前会话范围发生变化，请重新选择。');
    this.db.prepare('INSERT INTO codex_task_rating_grant VALUES (1,?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(),sourceKey(c.source),c.source.profile,id,path,stamp,size,Math.trunc(this.now()),skip);
    this.mark='';this.state='waiting';this.checkedAt=null;this.unmatched=0;
  }
  pause(){if(!this.stopped)this.db.prepare('DELETE FROM codex_task_rating_grant').run();this.mark='';this.state='off';this.unmatched=0;}
  stop(){this.stopped=true;}
  forget(profile:string,id:string){const g=this.grant();if(g?.profile===profile&&g.thread===id)this.pause();}
  refresh(){
    if(this.stopped)return Promise.resolve({cards:0,ratings:0});
    return this.flight??=this.run().finally(()=>{this.flight=undefined;});
  }
  private async run(){
    const result={cards:0,ratings:0},g=this.grant();if(!g)return result;
    const c=this.choose(g.thread);
    const current=()=>!this.stopped&&this.grant()?.generation===g.generation&&
      !!this.choose(g.thread)&&sourceKey(this.choose(g.thread)!.source)===g.scope;
    if(!c||sourceKey(c.source)!==g.scope){this.state='scope-changed';return result;}
    this.checkedAt=this.now();
    try{
      const disk=new ScopedDisk(c.source.root,localIO), mark=disk.checkFile(g.file).fingerprint;
      if(this.mark===mark)return result;
      let projected:Projection;
      const f=await open(g.file,'r');
      try{
        const st=await f.stat({bigint:true}),sz=Number(st.size);
        if(!current()||mark!==exact(st))return result;
        const h=header(await read(f,0,Math.min(sz,64*1024)),g.thread);
        if(h+':'+identity(st)!==g.identity||sz<g.offset){this.state='scope-changed';return result;}
        if(sz-g.offset>maxDelta){this.state='unsupported';return result;}
        if(sz===g.offset){this.state='waiting';return result;}
        let bytes=await read(f,g.offset,sz-g.offset);
        if(g.skipFirst){
          const first=bytes.indexOf(10);if(first<0)return result;bytes=bytes.subarray(first+1);
        }
        projected=await worker(bytes,g.since,this.now());
        if(!current()||exact(await f.stat({bigint:true}))!==mark||disk.checkFile(g.file).fingerprint!==mark)return result;
      }finally{await f.close();}
      if(!current())return result;
      this.mark=mark;this.unmatched=projected.unmatched;
      if(projected.blocked){
        // Freeze on the first detected history edit; a later append must not
        // revive provisional evidence under the old authorization.
        this.state='unsupported';
        return result;
      }
      if(this.state==='unsupported')return result;
      const verified=new Set<string>();
      this.db.exec('SAVEPOINT codex_native_batch');
      try{
        for(const card of projected.cards){
          const s=this.store.capture({...card,provider:'codex',profile:g.profile,nativeId:g.thread,role:'assistant',final:true});
          if(s){verified.add(card.eventId);if(s.inserted)result.cards++;}
        }
        for(const rating of projected.ratings)if(verified.has(rating.cardEvent)&&this.store.rateFromNative({...rating,
          provider:'codex',profile:g.profile,nativeId:g.thread,notBefore:g.since}))result.ratings++;
        this.db.exec('RELEASE codex_native_batch');
      }catch(e){this.db.exec('ROLLBACK TO codex_native_batch; RELEASE codex_native_batch');throw e;}
      this.state='watching';
    }catch{
      if(current())this.state='unsupported';
      return {cards:0,ratings:0};
    }
    return result;
  }
}
