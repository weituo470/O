import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {ScoreSource,SettlementScoring} from '../shared/settlements.js';

export const SETTLEMENT_MARKER = '【ALL 任务结算卡 v1 · ';
// This text goes to model-facing rule files. Do not put user data or a fully
// parseable example in it: a transcript displaying the rules is not a delivery.
export const SETTLEMENT_RULE = `ALL · 本机任务交付规则 v1
仅在一个用户目标已经交付、或明确中止时，在最终答复末尾附一张结算卡。闲聊、进度播报、提问、等待工具或授权、子代理给主代理的中间汇报不出卡。任务是一次独立交付，不等于一次消息。每次交付只出一张；用户要求修正同一交付时沿用原任务号并增加返工次数。若换会话，注明原任务号和返工，不假定 ALL 已跨会话合并。
卡片用七行纯文本，不加引用符或代码围栏，一字段一行。将下列占位文字换成实际值，保留标题、编号与标点：
【ALL 任务结算卡 v1 · <任务号>】
1. 时间：<开工、首交、可核实耗时；每项未知写未回报>
2. 自评分：<0至100的整数>/100｜<扣分原因或给分依据>
3. 消耗 token：<未回报 或 已知 N（不完整） 或 合计 N（已去重） 或 主 N；子 N；合计 N（已去重）>
4. 结果与证据：<本次交付或中止结果，以及可核对的测试、产物或限制>
5. 人类评分：默认同自评分
6. 状态与返工：<已交付待验收 或 已中止>｜<非负整数，首次为0>
任务号限1–80个英文字母、数字、连字符和下划线，首位用字母或数字；每个新的独立任务在本会话使用新的号。N 是无逗号的非负整数。只有工具实际给出本次任务的用量才填，主子代理、重试、缓存或推理等不可重复累加；仅能看到模型上下文或累计会话用量时，不能把它冒充本任务用量，无法拆清写「未回报」。不能编造耗时、评分凭据、验收或测试结果；不要把密钥、聊天原文或无关个人信息放进卡。第5行固定写「默认同自评分」，不代填数字。用户未单独给分时，本次交付按自评分计，不算人工评价或验收；用户另行给分（含0分）后以人工分为准。规则不改变现有权限、审批、安全及用户给定交付格式：严格的机器输出、或用户明示不附卡时，不破坏交付物。`;

export type SettlementStatus = 'delivered'|'accepted'|'rework'|'aborted';
export type ParsedSettlement = { taskKey:string; time:string; selfScore:number; selfReason:string; tokens:string; result:string; reworks:number; agentStatus:'delivered'|'aborted' };
export type SettlementView = Omit<ParsedSettlement,'agentStatus'> & {
  id:string; provider:string; profile:string; nativeId:string; at:number; humanScore:number|null;
  effectiveScore:number; scoreSource:ScoreSource; status:SettlementStatus; revision:number; ratingOrigin?:'grok-chat'|'codex-chat'
};
export type CaptureSettlement = {
  provider:string; profile:string; nativeId:string; eventId:string; at:number; role:string; final:boolean; text:string
};
const PROVIDERS = new Set(['codex','dsh','grokbot','antigravity','claude','claude-code','steward','manual','cursor','opencode','hermes','cline','openclaw','trae-cn','other']);
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
const SECRET = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:bearer\s+[a-z0-9._~-]{12,}|(?:sk-|gh[pousr]_)[a-z0-9_-]{14,})/iu;
const KEY = '[A-Za-z0-9][A-Za-z0-9_-]{0,79}';
const TITLE = new RegExp('^【ALL 任务结算卡 v1 · ('+KEY+')】$','u');
const SCORE = /^(100|[1-9]?\d)\s*\/\s*100\s*[｜|]\s*(.+)$/u;
const END = /^(已交付待验收|已中止)\s*[｜|]\s*(0|[1-9]\d{0,3})$/u;
const DIGITS = '(0|[1-9]\\d{0,14})';
const TOTAL = new RegExp('^合计\\s*'+DIGITS+'\\s*[（(]已去重[）)]$','u');
const PARTIAL = new RegExp('^已知\\s*'+DIGITS+'\\s*[（(]不完整[）)]$','u');
const SPLIT = new RegExp('^主\\s*'+DIGITS+'\\s*[；;]\\s*子\\s*'+DIGITS+'\\s*[；;]\\s*合计\\s*'+DIGITS+'\\s*[（(]已去重[）)]$','u');
function nonempty(v:unknown, max:number): v is string {
  return typeof v==='string'&&v.length>0&&v.length<=max&&v===v.trim()&&!CONTROL.test(v);
}
function field(v:string, n:string):string|null {
  const m=v.match(new RegExp('^'+n.replace('.', '\\.')+'[：:]\\s*(.+)$','u'));
  return m?.[1]?.trim() || null;
}
function usage(v:string) {
  const split=SPLIT.exec(v);
  return v==='未回报'||TOTAL.test(v)||PARTIAL.test(v)||(!!split&&Number(split[1])+Number(split[2])===Number(split[3]));
}
function insideFence(prefix:string):boolean {
  let marker='',len=0;
  for (const m of prefix.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm)) {
    const series=m[1]; if (marker==='') {marker=series[0];len=series.length;}
    else if (series[0]===marker&&series.length>=len&&!m[2].trim()) marker='';
  }
  return marker!=='';
}
/** Pure data parser. Recognize ONLY a standalone trailing card in a final
 * assistant message. Source authorization/role attribution belongs to adapter. */
