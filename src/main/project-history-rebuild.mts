import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {PROVIDER_NAMES,type SessionRef} from '../shared/desktop.js';
import type {HistoryTurn} from './steward-history.mjs';

export type HistoricalEvidence={kind:'session';ref:SessionRef;label:string;anchor:string;quote:string;generation:string}|
  {kind:'workspace';label:string;anchor:string;quote:string;generation:string};
export type HistoryClaim={project:string;facet:'owner'|'progress';value:string;effectiveAt:number|null;
  relation:'previous'|'current'|'unspecified';evidence:HistoricalEvidence;mode:'candidate'};
export type HistoryCoverage={enabled:boolean;eligible:number;complete:number;partial:number;pending:number;scanned:number;claims:number;bySource?:{label:string;count:number}[]};
const norm=(s:string)=>s.normalize('NFKC').toLowerCase().trim();
const digest=(...xs:unknown[])=>createHash('sha256').update(JSON.stringify(xs)).digest('hex');
const owner='(Grok\\s*Bot|Claude\\s+(?:Code|Desktop)|Codex(?:\\s+CLI)?|DSH|Antigravity|反重力|[\\p{Script=Latin}\\d][\\p{Script=Latin}\\d_.-]{1,30}|[\\p{Script=Han}]{2,8}?)';
const past='(此前|之前|原先|以前|最初|起初|原本|过去|原来|曾经|上一任)';
const now='(现在|目前|现任|现阶段|后来|已经|现已|改为|已)';
const handed=new RegExp('(?:已经|现已|已)?(?:由|从)\\s*'+owner+'\\s*(?:正式|已经|已)?(?:交接|移交|交棒|转交)(?:给|至)\\s*'+owner+'\\s*(?:接手|负责|接管|了)?$','iu');
const responsible=new RegExp('(?:'+past+'|'+now+')?\\s*(?:(?:是)?由|交由|交给|是)\\s*'+owner+'\\s*(?:来|在)?(?:负责|接手|接管|维护)(?:了)?$','iu');
const direct=new RegExp('(?:'+past+'|'+now+')\\s*'+owner+'\\s*(?:已经|已)?(?:负责|接手|接管|维护)(?:了)?$','iu');
const previousTool=new RegExp('(?:我)?(?:先|最早|之前|原先)在\\s*'+owner+'\\s*(?:里|中|上)?(?:进行的|做的|进行|做)?(?:开发|维护)(?:的)?$','iu');
const assigned=new RegExp('(?:负责人|接手人|负责工具)(?:是|为|[:：])\\s*'+owner+'$','iu');
const unsafe=/(?:[?？“”「」"'<>]|如果|假如|举例|示例|听说|据说|可能|大概|似乎|应该|打算|希望|计划|准备|是否|能否|尚未|还没|没有|不是|并未|不再|不要|未能|预计|即将|将由|建议|假设|我想|帮我|请你|请让|可否|最好|帮忙|你来|我想知道|我想问|要由|需要|命令|指令|测试样例|不确定|待确认|据称|\b(?:if|perhaps|maybe|please|should|will|plan)\b)/iu;
const action=/(?:已经|已|刚刚|刚)(?:完成|实现|发布|上线|交付|跑通|修复|验收|验证|通过|接通|合并|部署)|(?:我|我们)(?:完成|实现|发布|交付|跑通|修复)了|(?:已经|已)(?:能|可)(?:使用|运行)|(?:正在|目前在)(?:开发|实现|修复|联调|验证|调试|测试)/u;
function hasName(line:string,p:string){
  if(!line.includes(p))return false;
  if(/^[a-z0-9_.-]+$/iu.test(p)){
    const escaped=p.replace(/[.*+?^$()|[\]\\]/g,'\\$&');return new RegExp('(?:^|[^a-z0-9_.-])'+escaped+'(?:$|[^a-z0-9_.-])','iu').test(line);
  }return true;
}
export type HistoryJob={key:string;version:string;ref:SessionRef|null;generation:string;label:string;strong:boolean;truncated:boolean};
export function historicClaims(project:string,allNames:readonly string[],j:HistoryJob,t:HistoryTurn):HistoryClaim[]{
  const p=norm(project),names=allNames.map(norm),out:HistoryClaim[]=[];
  if(!p||t.text.length>4000||/[\p{Cc}\p{Cf}]/u.test(t.text))return out;
  const low=norm(t.text);
  const retrospective=/去年|上个?月|上周|昨天|当时|当初|那时|曾于|截至|往年|前年|[12]\d{3}年|[12]\d{3}-\d{1,2}-\d{1,2}|[一二三四五六七八九十\d]+(?:天|周|个?月|年)前|(?:[1-9]|1[0-2])月(?:上旬|中旬|下旬|\d{1,2}日)?/u.test(low);
  if(unsafe.test(low)||/吗(?:[。，,\s]|$)|能不能|会不会|是不是真|是不是|要不要|别记|不想记|忘掉|别的项目|另一个项目|不(?:要|能)记/u.test(low)||names.some(n=>n&&n!==p&&!p.includes(n)&&hasName(low,n)))return out;
  const sentences=t.text.split(/[。！？!?；;\n]/u);
  for(let s=0;s<sentences.length;s++){
    const quote=sentences[s].trim();if(!quote||quote.length>320)continue;
    if(!hasName(norm(quote),p)&&!(j.strong&&/^(?:本项目|该项目|这个项目|这款项目|项目进度|项目负责人)/u.test(quote)))continue;
    const emit=(facet:HistoryClaim['facet'],relation:HistoryClaim['relation'],value:string,part:number)=>{
      if(!value||value.length>180||out.length>=12)return;
      const anchor='turn:'+digest(t.ord,t.at,t.text).slice(0,24)+':'+s+':'+part+':'+facet+':'+relation;
      const common={generation:j.generation,label:j.label+' · 本人发言'+(t.ord!==null?' #'+t.ord:''),quote,anchor};
      out.push({project,facet,value,effectiveAt:retrospective?null:t.at,mode:'candidate',relation:retrospective&&relation==='current'?'unspecified':relation,
        evidence:j.ref?{...common,kind:'session',ref:j.ref}:{...common,kind:'workspace'}});
    };
    const parts=quote.split(/[，,]/u);
    for(let i=0;i<parts.length;i++){
      const part=parts[i].trim(),m=handed.exec(part);
      // Match ownership of the project, not ownership of its login module or a review.
      const subject=(idx:number)=>{
        const prefix=norm(part.slice(0,idx)),pos=prefix.lastIndexOf(p);
        if(pos<0&&i===0&&!j.strong)return false;
        const rest=(pos<0?prefix:prefix.slice(pos+p.length)).replace(/[\s:：、｜|·《》【】]/gu,'');
        return /^(?:(?:本|该|这个|整个|这款|我的)?项目|的|整项|整体|目前|现在|现已|过去|原先|以前|之前|后来|已经|正式|我)*$/u.test(rest);
      };
      if(m&&subject(m.index)){emit('owner','previous',m[1],i);emit('owner','current',m[2],i);continue;}
      const match=responsible.exec(part)??direct.exec(part);
      if(match&&subject(match.index)){const value=match[3];if(!/^(?:别人|他人|哪|谁|其他|这个|那个|他们|具体|相关)/u.test(value))
        emit('owner',match[1]?'previous':'current',value,i);}
      else{const a=assigned.exec(part),prev=previousTool.exec(part);
        if(a&&subject(a.index)&&!/谁|其他|未知|没人|待定/u.test(a[1]))emit('owner',new RegExp(past,'u').test(part)?'previous':'current',a[1],i);
        // Working *in a tool* alone is not ownership. Only distinguish this historical tool when the very same statement explicitly confirms a successor.
        else if(prev&&subject(prev.index)&&parts.slice(i+1).some(x=>/^(?:现在|目前|已经|现已|后来)?(?:已经|已)?由/u.test(x.trim())&&responsible.test(x.trim())&&/接手|接管/u.test(x)))emit('owner','previous',prev[1],i);
      }
      if(action.test(part)&&!/(?:未|不)(?:通过|成功)|失败|撤销|回滚|作废|别的|另一个|其他项目/u.test(part))emit('progress','unspecified',part,i);
    }
  }
  return out;
}
type Slice={turns?:HistoryTurn[];cursor:string;done:boolean;partial?:boolean;excluded?:boolean;error?:string};
export const emptyHistoryCoverage=(enabled:boolean):HistoryCoverage=>({enabled,eligible:0,complete:0,partial:0,pending:0,scanned:0,claims:0});
const rev='history-rebuild-1';
export class ProjectHistoryRebuild{
  constructor(private db:DatabaseSync){
    db.exec('CREATE TABLE IF NOT EXISTS project_rebuild_cursor(project TEXT NOT NULL,job TEXT NOT NULL,version TEXT NOT NULL,cursor TEXT NOT NULL,done INTEGER NOT NULL,partial INTEGER NOT NULL,PRIMARY KEY(project,job)) STRICT;'+
      'CREATE TABLE IF NOT EXISTS project_rebuild_anchor(job TEXT NOT NULL,anchor TEXT NOT NULL,version TEXT NOT NULL,PRIMARY KEY(job,anchor)) STRICT;'+
      'CREATE TABLE IF NOT EXISTS project_rebuild_stamp(job TEXT NOT NULL,anchor TEXT NOT NULL,stamp TEXT NOT NULL,PRIMARY KEY(job,anchor)) STRICT;');
  }
  isCurrent(job:string,anchor:string,version:string,withheld?:(stamp:string)=>boolean){
    const r=this.db.prepare('SELECT s.stamp FROM project_rebuild_anchor a LEFT JOIN project_rebuild_stamp s USING(job,anchor) WHERE a.job=? AND a.anchor=? AND a.version=?').get(job,anchor,version);
    return !!r&&(!withheld||typeof r.stamp==='string'&&!withheld(r.stamp));
  }
  private active=new Set<string>();
  async step(o:{enabled:boolean;project:string;names:readonly string[];jobs:HistoryJob[];limit:number;current:(j:HistoryJob)=>boolean;
    read:(j:HistoryJob,cursor:string)=>Promise<Slice>;ingest:(claim:HistoryClaim)=>unknown;alive:()=>boolean;
    suppressed:(j:HistoryJob,text:string)=>boolean;stamp?:(raw:string)=>string}):Promise<HistoryCoverage>{
    const n=emptyHistoryCoverage(o.enabled),project=o.project.trim();if(!o.enabled||!project||project.length>120||!o.alive())return n;
    const key=digest(rev,norm(project)), jobs=o.jobs, get=this.db.prepare('SELECT * FROM project_rebuild_cursor WHERE project=? AND job=?');
    const save=this.db.prepare('INSERT OR REPLACE INTO project_rebuild_cursor VALUES(?,?,?,?,?,?)'),pin=this.db.prepare('INSERT OR REPLACE INTO project_rebuild_anchor VALUES(?,?,?)');
    // Never hold a transaction across I/O. Write the cursor last: ledger source keys make interrupted inserts replayable.
    const busy=this.active.has(key);if(!busy)this.active.add(key);
    try{
      if(!busy)for(const j of jobs){
        if(!o.alive()||n.scanned>=Math.max(1,Math.min(32,o.limit||1)))break;
        let row=get.get(key,j.key);if(row?.version!==j.version)row=undefined;
        if(row?.done||!o.current(j))continue;
        const cursor=String(row?.cursor??'');let slice:Slice;
        try{slice=await o.read(j,cursor);}catch{slice={cursor:'',done:true,partial:true};}
        if(!o.alive())return emptyHistoryCoverage(false);
        if(!o.current(j))continue;
        const invalid=!slice.done&&(!slice.cursor||slice.cursor===cursor);
        if(!slice.excluded&&(!slice.error||slice.partial))for(const t of slice.turns??[]){
          if(o.suppressed(j,t.text))continue;
          for(const c of historicClaims(project,o.names,j,t)){
            pin.run(j.key,c.evidence.anchor,j.version);
            if(o.stamp)this.db.prepare('INSERT OR REPLACE INTO project_rebuild_stamp VALUES(?,?,?)').run(j.key,c.evidence.anchor,o.stamp(t.text));
            const id=o.ingest(c);if(id!==null)n.claims++;
          }
        }
        const done=slice.done||invalid;save.run(key,j.key,j.version,done?'':slice.cursor,+done,+(!!row?.partial||j.truncated||!!slice.error||!!slice.partial||!!slice.excluded||invalid));
        n.scanned++;
      }
      if(!o.alive())return emptyHistoryCoverage(false);
      const counts=new Map<string,number>();
      for(const j of jobs){if(!o.current(j))continue;n.eligible++;
        const label=j.ref?PROVIDER_NAMES[j.ref.provider]:'O 本人消息';counts.set(label,(counts.get(label)??0)+1);
        const row=get.get(key,j.key);
        if(row?.version!==j.version||!row.done)n.pending++;else if(row.partial)n.partial++;else n.complete++;}
      n.bySource=[...counts.entries()].map(([label,count])=>({label,count}));
      return n;
    }finally{if(!busy)this.active.delete(key);}
  }
}
