import {createHash,randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {record,type SourceConfig} from './sources/contracts.mjs';
import {ScopedDisk,localIO} from './sources/disk.mjs';
import {activeGrokProfile,grokCacheFileName} from './sources/grokbot.mjs';
import {parseTaskSettlement,SETTLEMENT_MARKER,type TaskSettlementStore} from './task-settlement.mjs';
import type {GrokAutoStatus} from '../shared/settlements.js';
import {parseNativeRating as parseGrokRating} from './native-task-rating.mjs';
export {parseGrokRating};

const prefix='sand.client.slice.';
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,119}$/u.test(v)&&!v.startsWith('optimistic:');
const taskKey=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u.test(v);
const ts=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<8.64e15;
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const scope=(s:SourceConfig)=>sha(JSON.stringify([s.profile,process.platform==='win32'?resolve(s.root).toLowerCase():resolve(s.root)]));
const botLimit=100, cap=1024*1024, windowMs=30*60*1000;
const candidateEvent=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,149}$/u.test(v)&&!v.startsWith('optimistic:');
type Bot={id:string;session:string;label:string};
type Grant={source:string;profile:string;bot:string;session:string;since:number;generation:string};
type Delivery={eventId:string;at:number;text:string};
type Vote={eventId:string;cardEvent:string;at:number;score:number};
type Projection={cards:Delivery[];ratings:Vote[];unmatched:number;uncertain?:boolean};
const noProjection=():Projection=>({cards:[],ratings:[],unmatched:0});

const noItems=(v:unknown)=>v==null||Array.isArray(v)&&v.length===0;
const core=(x:Record<string,unknown>)=>x.fromAgent==null&&x.toAgent==null&&x.fromUser==null&&x.author==null&&x.channelSender==null&&
  (x.channel==null||x.channel==='grok-bot'||x.channel==='desktop')&&x.branched!==true&&x.authoredThreadRootId==null&&
  x.isDeleted!==true&&x.deleted!==true&&x.deletedAt==null&&x.reverted!==true&&x.rollback!==true&&
  x.streaming!==true&&x.isStreaming!==true&&x.file_name==null&&noItems(x.images)&&noItems(x.attachments);

/** Accept only a native desktop, owner-only main conversation (both roster
 * and transcript agree on session). The projection returns no user text. */
