import type {ProjectTimelineView,ProjectTimelineClaim} from './project-timeline.js';

export type EvidenceExportStatus='verified'|'unknown'|'pending'|'conflict'|'undated';
export type EvidenceExportDoc={
  project:string;exportedAt:string;question:string;answer:string;
  sections:{title:string;status:EvidenceExportStatus;rows:{value:string;source:string;quote:string;date:string}[]}[];
  coverage:string[];footer:string;
};
const displayDate=(n:number)=>new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'shortOffset'}).format(n);
// Both the chat bubble and the saved image use the current, authorised projection.
// Candidate evidence, source-activity clues and conflict rows must not become answers.
export function timelineAnswer(v:ProjectTimelineView){
  const history=v.previousOwners.length?'：'+v.previousOwners.slice(0,3).map(c=>c.value).join('、')+(v.previousOwners.length>3?'等':''):'尚未核实';
  return '「'+v.project+'」：此前有记录的负责人'+history+'；当前负责人'+(v.owner?'是 '+v.owner.value:'尚未核实')+'。'+
    (v.progress?'已确认进展：'+v.progress.value+(/[。！？.!?]$/u.test(v.progress.value.trim())?'':'。'):'最新进展尚未核实。');
}
export function buildEvidenceExport(view:ProjectTimelineView,opts:{question?:string;exportedAt?:number}={}):EvidenceExportDoc{
  const sections:EvidenceExportDoc['sections']=[];
  function section(title:string,claims:ProjectTimelineClaim[],status:EvidenceExportStatus,optional=false){
    if(optional&&!claims.length)return;
    sections.push({title,status:claims.length?status:'unknown',rows:claims.map(c=>({
      value:c.value,source:c.evidence.label,quote:c.evidence.quote,
      date:(c.effectiveAt===null?'适用日期未注明':(c.evidence.kind==='session'?'发言日期：':c.evidence.kind==='workspace'?'记录日期：':'适用日期：')+displayDate(c.effectiveAt))+
        ' · 记入 O：'+displayDate(c.recordedAt)}))});
  }
  section('之前谁负责',view.previousOwners,'verified');
  section('现在谁负责',view.owner?[view.owner]:[],'verified');
  section('进展到哪了',view.progress?[view.progress]:[],'verified');
  section('待确认的线索',view.candidates,'pending',true);
  section('相互矛盾的记录',view.conflicts,'conflict',true);
  section('已确认，但适用日期未知',view.undated??[],'undated',true);
  const coverage:string[]=[],h=view.reconstruction;
  if(!h)coverage.push('本次没有可核对的历史补读统计，不据此判断有没有更早的记录。');
  else if(!h.enabled)coverage.push('本机正文学习未开启；未据会话目录推断负责人或进展。');
  else{
    coverage.push('本项目可核对 '+h.eligible+' 份记录：完整 '+h.complete+'，部分 '+h.partial+'，待查 '+h.pending+'。');
    if(h.bySource?.length)coverage.push('记录来自：'+h.bySource.map(s=>s.label+' '+s.count+' 份').join('、')+'。');
    if(h.permittedSources!==undefined)coverage.push(h.permittedSources.length?'当前获准读取正文的外部来源：'+h.permittedSources.join('、')+'。':
      '外部正文学习权限：未授权。会话目录可见，不代表已读正文。');
    if(h.ungrantedBodySources?.length)coverage.push('已接入、未获正文授权：'+h.ungrantedBodySources.join('、')+'。');
    if(h.metadataOnlySources?.length)coverage.push('仅目录或元数据：'+h.metadataOnlySources.join('、')+'。');
  }
  return {project:view.project,exportedAt:displayDate(opts.exportedAt??Date.now()),
    question:opts.question?.trim()||'「'+view.project+'」之前谁负责，现在谁负责，进展到哪了？',answer:timelineAnswer(view),sections,coverage,
    footer:'O 本机证据导出 · 这是导出时的记录，不是窗口截图。“尚未核实”不等于没有发生。'};
}