export function parseTaskSettlement(text:unknown):ParsedSettlement|null {
  if(typeof text!=='string'||text.length>512_000||!text.includes(SETTLEMENT_MARKER))return null;
  const body=text.trimEnd(),start=body.lastIndexOf(SETTLEMENT_MARKER);
  if(start<0||(start>0&&body[start-1]!=='\n')||body.length-start>2400||insideFence(body.slice(0,start)))return null;
  const lines=body.slice(start).split(/\r?\n/u).map(l=>l.trimEnd());
  if(lines.length!==7||lines.some(l=>CONTROL.test(l)||SECRET.test(l)))return null;
  const taskKey=TITLE.exec(lines[0])?.[1],time=field(lines[1],'1. 时间'),self=SCORE.exec(field(lines[2],'2. 自评分')??'');
  const tokens=field(lines[3],'3. 消耗 token'),result=field(lines[4],'4. 结果与证据'),human=field(lines[5],'5. 人类评分');
  const state=END.exec(field(lines[6],'6. 状态与返工')??''), selfReason=self?.[2]?.trim();
  // Both v1 spellings mean that the agent supplied NO human vote. Never accept a number here.
  if(!taskKey||!nonempty(time,256)||!self||!nonempty(selfReason,300)||!tokens||!usage(tokens)||!nonempty(result,1200)||(human!=='默认同自评分'&&human!=='待你评分')||!state)return null;
  return {taskKey,time,selfScore:Number(self[1]),selfReason,tokens,result,reworks:Number(state[2]),agentStatus:state[1]==='已中止'?'aborted':'delivered'};
}
type DBRow=Record<string,unknown>;
const SELECT=`SELECT t.id,t.provider,t.profile,t.native_id,t.task_key,r.at_time,r.reported_time,r.self_score,r.self_reason,r.tokens,r.result,r.human_score,r.status,r.reworks,
  (SELECT 1 FROM all_task_grok_rating g WHERE g.ticket=r.ticket AND g.reworks=r.reworks AND g.active=1) AS from_grok
  FROM all_task_ticket t INNER JOIN all_task_delivery r ON r.ticket=t.id`;
function view(r:DBRow):SettlementView {
  const selfScore=Number(r.self_score),humanScore=r.human_score===null?null:Number(r.human_score);
  return {id:String(r.id),provider:String(r.provider),profile:String(r.profile),nativeId:String(r.native_id),taskKey:String(r.task_key),
    at:Number(r.at_time),time:String(r.reported_time),selfScore,selfReason:String(r.self_reason),tokens:String(r.tokens),
    result:String(r.result),humanScore,effectiveScore:humanScore??selfScore,scoreSource:humanScore===null?'self-default':'human',
    status:r.status as SettlementStatus,reworks:Number(r.reworks),revision:Number(r.reworks)+1,
    ...(r.from_grok===1?{ratingOrigin:r.provider==='codex'?'codex-chat' as const:'grok-chat' as const}:{})};
}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
function checkId(id:unknown){if(typeof id!=='string'||!UUID.test(id))throw Error('无效的结算卡编号。');}
function checkLimit(n:number){if(!Number.isSafeInteger(n)||n<1||n>100)throw Error('结算卡列表范围无效。');}