export function projectGrokRatings(raw:unknown, session:string, since:number, now:number):Projection{
  const outer=record(raw),v=record(outer?.value);
  if(outer?.schemaVersion!==1||v?.sessionId!==session||!Array.isArray(v.entries)||
    v.entries.length>240||!ts(v.persistedAt)||v.persistedAt>now+60_000||
    !Object.hasOwn(v,'acceptedSequenceHint')||!Number.isSafeInteger(v.acceptedSequenceHint)||
    (v.cloudAgentPeerIds!=null&&!Array.isArray(v.cloudAgentPeerIds)))throw Error('shape');
  const high=Number(v.acceptedSequenceHint), out=noProjection();
  const previous=Number(v.precedingTimestampMs??0);
  if(!Number.isFinite(previous)||previous<0)throw Error('shape');
  const parsed:{entry:string;at:number;delivery?:ReturnType<typeof parseTaskSettlement>;owner?:ReturnType<typeof parseGrokRating>;reply?:string}[]=[];
  const seen=new Set<string>();
  let ordered=true,lastSeq=-1,lastAt=0;
  for(const raw of v.entries){
    const x=record(raw);
    if(!x)throw Error('shape');
    if(x.kind==='event'&&['thread-rolled-back','rollback','reset','transcript-reset'].includes(String(record(x.event)?.type)))throw Error('rollback');
    // Non-chat activity is never vote evidence. A visible attachment/message
    // is a boundary, as is an ambiguous or in-flight visible message.
    if(x.kind!=='message'&&x.kind!=='send-message'&&x.kind!=='user-attachment')continue;
    if(!ts(x.timestampMs)||!candidateEvent(x.id)||!Number.isSafeInteger(x.seq)||Number(x.seq)<=0||
      Number(x.seq)>high||x.timestampMs>now+60_000){ordered=false;continue;}
    const at=x.timestampMs, seq=Number(x.seq);
    if(seen.has(x.id)||seq<=lastSeq||at<lastAt)ordered=false;
    seen.add(x.id);lastSeq=seq;lastAt=at;
    if(at<since)continue;
    const p:typeof parsed[number]={entry:x.id,at};
    if(core(x)){
      const reply=record(x.message);
      const text=x.kind==='message'&&x.role==='assistant'?x.content:x.kind==='send-message'&&reply?.type==='text'&&noItems(reply.attachments)&&noItems(reply.images)?reply.content:null;
      if(typeof text==='string'&&text.length<=120_000){
        const normalized=text.replace(/\r\n/g,'\n').trimEnd(), first=normalized.indexOf(SETTLEMENT_MARKER);
        const delivery=first>=0&&normalized.indexOf(SETTLEMENT_MARKER,first+1)<0?parseTaskSettlement(normalized):null;
        if(delivery){
          p.delivery=delivery;out.cards.push({eventId:'grok-entry:'+x.id,at,text:normalized.slice(first)});
        }
      }else if(x.kind==='message'&&x.role==='user'){
        p.owner=parseGrokRating(x.content);
        // Ignore display quotes. Only the native reference can target a card.
        if(x.replyTo!=null){
          if(candidateEvent(x.replyTo))p.reply=x.replyTo;
          else p.owner=null;
        }else if(x.replyQuote!=null)p.owner=null;
      }
    }
    parsed.push(p);
  }
  // A fork, duplicate ID or unverified stream ordering can't identify ratings.
  if(!ordered){out.unmatched=parsed.filter(p=>p.owner).length;out.cards=[];out.uncertain=true;return out;}
  for(let n=0;n<parsed.length;n++){
    const p=parsed[n], vote=p.owner;if(!vote)continue;
    const prior=parsed.slice(0,n).filter(x=>x.delivery);
    let match:typeof parsed[number]|undefined;
    if(p.reply){
      const r=prior.find(x=>x.entry===p.reply);
      if(r&&(!vote.key||vote.key===r.delivery?.taskKey)&&(!vote.revision||vote.revision===Number(r.delivery?.reworks)+1))match=r;
    }else if(vote.key){
      const hits=prior.filter(x=>x.delivery?.taskKey===vote.key&&(!vote.revision||vote.revision===x.delivery.reworks+1));
      if(hits.length===1&&(!previous||previous<=since))match=hits[0];
    }else{
      const fresh=prior.filter(x=>p.at-x.at<=windowMs);
      if(fresh.length===1&&parsed[n-1]===fresh[0]&&(!previous||previous<=Math.max(since,p.at-windowMs)))match=fresh[0];
    }
    if(!match){out.unmatched++;continue;}
    out.ratings.push({eventId:'grok-entry:'+p.entry,cardEvent:'grok-entry:'+match.entry,at:p.at,score:vote.score});
  }
  return out;
}

