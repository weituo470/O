import {createHmac,randomBytes} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {parseAnySessionTopicQuery} from '../shared/session-topic.js';
import type {MemoryDiscovery} from './steward-discovery.mjs';
import {memoryIdBySignature,memorySignature} from './steward-memory.mjs';
const norm=(s:string)=>s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ');
const sensitive=/(?:\b(?:sk-|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{8,}|https?:\/\/|[a-z]:[\\/]|\\\\|\/(?:home|users|etc)\/|\b[\w.+-]+@[\w.-]+\.|\d[\d -]{7,}\d|验证码|密码|密钥|口令|身份证|银行卡|银行卡号|\b(?:token|cookie|password|secret|authorization|api[ _-]?key|private[ _-]?key|bearer)\s*[:=： ]|[a-z0-9_+=\/-]{32,})/iu;
const meta=/(?:<|>|\x60|(?:^|\n)\s*(?:#|> )|(?:^|\n)\s*(?:system|assistant|developer|tool|user|用户|系统|助手)\s*[:：])/iu;
const localPrefix=/^(?:本机(?:查|搜索|检索)|本地(?:查|搜索|检索)|local (?:search|lookup))\s*[:：]\s*/iu;
const verb='(?:提到过|提及过|提过|提到|提及|说起过|说过|讨论过|讨论|谈到过|谈过|聊过|聊到过|写过|说的|聊的|谈的)';
const place='(?:在哪(?:里|儿|一?[个段条次](?:工具|会话|对话|聊天|记录|窗口)(?:里|中)?)?|哪(?:一?[个段条次]|些)(?:原始)?(?:工具|会话|对话|聊天|记录|窗口)(?:里|中)?)';
const where=new RegExp(place+'.{0,22}?'+verb,'iu');
const find=new RegExp('(?:找|搜|检索|查)(?:出|一下|找|索|一找|询|一下子)?(?:我|我们)(?:以前|之前|曾经|当时|上次)?'+verb,'iu');
const inEnglish=/\b(?:where|(?:in )?which (?:chat|conversation|session|thread)s?)\b.{0,40}?\b(?:I|we)\b.{0,24}?\b(?:say|mention(?:ed)?|discuss(?:ed)?|talk(?:ed)? about|write|bring up|brought up)\b/iu;
export function isEvidenceQuestion(raw:string){
 const s=raw.trim();return localPrefix.test(s)||where.test(s)||find.test(s)||inEnglish.test(s)
  || /(?:我的)?(?:原话|原来那段话|那句话).{0,12}(?:在哪|出处|来自哪)/u.test(s)
  || /(?:我|我们).{0,16}(?:说过|提过|提到过|讨论过|聊过).{0,96}(?:在哪|哪(?:个|段|条)(?:会话|对话|聊天))/u.test(s);
}
export function evidenceTerm(raw:unknown):string{
 if(typeof raw!=='string'||raw.length>200||sensitive.test(raw)||meta.test(raw))return '';
 let s=raw.trim().replace(/[?？。!！]+$/u,'').trim();
 if(localPrefix.test(s))s=s.replace(localPrefix,'');
 else if(isEvidenceQuestion(s)){
  const quoted=/[“「《"‘]([^”」》"’]{2,96})[”」》"’]/u.exec(s);
  if(quoted)s=quoted[1];
  else{
   const mark=s.match(inEnglish)??s.match(where)??s.match(find);
   if(mark)s=s.slice((mark.index??0)+mark[0].length);
   else s=s.replace(new RegExp('^.*?'+verb,'iu'),'');
   s=s.replace(/(?:的)?(?:那些|那条|相关)?(?:原始)?(?:会话|对话|聊天)(?:在哪(?:里|儿)?)?$/u,'').trim();
  }
 }
 s=norm(s).replace(/^[“「《"'‘：:\s]+|[”」》"'’\s]+$/gu,'');
 return s.length>=2&&s.length<=96&&!sensitive.test(s)&&!meta.test(s)?s:'';
}
const stop=new Set('的是 这个 那个 这些 那些 项目 工具 什么 哪些 请问 我们 如何 可能 是否 可以 一下 你们 以及 现在 然后 因为 进行 的话 帮我 the this that what with and for from have has their'.split(' '));
export function evidenceFeatures(s:string){
 const set=new Set<string>();const add=(t:string)=>{if(t.length>=2&&t.length<=40&&!stop.has(t))set.add(t);};
 const words=[...s.matchAll(/[\p{Script=Han}]+|[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}_-]{0,39}/gu)];
 for(let i=0;i<words.length;i++){
  const [w]=words[i];
  if(/\p{Script=Han}/u.test(w)){
   if(w.length<=24)add(w);
   for(let n=2;n<=4;n++)for(let k=0;k+n<=w.length;k++)add(w.slice(k,k+n));
  }else{add(w);for(let j=Math.max(0,i-2);j<i;j++){
    const a=words[j].index!,b=words[i].index!+w.length,part=s.slice(a,b);if(/^[a-z0-9_-]+(?: [a-z0-9_-]+){1,2}$/u.test(part))add(part);
   }}
 }
 return set;
}
type Hit={job:string;matched:number;exact:boolean};
function exactProjectJobs(db:DatabaseSync,term:string,mac:(domain:string,s:string)=>Uint8Array):string[]{
  const q=evidenceTerm('本机查：'+term);
  if(!q||stop.has(q))return [];
  return db.prepare(`SELECT DISTINCT t.job FROM evidence_term e JOIN evidence_turn t ON t.id=e.turn
   JOIN steward_learn_job j ON j.job=t.job AND j.visible=1 AND j.state IN ('done','partial','unread')
   WHERE e.term=? AND NOT EXISTS(SELECT 1 FROM evidence_fact x JOIN steward_memory m ON m.id=x.fact
    WHERE x.turn=t.id AND m.status='forgotten')`).all(mac('keyword',q)).map(r=>String(r.job));
}
function isTurnWithheld(db:DatabaseSync,job:string,stamp:string,hasTombstones:boolean){
 const b=Buffer.from(stamp,'hex');
 const legacy="SELECT 1 FROM evidence_turn t JOIN evidence_fact f ON f.turn=t.id JOIN steward_memory m ON m.id=f.fact WHERE t.job=? AND t.stamp=? AND m.status='forgotten' LIMIT 1";
 return hasTombstones?!!db.prepare('SELECT 1 FROM evidence_withdrawn_turn WHERE job=? AND stamp=? UNION ALL '+legacy).get(job,b,job,b):!!db.prepare(legacy).get(job,b);
}
export type ProjectEvidenceIndex=Pick<EvidenceLookup,'exactJobs'|'turnStamp'|'withheld'|'withheldStamp'>;
/** Inspect an existing index at its source without copying its private lexemes or modifying an old schema. */
export function readOnlyProjectEvidence(db:DatabaseSync):ProjectEvidenceIndex{
 if(db.prepare('PRAGMA query_only').get()?.query_only!==1)throw Error('正文证据需使用只读连接。');
 const secret=db.prepare('SELECT secret FROM evidence_secret WHERE id=1').get()?.secret;
 if(!(secret instanceof Uint8Array)||secret.length!==32)throw Error('本机证据索引不可核对。');
 const mac=(domain:string,s:string)=>createHmac('sha256',secret).update(domain+'\0'+s).digest().subarray(0,16);
 const turnStamp=(raw:string)=>mac('turn',norm(raw)).toString('hex');
 const withheldStamp=(job:string,stamp:string)=>isTurnWithheld(db,job,stamp,!!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='evidence_withdrawn_turn' AND type='table'").get());
 return {turnStamp,withheldStamp,exactJobs:term=>exactProjectJobs(db,term,mac),withheld:(job,raw)=>withheldStamp(job,turnStamp(raw))};
}
export class EvidenceLookup{
 private secret:Uint8Array;private insert;private put;private link;private fid;
 constructor(private db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS evidence_secret(id INTEGER PRIMARY KEY CHECK(id=1),secret BLOB NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS evidence_turn(id INTEGER PRIMARY KEY,job TEXT NOT NULL,stamp BLOB NOT NULL,UNIQUE(job,stamp)) STRICT;
    CREATE TABLE IF NOT EXISTS evidence_term(term BLOB NOT NULL,turn INTEGER NOT NULL,PRIMARY KEY(term,turn)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS evidence_term_turn ON evidence_term(turn);
    CREATE TABLE IF NOT EXISTS evidence_fact(turn INTEGER NOT NULL,fact INTEGER NOT NULL,PRIMARY KEY(turn,fact)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS evidence_withdrawn_turn(job TEXT NOT NULL,stamp BLOB NOT NULL,PRIMARY KEY(job,stamp)) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS evidence_remember_withdrawal AFTER UPDATE OF status ON steward_memory
      WHEN NEW.status='forgotten' BEGIN
        INSERT OR IGNORE INTO evidence_withdrawn_turn SELECT t.job,t.stamp FROM evidence_turn t JOIN evidence_fact f ON f.turn=t.id WHERE f.fact=NEW.id;
      END;
    INSERT OR IGNORE INTO evidence_withdrawn_turn SELECT t.job,t.stamp FROM evidence_turn t JOIN evidence_fact f ON f.turn=t.id
      JOIN steward_memory m ON m.id=f.fact WHERE m.status='forgotten';
    CREATE TRIGGER IF NOT EXISTS evidence_drop_lexemes AFTER DELETE ON evidence_turn BEGIN
      DELETE FROM evidence_term WHERE turn=OLD.id;DELETE FROM evidence_fact WHERE turn=OLD.id;END;
    CREATE TRIGGER IF NOT EXISTS evidence_drop_changed AFTER UPDATE OF version,visible,state ON steward_learn_job
      WHEN NEW.version<>OLD.version OR NEW.visible=0 OR NEW.state IN('excluded','failed') OR (OLD.state IN('partial','failed') AND NEW.state='unread')
      BEGIN DELETE FROM evidence_turn WHERE job=NEW.job; END;`);
  db.prepare('INSERT OR IGNORE INTO evidence_secret VALUES(1,?)').run(randomBytes(32));
  this.secret=db.prepare('SELECT secret FROM evidence_secret WHERE id=1').get()!.secret as Uint8Array;
  this.insert=db.prepare('INSERT INTO evidence_turn(job,stamp) VALUES(?,?) ON CONFLICT DO NOTHING RETURNING id');
  this.put=db.prepare('INSERT OR IGNORE INTO evidence_term(term,turn) VALUES(?,?)');
  this.link=db.prepare('INSERT OR IGNORE INTO evidence_fact VALUES(?,?)');
  this.fid=db.prepare(memoryIdBySignature);
 }
 private mac(domain:string,s:string){return createHmac('sha256',this.secret).update(domain+'\0'+s).digest().subarray(0,16);}
 turnStamp(raw:string){return this.mac('turn',norm(raw)).toString('hex');}
 withheld(job:string,raw:string){return this.withheldStamp(job,this.turnStamp(raw));}
 withheldStamp(job:string,stamp:string){
  return isTurnWithheld(this.db,job,stamp,true);
 }
 add(job:string,raw:string,candidates:MemoryDiscovery[]){
  if(raw.length>4000||sensitive.test(raw)||meta.test(raw)||isEvidenceQuestion(raw)||parseAnySessionTopicQuery(raw))return;
  const s=norm(raw),f=evidenceFeatures(s);if(!f.size)return;
  const row=this.insert.get(job,this.mac('turn',s));if(!row)return;
  for(const c of candidates){const sig=memorySignature(c.kind,c.project,c.facet,c.value),k=this.fid.get(sig,sig);if(k)this.link.run(row.id,k.id);}
  for(const word of f)this.put.run(this.mac('keyword',word),row.id);
 }
 // Project lookup ranks by native session activity, not by when this machine
 // learned a word. Do not truncate to the first page of chat search results.
 exactJobs(term:string):string[]{
  return exactProjectJobs(this.db,term,(d,v)=>this.mac(d,v));
 }
 query(input:string):Hit[]{
  const q=evidenceTerm(input);if(!q)return [];
  const words=[...evidenceFeatures(q)].filter(w=>w!==q).sort((a,b)=>b.length-a.length).slice(0,30);
  if(stop.has(q)&&!words.length)return [];
  const tokens=[q,...words];const p=tokens.map(()=>'?').join(',');
  // Require a single native user utterance to witness the terms. Do not synthesize phrases across turns.
  // Joining memory status at query time also hides evidence for a rejected/forgotten extracted fact.
  const rows=this.db.prepare(`SELECT t.job, count(*) n,max(e.term=?) exact FROM evidence_term e JOIN evidence_turn t ON e.turn=t.id
   JOIN steward_learn_job j ON j.job=t.job AND j.visible=1 AND j.state IN ('done','partial','unread')
   WHERE e.term IN (${p}) AND NOT EXISTS(SELECT 1 FROM evidence_fact x JOIN steward_memory m ON m.id=x.fact
    WHERE x.turn=t.id AND m.status='forgotten')
   GROUP BY t.id HAVING exact=1 OR n>=? ORDER BY exact DESC,n DESC,t.id DESC`)
   .all(this.mac('keyword',q),...tokens.map(w=>this.mac('keyword',w)),Math.max(2,Math.ceil(words.length*.7)));
  const seen=new Set<string>();return rows.flatMap(r=>{const job=String(r.job);if(seen.has(job))return [];seen.add(job);return [{job,matched:Number(r.n),exact:r.exact===1}];});
 }
}
