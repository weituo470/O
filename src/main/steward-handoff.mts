import type { DatabaseSync } from 'node:sqlite';
import type { FlowStore } from './items/flow.mjs';
import { sessionFingerprinter } from './items/tombstones.mjs';
import { PROVIDER_NAMES, type FlowSession, type SessionRef } from '../shared/desktop.js';

type Query = {name?:string};
type Result = {reply:string; links:{title:string;ref:SessionRef}[];observedTakeovers?:import('./handoff-reminder.mjs').SeenTakeover[]};
const refKey=(s:SessionRef)=>JSON.stringify([s.provider,s.profile,s.nativeId]);
const cut=(s:unknown,n:number)=>{
  const text=String(s??'').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim();
  return text.length>n?text.slice(0,n-1)+'…':text;
};
const activity=(s:FlowSession,now:number)=>{
  const at=s.updatedAt?Date.parse(s.updatedAt):NaN;
  return Number.isFinite(at)&&at>0&&at<=now?at:0;
};
const date=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});

/** Only a deliberately requested read, not a substring in a prompt to some other tool. */
export function handoffQuery(input:string):Query|null{
  if(input.length>160||/[\p{Cc}\p{Cf}]/u.test(input))return null;
  const q=input.trim().replace(/[。？?!！]+$/u,'').trim();
  if(/^(?:\/handoff|(?:请)?(?:给我(?:一份|看一下)?|查看|看看)?(?:今天的|我的)?(?:工作|事项)?交接简报|(?:我|我们)?上次(?:做|进行)到哪(?:里|儿|一步)?了?|(?:我|我们)?接下来(?:该|要)?接着做什么)$/iu.test(q))return {};
  const name=/^(?:工作|事项)?交接简报[：:]\s*(.{1,120})$/u.exec(q)?.[1]?.trim();
  return name?{name}:null;
}

/** No event is a claim of completion. Read current local items and only their explicit,
 * still-visible bindings. Titles, directory inference and names never join two records. */
export function handoffBrief(db:DatabaseSync, flow:Pick<FlowStore,'snapshot'>, query:Query, now=Date.now(), hasTimeline?:(itemId:string)=>boolean):Result{
  const rows=query.name?
    db.prepare('SELECT id,name,intent,confirmed_progress,next_step,blocker,closed FROM work_item WHERE name=? COLLATE NOCASE ORDER BY id LIMIT 2').all(query.name):
    db.prepare('SELECT id,name,intent,confirmed_progress,next_step,blocker,closed FROM work_item WHERE closed=0 ORDER BY at_hand DESC,updated_at DESC,id LIMIT 4').all();
  const no=(reply:string):Result=>({reply,links:[]});
  if(query.name&&rows.length>1)return no('有多个同名事项，不能确定哪一份进展属于你要找的项目。这次没有合并记录；请到「事项」核对。');
  if(!rows.length)return no(query.name?'没有找到这个名称的本机事项。请用「交接简报：事项全名」，或问「工作交接简报」看未关闭事项。':
    '本机没有未关闭的已建档事项。会话活动不等于待办或确认进展；可以在「事项」登记，或到「手边」查找会话。');
  if(rows[0].closed===1)return no('「'+cut(rows[0].name,96)+'」在本机事项档案中已关闭，不列为待办。关闭不等于验收通过。');

  const picked=rows.slice(0,3), ids=JSON.stringify(picked.map(i=>String(i.id)));
  const bound=db.prepare(`SELECT s.item_id,s.origin,s.profile,s.native_id,t.item_id IS NOT NULL AS takeover
    FROM work_item_session s LEFT JOIN work_item_takeover t USING(item_id,origin,profile,native_id)
    WHERE s.item_id IN (SELECT value FROM json_each(?))`).all(ids);
  const visible=new Map<string,FlowSession>();
  if(bound.length){
    const boundKeys=new Set(bound.map(r=>JSON.stringify([r.origin,r.profile,r.native_id])));
    const tombs=new Set(db.prepare('SELECT fingerprint FROM forgotten_session').all().map(r=>String(r.fingerprint)));
    const fp=tombs.size?sessionFingerprinter(db):null;
    for(const lane of flow.snapshot().lanes)for(const project of lane.projects)for(const s of project.sessions){
      const k=refKey(s);
      if(boundKeys.has(k)&&!s.stale&&!s.archived&&!(fp&&tombs.has(fp(s.provider,s.profile,s.nativeId))))visible.set(k,s);
    }
  }
  const observedTakeovers:NonNullable<Result['observedTakeovers']>=[];
  const links:Result['links']=[],blocks=picked.map(item=>{
    if(hasTimeline?.(String(item.id)))return ['「'+cut(item.name,96)+'」','负责人、已确认进展：请问「交接简报：'+cut(item.name,96)+'」展开最新项目记忆和依据。',
      '下一步（事项档案）：'+(cut(item.next_step,280)||'尚未填写。'),'阻碍（事项档案）：'+(cut(item.blocker,280)||'尚未填写。')].join('\n');
    const hits=bound.filter(b=>b.item_id===item.id).flatMap(b=>{
      const s=visible.get(JSON.stringify([b.origin,b.profile,b.native_id]));
      return s?[{s,takeover:b.takeover===1,at:activity(s,now)}]:[];
    }).sort((a,b)=>b.at-a.at||refKey(a.s).localeCompare(refKey(b.s)));
    const latest=hits.find(h=>h.at>0), primary=hits.find(h=>h.takeover), resume=primary??latest;
    const name=cut(item.name,96), progress=cut(item.confirmed_progress,320), intent=cut(item.intent,200);
    if(primary&&primary.at)observedTakeovers.push({itemId:String(item.id),at:primary.at,
      ref:{provider:primary.s.provider,profile:primary.s.profile,nativeId:primary.s.nativeId}});
    if(resume)links.push({title:name+' · '+(primary?'指定接手':'最近活动'),ref:{
      provider:resume.s.provider,profile:resume.s.profile,nativeId:resume.s.nativeId}});
    return ['「'+name+'」',intent?'目标（事项档案）：'+intent:'',
      '已确认进展（事项档案）：'+(progress||'尚未填写，不能从会话时间推断。'),
      '下一步（事项档案）：'+(cut(item.next_step,280)||'尚未填写。'),
      '阻碍（事项档案）：'+(cut(item.blocker,280)||'尚未填写，不代表没有阻碍。'),
      '最近活动（已关联会话）：'+(latest?PROVIDER_NAMES[latest.s.provider]+' · '+date.format(latest.at)+'。仅表示有活动。':'暂无可核实时间。'),
      primary?'接续入口：你指定的 '+PROVIDER_NAMES[primary.s.provider]+' 接手会话。':resume?
        '接续入口：最近活动的 '+PROVIDER_NAMES[resume.s.provider]+' 会话；未指定接手。':'接续入口：暂无可核对的原会话。'
    ].filter(Boolean).join('\n');
  });
  return {reply:['本机交接简报 · '+(query.name?'指定事项':'未关闭事项，置顶优先'),'',
    blocks.join('\n\n'),rows.length>3?'\n还有其他未关闭事项，可问「交接简报：事项全名」。':''].filter(Boolean).join('\n'),links,observedTakeovers};
}