export class TaskSettlementStore {
  constructor(private readonly db:DatabaseSync) {
    db.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS all_task_ticket (
        id TEXT PRIMARY KEY, provider TEXT NOT NULL, profile TEXT NOT NULL, native_id TEXT NOT NULL, task_key TEXT NOT NULL,
        latest INTEGER NOT NULL CHECK(latest>=0), UNIQUE(provider,profile,native_id,task_key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS all_task_delivery (
        ticket TEXT NOT NULL REFERENCES all_task_ticket(id) ON DELETE CASCADE, reworks INTEGER NOT NULL CHECK(reworks BETWEEN 0 AND 9999),
        digest TEXT NOT NULL, at_time INTEGER NOT NULL, reported_time TEXT NOT NULL, self_score INTEGER NOT NULL CHECK(self_score BETWEEN 0 AND 100), self_reason TEXT NOT NULL,
        tokens TEXT NOT NULL,result TEXT NOT NULL,human_score INTEGER CHECK(human_score BETWEEN 0 AND 100),status TEXT NOT NULL CHECK(status IN ('delivered','accepted','rework','aborted')),
        PRIMARY KEY(ticket,reworks)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS all_task_event (
        provider TEXT NOT NULL,profile TEXT NOT NULL,native_id TEXT NOT NULL,event_key TEXT NOT NULL,ticket TEXT NOT NULL,reworks INTEGER NOT NULL,
        PRIMARY KEY(provider,profile,native_id,event_key),
        FOREIGN KEY(ticket,reworks) REFERENCES all_task_delivery(ticket,reworks) ON DELETE CASCADE
      ) STRICT;
      CREATE TABLE IF NOT EXISTS all_task_grok_rating (
        ticket TEXT NOT NULL, reworks INTEGER NOT NULL, event_key TEXT NOT NULL, at_time INTEGER NOT NULL,
        active INTEGER NOT NULL CHECK(active IN(0,1)),
        PRIMARY KEY(ticket,reworks,event_key),
        FOREIGN KEY(ticket,reworks) REFERENCES all_task_delivery(ticket,reworks) ON DELETE CASCADE
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS all_task_grok_rating_active ON all_task_grok_rating(ticket,reworks) WHERE active=1;
      CREATE INDEX IF NOT EXISTS all_task_grok_rating_event ON all_task_grok_rating(event_key);
      CREATE INDEX IF NOT EXISTS all_task_delivery_recent ON all_task_delivery(at_time DESC,ticket);
    `);
  }
  /** Only the transport supplies origin, account, conversation, event and role.
   * A native task slug is NOT a global key. No generated SQL, commands, or
   * executable/HTML content; retain the card only, never the chat preamble. */
  capture(e:CaptureSettlement):{id:string;inserted:boolean}|null {
    if(!e||e.role!=='assistant'||e.final!==true||!PROVIDERS.has(e.provider)||!nonempty(e.profile,512)||!nonempty(e.nativeId,512)||!nonempty(e.eventId,256)||
      !Number.isSafeInteger(e.at)||e.at<=0||e.at>8.64e15)return null;
    const card=parseTaskSettlement(e.text);
    if(['cursor','opencode','hermes','cline','openclaw','trae-cn','other'].includes(e.provider)&&e.profile!=='agent-inbox:v1')return null;
    if(!card)return null;
    const digest=createHash('sha256').update(JSON.stringify(card)).digest('hex');
    const event=createHash('sha256').update(e.eventId).digest('hex'),scope=[e.provider,e.profile,e.nativeId] as const;
    const findEvent=()=>this.db.prepare(`SELECT e.ticket,r.digest FROM all_task_event e JOIN all_task_delivery r ON r.ticket=e.ticket AND r.reworks=e.reworks
       WHERE e.provider=? AND e.profile=? AND e.native_id=? AND e.event_key=?`).get(...scope,event);
    const seen=findEvent();
    if(seen)return seen.digest===digest?{id:String(seen.ticket),inserted:false}:null;
    this.db.exec('SAVEPOINT all_capture_card');
    try{
      let ticket=this.db.prepare('SELECT id FROM all_task_ticket WHERE provider=? AND profile=? AND native_id=? AND task_key=?').get(...scope,card.taskKey);
      if(!ticket){
        const id=randomUUID();
        this.db.prepare('INSERT INTO all_task_ticket VALUES(?,?,?,?,?,?)').run(id,...scope,card.taskKey,card.reworks);ticket={id};
      }
      const id=String(ticket.id),prev=this.db.prepare('SELECT digest FROM all_task_delivery WHERE ticket=? AND reworks=?').get(id,card.reworks);
      // A reused task key or mutated source event must not overwrite a delivery
      // that was already seen/rated. Only explicit new rework numbers revise it.
      if(prev&&prev.digest!==digest){this.db.exec('RELEASE all_capture_card');return null;}
      if(!prev){
        this.db.prepare('INSERT INTO all_task_delivery VALUES(?,?,?,?,?,?,?,?,?,NULL,?)')
          .run(id,card.reworks,digest,e.at,card.time,card.selfScore,card.selfReason,card.tokens,card.result,card.agentStatus);
        this.db.prepare('UPDATE all_task_ticket SET latest=max(latest,?) WHERE id=?').run(card.reworks,id);
      }
      this.db.prepare('INSERT INTO all_task_event VALUES(?,?,?,?,?,?)').run(...scope,event,id,card.reworks);
      this.db.exec('RELEASE all_capture_card');
      return {id,inserted:!prev};
    }catch(err){this.db.exec('ROLLBACK TO all_capture_card; RELEASE all_capture_card');throw err;}
  }
  count():number{return Number(this.db.prepare('SELECT count(*) AS n FROM all_task_ticket').get()?.n);}
  // Same revision boundary as list(); no defaults are written back to human_score.
  scoring():SettlementScoring{
    const r=this.db.prepare(`SELECT COUNT(*)-COUNT(d.human_score) AS defaults,COUNT(d.human_score) AS manual,
      AVG(COALESCE(d.human_score,d.self_score)) AS effective_average,AVG(d.human_score) AS human_average
      FROM all_task_ticket t JOIN all_task_delivery d ON d.ticket=t.id AND d.reworks=t.latest`).get()!;
    return {defaultedCount:Number(r.defaults),humanCount:Number(r.manual),
      effectiveAverage:r.effective_average===null?null:Number(r.effective_average),humanAverage:r.human_average===null?null:Number(r.human_average)};
  }
  forgetSession(provider:string,profile:string,nativeId:string):number{
    if(!PROVIDERS.has(provider)||!nonempty(profile,512)||!nonempty(nativeId,512))throw Error('无效的任务来源。');
    // ON DELETE CASCADE removes all deliveries, including old reviews, and the
    // hashed event receipts, scoped to this provider + account + conversation.
    return Number(this.db.prepare("DELETE FROM all_task_ticket WHERE provider=? AND profile=? AND (native_id=? OR (provider='grokbot' AND instr(native_id,?||'/')=1))")
      .run(provider,profile,nativeId,nativeId).changes);
  }
  list(limit=40,offset=0,pendingOnly=false):SettlementView[]{
    checkLimit(limit);if(!Number.isSafeInteger(offset)||offset<0||typeof pendingOnly!=='boolean')throw Error('无效的结算分页。');
    return this.db.prepare(SELECT+' WHERE r.reworks=t.latest'+(pendingOnly?' AND r.human_score IS NULL':'')+' ORDER BY r.at_time DESC,t.id LIMIT ? OFFSET ?').all(limit,offset).map(view);
  }
  get(id:string):SettlementView|null{checkId(id);const r=this.db.prepare(SELECT+' WHERE t.id=? AND r.reworks=t.latest').get(id);return r?view(r):null;}
  history(id:string,limit=40):SettlementView[]{checkId(id);checkLimit(limit);return this.db.prepare(SELECT+' WHERE t.id=? ORDER BY r.reworks DESC LIMIT ?').all(id,limit).map(view);}
  /** Called by native rating adapters only. Neither the inbox nor renderer can
   * supply a purported human event. The exact assistant event anchors revision. */
  rateFromNative(e:{provider:'grokbot'|'codex';profile:string;nativeId:string;cardEvent:string;eventId:string;at:number;score:number;notBefore?:number}):boolean{
    if(![e.profile,e.nativeId,e.cardEvent,e.eventId].every(v=>nonempty(v,256))||!Number.isSafeInteger(e.at)||e.at<=0||
      !Number.isSafeInteger(e.score)||e.score<0||e.score>100||
      (e.provider==='grokbot'?!e.nativeId.includes('/'):e.provider!=='codex'||!/^[0-9a-f-]{36}$/i.test(e.nativeId)))return false;
    const digest=(id:string)=>createHash('sha256').update(id).digest('hex');
    const event=digest(e.eventId);
    const r=this.db.prepare(`SELECT d.ticket,d.reworks,d.human_score,d.at_time FROM all_task_event v
      JOIN all_task_delivery d ON d.ticket=v.ticket AND d.reworks=v.reworks
      WHERE v.provider=? AND v.profile=? AND v.native_id=? AND v.event_key=?`).get(e.provider,e.profile,e.nativeId,digest(e.cardEvent));
    if(!r||e.at<Number(r.at_time)||(e.notBefore!==undefined&&Number(r.at_time)<e.notBefore))return false;
    const ticket=String(r.ticket),rev=Number(r.reworks);
    if(this.db.prepare(`SELECT 1 FROM all_task_grok_rating g JOIN all_task_ticket t ON t.id=g.ticket
      WHERE t.provider=? AND t.profile=? AND t.native_id=? AND g.event_key=?`).get(e.provider,e.profile,e.nativeId,event))return false;
    const previous=this.db.prepare('SELECT at_time,active FROM all_task_grok_rating WHERE ticket=? AND reworks=? ORDER BY at_time DESC LIMIT 1').get(ticket,rev);
    const current=this.db.prepare('SELECT 1 FROM all_task_grok_rating WHERE ticket=? AND reworks=? AND active=1').get(ticket,rev);
    // A manual override always wins. After undo, only a genuinely later native rating can apply.
    const apply=(r.human_score===null||!!current)&&(!previous||e.at>Number(previous.at_time));
    this.db.exec('SAVEPOINT all_native_rating');
    try{
      if(apply){
        this.db.prepare('UPDATE all_task_grok_rating SET active=0 WHERE ticket=? AND reworks=? AND active=1').run(ticket,rev);
        this.db.prepare('UPDATE all_task_delivery SET human_score=? WHERE ticket=? AND reworks=?').run(e.score,ticket,rev);
      }
      this.db.prepare('INSERT INTO all_task_grok_rating VALUES (?,?,?,?,?)').run(ticket,rev,event,e.at,+apply);
      this.db.exec('RELEASE all_native_rating');return apply;
    }catch(error){this.db.exec('ROLLBACK TO all_native_rating; RELEASE all_native_rating');throw error;}
  }
  undoNativeRating(id:string,revision:number){
    checkId(id);
    if(!Number.isSafeInteger(revision)||revision<1||revision>10000)throw Error('结算卡版本无效。');
    this.db.exec('SAVEPOINT all_undo_rating');
    try {
      const args=[id,revision-1,id,revision-1] as const;
      if(this.db.prepare('UPDATE all_task_grok_rating SET active=0 WHERE ticket=? AND reworks=? AND active=1 AND EXISTS (SELECT 1 FROM all_task_ticket WHERE id=? AND latest=?)').run(...args).changes!==1)
        throw Error('该版没有可撤销的自动评分，或已经更新。');
      this.db.prepare('UPDATE all_task_delivery SET human_score=NULL WHERE ticket=? AND reworks=?').run(id,revision-1);
      this.db.exec('RELEASE all_undo_rating');
    }catch(error){this.db.exec('ROLLBACK TO all_undo_rating; RELEASE all_undo_rating');throw error;}
  }
  undoGrokRating(id:string,revision:number){this.undoNativeRating(id,revision);}
  rate(id:string,score:number,status?:'accepted'|'rework'|'aborted',expectedRevision?:number):SettlementView{
    checkId(id);
    if(!Number.isSafeInteger(score)||score<0||score>100||(status!==undefined&&!['accepted','rework','aborted'].includes(status)))throw Error('请填写 0–100 的整数和有效验收状态。');
    if(expectedRevision!==undefined&&(!Number.isSafeInteger(expectedRevision)||expectedRevision<1||expectedRevision>10000))throw Error('结算卡版本无效。');
    const args:[number,string|null,string,string,...number[]]=[score,status??null,id,id];
    if(expectedRevision!==undefined)args.push(expectedRevision-1);
    this.db.exec('SAVEPOINT all_manual_rating');
    try {
      const changed=this.db.prepare('UPDATE all_task_delivery SET human_score=?,status=COALESCE(?,status) WHERE ticket=? AND reworks=(SELECT latest FROM all_task_ticket WHERE id=?)'+(expectedRevision===undefined?'':' AND reworks=?')).run(...args);
      if(Number(changed.changes)!==1)throw Error('结算卡不存在或已更新，请刷新后再评分。');
      this.db.prepare('UPDATE all_task_grok_rating SET active=0 WHERE ticket=? AND reworks=(SELECT latest FROM all_task_ticket WHERE id=?) AND active=1').run(id,id);
      this.db.exec('RELEASE all_manual_rating');
    }catch(error){this.db.exec('ROLLBACK TO all_manual_rating; RELEASE all_manual_rating');throw error;}
    return this.get(id)!;
  }
}