function readStable(d:ScopedDisk,p:string,max:number) {
  const mark=d.checkFile(p).fingerprint;
  if(Number(mark.split(':')[2])>max)throw Error('limit');
  const {bytes}=d.prefix(p,max);
  if(mark!==d.checkFile(p).fingerprint)throw Error('changed');
  return {bytes,mark};
}
function ownedBot(x:Record<string,unknown>){
  return x.origin==='user'&&x.visibility==='owner'&&x.viewerIsOwner===true&&x.isGroup===false&&x.isMessagingGroupBot!==true&&
    x.teamId==null&&!x.published&&Array.isArray(x.memberIds)&&!x.memberIds.length&&(x.people==null||Array.isArray(x.people)&&!x.people.length)&&
    !x.isRemovedFromSidebar&&id(x.id)&&(x.viewerSessionId==null||x.viewerSessionId===''||id(x.viewerSessionId));
}
function roster(s:SourceConfig,uniqueAcrossAll=false){
  const d=new ScopedDisk(s.root,localIO);
  const folder=join(s.root,'sand-client-persistence');
  const mark=join(folder,grokCacheFileName(prefix+'client-meta.account-slot'));
  const m=record(JSON.parse(readStable(d,mark,16*1024).bytes.toString('utf8')));
  if(m?.schemaVersion!==1||typeof m.value!=='string'||!m.value||m.value.length>512)throw Error('account');
  const slot=m.value, profile=s.profile+':'+sha(s.profile+'\0'+slot).slice(0,32);
  const key=prefix+'account.'+encodeURIComponent(slot).replaceAll('.','%2E')+'.';
  const file=join(folder,grokCacheFileName(key+'roster.last-roster'));
  const outer=record(JSON.parse(readStable(d,file,2*cap).bytes.toString('utf8'))),v=record(outer?.value);
  if(outer?.schemaVersion!==4||!Array.isArray(v?.rows)||v.rows.length>1000||!activeGrokProfile(s,profile))throw Error('roster');
  const bots:Bot[]=[],metaIds:string[]=[],ids=new Map<string,number>(),sessions=new Map<string,number>();let metaNames=0;
  for(const raw of v.rows) {
    const row=record(raw);if(!row)continue;
    if(typeof row.name==='string'&&row.name.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu,'').trim().toUpperCase()==='META')metaNames++;
    if(uniqueAcrossAll){if(id(row.id))ids.set(row.id,(ids.get(row.id)??0)+1);if(id(row.viewerSessionId))sessions.set(row.viewerSessionId,(sessions.get(row.viewerSessionId)??0)+1);}
    if(!ownedBot(row))continue;
    if(row.name==='META')metaIds.push(String(row.id));
    const label=typeof row.name==='string'?row.name.replace(/[\p{Cc}\p{Cf}]/gu,'').trim().slice(0,72):'';
    bots.push({id:String(row.id),session:typeof row.viewerSessionId==='string'?row.viewerSessionId:'',label:label||String(row.id)});
  }
  const duplicates=new Set(bots.filter((b,i)=>bots.findIndex(x=>x.id===b.id)!==i).map(b=>b.id));
  const eligible=bots.filter(b=>!duplicates.has(b.id)&&(!uniqueAcrossAll||ids.get(b.id)===1&&!!b.session&&sessions.get(b.session)===1));
  return {d,profile,metaIds,metaNames,bots:eligible.filter((b,i)=>i<botLimit||uniqueAcrossAll&&metaIds.length===1&&metaIds[0]===b.id),
    file:(b:string)=>join(folder,grokCacheFileName(key+'transcript.replicas.'+b))};
}
// Share only bounded, read-only native primitives. Broadcast verification has
// separate per-broadcast consent; it never borrows the ratings grant.
export {core as nativeGrokMainEntry,readStable as readGrokStable,scope as grokSourceScope};
export const privateGrokBroadcastRoster=(s:SourceConfig)=>roster(s,true);
function offThread(b:Uint8Array, session:string, since:number, now:number):Promise<Projection> {
  const w=new Worker(new URL(import.meta.url),{execArgv:[],resourceLimits:{maxOldGenerationSizeMb:64},workerData:{task:'grok-rating',b,session,since,now}});
  return new Promise((yes,no)=>{
    const t=setTimeout(()=>{void w.terminate();no(Error('timeout'));},3500);
    w.once('message',v=>{clearTimeout(t);if(v&&Array.isArray(v.cards))yes(v);else no(Error('shape'));});
    w.once('error',()=>{clearTimeout(t);no(Error('worker'));});
    w.once('exit',()=>{clearTimeout(t);no(Error('exit'));});
  });
}
if(!isMainThread&&workerData?.task==='grok-rating'){
  try{
    const raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(workerData.b));
    parentPort!.postMessage(projectGrokRatings(raw,workerData.session,workerData.since,workerData.now));
  }catch{parentPort!.postMessage(null);}
}

