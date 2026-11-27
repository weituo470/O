import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import type { MemoryFact, MemoryPage } from '../shared/desktop.js';
import type { MemoryDiscovery } from './steward-discovery.mjs';

const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const norm=(s:string)=>s.normalize('NFKC').toLowerCase().trim();
export const memorySignature=(kind:string,project:string,facet:string,text:string)=>digest(JSON.stringify([kind,norm(project),facet,norm(text)]));
export const memoryIdBySignature=`SELECT id FROM steward_memory WHERE signature=?
  UNION ALL SELECT memoryId AS id FROM steward_memory_alias WHERE signature=?`;
const valid=(s:unknown,n:number):s is string=>typeof s==='string' && !!s.trim() && s.length<=n && !/[\p{Cc}\p{Cf}]/u.test(s.replace(/[\n\r\t]/g,''));
export class StewardMemory {
  constructor(private db:DatabaseSync){
    db.exec(`CREATE TABLE IF NOT EXISTS steward_memory(
      id INTEGER PRIMARY KEY, signature TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, project TEXT NOT NULL,
      facet TEXT NOT NULL,text TEXT NOT NULL,evidence TEXT NOT NULL,source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', updated INTEGER NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS steward_memory_status ON steward_memory(status,id);
      CREATE TABLE IF NOT EXISTS steward_memory_alias(signature TEXT PRIMARY KEY,memoryId INTEGER NOT NULL) STRICT;`);
  }
  add(c:MemoryDiscovery, source:string){
    if(!valid(c.value,480)||!valid(c.evidence,1024)||!valid(source,180)||c.project.length>120||(!c.project && c.kind==='project'))return 0;
    if(/(?:-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk-|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{10,}|(?:密码|验证码|口令|api[_ -]?key|access[_ -]?token|password)\s*(?:是|为|等于|[:=：])\s*\S)/iu.test(c.evidence+' '+c.value))return 0;
    const sig=memorySignature(c.kind,c.project,c.facet,c.value);
    if(this.db.prepare('SELECT 1 FROM steward_memory_alias WHERE signature=?').get(sig))return 0;
    return Number(this.db.prepare('INSERT OR IGNORE INTO steward_memory(signature,kind,project,facet,text,evidence,source,updated) VALUES(?,?,?,?,?,?,?,?)')
      .run(sig,c.kind,c.project,c.facet,c.value,c.evidence,source,Date.now()).changes);
  }
  remember(c:MemoryDiscovery){
    this.add(c,'你在总管对话中明确要求记住');
    const sig=memorySignature(c.kind,c.project,c.facet,c.value);
    return Number(this.db.prepare("UPDATE steward_memory SET status='confirmed',updated=? WHERE signature=? AND status='pending'").run(Date.now(),sig).changes);
  }
  counts(){
    const counts=this.db.prepare("SELECT count(case when status='pending' then 1 end) pending,count(case when status='confirmed' then 1 end) confirmed FROM steward_memory").get()!;
    return {pending:Number(counts.pending),confirmed:Number(counts.confirmed),share:this.db.prepare("SELECT value FROM steward_settings WHERE key='share-memory'").get()?.value===1};
  }
  sharing(v:boolean){this.db.prepare("INSERT OR REPLACE INTO steward_settings VALUES('share-memory',?)").run(Number(v));}
  cursor(key:string){
    const row=this.db.prepare('SELECT value FROM steward_settings WHERE key=?').get('learn-offset:'+key);
    return Math.max(0,Number(row?.value)||0);
  }
  advance(key:string,offset:number){if(Number.isSafeInteger(offset)&&offset>=0)this.db.prepare('INSERT OR REPLACE INTO steward_settings VALUES(?,?)').run('learn-offset:'+key,offset);}
  facts():MemoryFact[]{return this.db.prepare("SELECT id,kind,project,facet,text,source,evidence,status FROM steward_memory WHERE status='confirmed' ORDER BY updated DESC,id DESC").all() as unknown as MemoryFact[];}
  page(status:unknown,index:unknown,personOnly=false):MemoryPage{
    if(!['confirmed','pending'].includes(String(status))||!Number.isSafeInteger(index)||Number(index)<0)throw Error('无效的记忆页码。');
    const group=status as 'pending'|'confirmed',where=personOnly?"status=? AND kind='person' AND project=''":"status=?";
    const total=Number(this.db.prepare('SELECT COUNT(*) AS n FROM steward_memory WHERE '+where).get(group)?.n);
    const pages=Math.ceil(total/8),page=Math.min(Number(index),Math.max(0,pages-1));
    return {group,page,pages,rows:this.db.prepare('SELECT id,kind,project,facet,text,source,evidence,status FROM steward_memory WHERE '+where+' ORDER BY updated DESC,id DESC LIMIT 8 OFFSET ?').all(group,page*8) as unknown as MemoryFact[]};
  }
  review(id:unknown, action:unknown, text:unknown, project?:unknown){
    if(!Number.isSafeInteger(id)||!['accept','forget'].includes(String(action)))throw Error('无效的记忆操作。');
    const row=this.db.prepare("SELECT status,kind,project FROM steward_memory WHERE id=? AND status<>'forgotten'").get(Number(id));
    if(!row)throw Error('这条记忆已不存在。');
    if(action==='forget'){
      // Keep only the fingerprint to avoid rediscovering a dismissed sentence.
      this.db.prepare("UPDATE steward_memory SET status='forgotten',kind='',project='',facet='',text='',evidence='',source='',updated=? WHERE id=?").run(Date.now(),Number(id));
    }else{
      if(!valid(text,480))throw Error('记忆不能为空，最多 480 字。');
      if(project!==undefined && (row.kind!=='project'||!valid(project,120)||/[\r\n\t]/u.test(project)))throw Error('项目名称无效。');
      this.db.prepare("UPDATE steward_memory SET status='confirmed',text=?,project=?,updated=? WHERE id=?").run(text.trim(),typeof project==='string'?project.trim():String(row.project),Date.now(),Number(id));
    }
  }
}
// Retrieval operates over ALL confirmed facts; only this bounded projection may leave the device.
export function selectMemory(rows:MemoryFact[], question:string, projects:string[]){
  const q=norm(question), keys=new Set(q.match(/[a-z0-9]+|[\p{Script=Han}]{2,}/gu)?.flatMap(k=>/^[a-z0-9]/.test(k)?[k]:Array.from({length:k.length-1},(_,i)=>k.slice(i,i+2)))??[]);
  return rows.map((r,i)=>{const hay=norm(r.project+' '+r.text);return {r,i,n:(r.kind==='person'?1:0)+(r.project&&(q.includes(norm(r.project))||projects.some(p=>norm(p)===norm(r.project)))?18:0)+Array.from(keys).reduce((n,k)=>n+(hay.includes(k)?2:0),0)};})
    .filter(x=>x.n>0).sort((a,b)=>b.n-a.n||a.i-b.i).slice(0,6).map(({r})=>({kind:r.kind,project:r.project.slice(0,80),facet:r.facet,text:r.text.slice(0,240)}));
}