export class GrokRatingCollector {
  private stopped=false;
  private flight?:Promise<{cards:number;ratings:number}>;
  private seen='';private state:GrokAutoStatus['state']='waiting';
  private unmatched=0;
  private lastChecked:number|null=null;
  constructor(private db:DatabaseSync,private store:TaskSettlementStore,private sources:()=>readonly SourceConfig[],
    private readonly clock=Date.now,private readonly allowed:(account:string,bot:string)=>boolean=()=>true){
    db.exec('CREATE TABLE IF NOT EXISTS grok_task_rating_grant (singleton INTEGER PRIMARY KEY CHECK(singleton=1), source TEXT NOT NULL, profile TEXT NOT NULL, bot TEXT NOT NULL, session TEXT NOT NULL, since INTEGER NOT NULL, generation TEXT NOT NULL) STRICT');
  }
  private source(){return this.sources().find(s=>s.provider==='grokbot');}
  private grant(){return this.db.prepare('SELECT source,profile,bot,session,since,generation FROM grok_task_rating_grant WHERE singleton=1').get() as Grant|undefined;}
  status(includeBots=false):GrokAutoStatus{
    const s=this.source(),g=this.grant();
    let bots:GrokAutoStatus['bots']=[],selected:string|null=null,state:GrokAutoStatus['state']=g?this.state:'off';
    if(s&&(includeBots||g)){
      try{
        const r=roster(s);
        if(includeBots)bots=r.bots.filter(b=>this.allowed(r.profile,b.id)).map(({id,label,session})=>({id,label,scope:sha(JSON.stringify([scope(s),r.profile,id,session]))}));
        if(g){
          selected=r.bots.find(b=>b.id===g.bot&&(!g.session||b.session===g.session)&&this.allowed(g.profile,g.bot))?.label??null;
          if(scope(s)!==g.source||r.profile!==g.profile||!selected)state='scope-changed';
        }
      }catch{state=g?'scope-changed':'no-roster';}
    }else if(g)state='scope-changed';
    return {available:!!s,enabled:!!g,bots,selected,state,since:g?.since??null,lastChecked:this.lastChecked,unmatched:this.unmatched};
  }
  start(bot:unknown,proof:unknown){
    if(this.stopped||!id(bot)||typeof proof!=='string'||!/^[0-9a-f]{64}$/.test(proof))throw Error('请选择一个私人 Grok Bot。');
    if(this.grant())throw Error('请先停止当前会话的自动收集。');
    const s=this.source();if(!s)throw Error('请先接入 Grok Bot 的本机会话来源。');
    let r:ReturnType<typeof roster>;try{r=roster(s);}catch{throw Error('无法确认当前账号的 Bot 清单，请先在 Grok Bot 打开测试会话。');}
    const target=r.bots.find(b=>b.id===bot);
    if(!target||!this.allowed(r.profile,target.id)||proof!==sha(JSON.stringify([scope(s),r.profile,target.id,target.session])))
      throw Error('账号或会话已变更，请重新选择当前账户的私人 Bot。');
    if(!target.session){
      // A just-created Bot may already have a welcome entry before any
      // conversation exists. Reject unbound replicas with any human history.
      try{
        const raw=record(JSON.parse(readStable(r.d,r.file(target.id),32*1024).bytes.toString('utf8'))),v=record(raw?.value);
        if(raw?.schemaVersion!==1||!v||v.sessionId||v.precedingTimestampMs||!Array.isArray(v.entries)||v.entries.length>3||
          !v.entries.every(x=>{const e=record(x);return e&&core(e)&&
            (e.kind==='send-message'&&record(e.message)?.type==='text'||e.kind==='message'&&e.role==='assistant');}))
          throw Error('unverified pre-existing copy');
      }
      catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw Error('本机会话缺少可绑定的 ID；请等待 Grok Bot 同步后重查。');}
    }
    this.db.prepare('INSERT INTO grok_task_rating_grant VALUES (1,?,?,?,?,?,?)')
      .run(scope(s),r.profile,target.id,target.session,Math.trunc(this.clock()),randomUUID());
    this.seen='';this.state='waiting';this.unmatched=0;this.lastChecked=null;
  }
  pause(){
    if(this.stopped)return;
    this.db.prepare('DELETE FROM grok_task_rating_grant').run();
    this.seen='';this.state='off';this.unmatched=0;this.lastChecked=null;
  }
  stop(){this.stopped=true;}
  enabled(){return this.grant()!==undefined;}
  forget(profile:string,id:string){
    const g=this.grant();if(g?.profile===profile&&g.bot===id)this.pause();
  }
  refresh(){
    if(this.stopped)return Promise.resolve({cards:0,ratings:0});
    return this.flight??=this.run().finally(()=>{this.flight=undefined;});
  }
  private async run(){
    const result={cards:0,ratings:0},g=this.grant(),s=this.source();
    if(!g||!s)return result;
    const stillCurrent=()=>!this.stopped&&this.grant()?.generation===g.generation&&this.allowed(g.profile,g.bot);
    try{
      this.lastChecked=this.clock();
      if(scope(s)!==g.source){this.state='scope-changed';return result;}
      const before=roster(s);
      const selected=before.bots.find(b=>b.id===g.bot);
      if(!stillCurrent()||before.profile!==g.profile||!selected||g.session&&selected.session!==g.session){this.state='scope-changed';return result;}
      if(!selected.session){this.state='waiting';return result;}
      if(!g.session){
        // Bind the first native session from the same owner-only Bot, once.
        this.db.prepare("UPDATE grok_task_rating_grant SET session=? WHERE singleton=1 AND generation=? AND session=''").run(selected.session,g.generation);
        g.session=selected.session;
      }
      const file=before.file(g.bot);
      let snapshot:ReturnType<typeof readStable>;
      try{snapshot=readStable(before.d,file,cap);}catch(e){
        this.state=(e as NodeJS.ErrnoException).code==='ENOENT'?'waiting':'unsupported';return result;
      }
      const cursor=g.generation+':'+snapshot.mark;
      if(this.seen===cursor)return result;
      const projected=await offThread(snapshot.bytes,g.session,g.since,this.clock());
      if(!stillCurrent()||!this.source()||scope(this.source()!)!==g.source)return result;
      const after=roster(s);
      if(after.profile!==g.profile||!after.bots.some(b=>b.id===g.bot&&b.session===g.session)){this.state='scope-changed';return result;}
      if(after.d.checkFile(file).fingerprint!==snapshot.mark||!stillCurrent())return result;
      const verified=new Set<string>(), nativeId=g.bot+'/'+g.session;
      this.db.exec('SAVEPOINT grok_native_batch');
      try{
        for(const c of projected.cards){
          const stored=this.store.capture({...c,provider:'grokbot',profile:g.profile,nativeId,role:'assistant',final:true});
          if(stored){verified.add(c.eventId);if(stored.inserted)result.cards++;}
        }
        for(const r of projected.ratings)if(verified.has(r.cardEvent)&&this.store.rateFromNative({...r,provider:'grokbot',profile:g.profile,nativeId}))result.ratings++;
        this.db.exec('RELEASE grok_native_batch');
      }catch(error){this.db.exec('ROLLBACK TO grok_native_batch; RELEASE grok_native_batch');throw error;}
      this.seen=cursor;this.unmatched=projected.unmatched;this.state=projected.uncertain?'unsupported':'watching';
    }catch{
      if(stillCurrent())this.state='unsupported';
      return {cards:0,ratings:0};
    }
    return result;
  }
}