// A recommendation is a cross-project lookup, not a new fact about the user.
export function recallOpportunity(rows:MemoryFact[], projects:readonly {name:string;intent:string}[], question:string){
  if(!/(?:适合|合适|推荐|匹配|拿哪|用哪)/u.test(question)||!/(?:项目|作品)/u.test(question))return null;
  const topic=norm(question).replace(/(?:我(?:的|要|想)?|有哪些|哪[些个]|有什么|什么|可以|比较|合适|适合|推荐|匹配|项目|作品|这[个次]|用来|参加|拿去|报名|请问|一个|你觉得|帮我|我的)/gu,' ');
  const parts=topic.match(/[a-z0-9]{2,}|[\p{Script=Han}]{2,}/gu)??[];
  const keys=new Set(parts.flatMap(p=>/^[a-z0-9]/u.test(p)?[p]:[...p].slice(1).map((_,i)=>p.slice(i,i+2))));
  const pool=[...rows.filter(r=>r.kind==='project').map(r=>({name:r.project,text:r.text,source:'你确认的记忆'})),
    ...projects.filter(p=>p.intent).map(p=>({name:p.name,text:p.intent,source:'项目目标'}))];
  const ranked=pool.map(r=>({...r,score:[...keys].filter(k=>norm(r.text).includes(k)).length})).filter(r=>r.score>0).sort((a,b)=>b.score-a.score);
  const seen=new Set<string>(),hits=ranked.filter(r=>!seen.has(r.name)&&seen.add(r.name)).slice(0,3);
  return hits.length?'我会先看这些项目，依据是你已经留下的目标：\n'+hits.map(r=>'· '+r.name+'（'+r.source+'）：'+r.text.slice(0,240)).join('\n')+'\n\n这只是按目标匹配的候选；是否合适，还要看活动要求和项目现状。':null;
}
