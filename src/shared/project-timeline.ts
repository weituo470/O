/** A main-process projection, never a cached copy of the original chat answer. */
export type TimelineFacet='owner'|'progress';
export type ProjectHistoryStatus={
  enabled:boolean;eligible:number;complete:number;partial:number;pending:number;scanned:number;claims:number;
  permittedSources?:string[];availableSources?:number;
  bySource?:{label:string;count:number}[];ungrantedBodySources?:string[];metadataOnlySources?:string[];
};
export function timelineSourceScope(h?:ProjectHistoryStatus):{label:string;offerSettings:boolean}|null{
  if(!h?.enabled||!h.permittedSources||h.availableSources===undefined)return null;
  const approved=h.permittedSources;
  if(approved.length)return {label:'已授权读取正文：'+approved.join('、')+'。',offerSettings:approved.length<h.availableSources};
  return h.availableSources>0?{label:'已接入工具，但尚未授权读取外部会话正文。能看到会话目录不等于能读正文。',offerSettings:true}:null;
}
export type ProjectTimelineClaim={
  id:number;facet:TimelineFacet;value:string;relation:'current'|'previous'|'unspecified';
  effectiveAt:number|null;recordedAt:number;state:'accepted'|'candidate';
  evidence:{kind:'user'|'session'|'workspace';label:string;quote:string;anchor:string};
};
export type ProjectTimelineView={
  project:string;owner:ProjectTimelineClaim|null;previousOwners:ProjectTimelineClaim[];progress:ProjectTimelineClaim|null;
  candidates:ProjectTimelineClaim[];conflicts:ProjectTimelineClaim[];undated?:ProjectTimelineClaim[];reconstruction?:ProjectHistoryStatus;
};
export const TIMELINE_VALUE_MAX=240;
export type TimelineCommand=
  | {op:'timeline-rebuild';messageId:number}
  | {op:'timeline-export';messageId:number}
  | {op:'timeline-locate';messageId:number;claimId:number}
  | {op:'timeline-declare';messageId:number;facet:TimelineFacet;value:string}
  | {op:'timeline-edit';messageId:number;claimId:number;action:'confirm'|'reject'}
  | {op:'timeline-edit';messageId:number;claimId:number;action:'correct';value:string;effectiveAt?:number}
  | {op:'timeline-edit';messageId:number;claimId:number;action:'transition';value:string;effectiveAt?:number};

/** Only an existing local answer can be acted on. Project, path and evidence are never supplied by the renderer. */
export function parseTimelineCommand(raw:unknown):TimelineCommand|null {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const r=raw as Record<string,unknown>,id=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0,
    keys=(...allowed:string[])=>Object.keys(r).every(k=>k==='op'||k==='messageId'||allowed.includes(k));
  if(!id(r.messageId))return null;
  const messageId=r.messageId;
  if((r.op==='timeline-rebuild'||r.op==='timeline-export')&&keys())return {op:r.op,messageId};
  if(r.op==='timeline-locate'&&id(r.claimId)&&keys('claimId'))return {op:r.op,messageId,claimId:r.claimId};
  const value=typeof r.value==='string'?r.value.trim():'', hasValue=value.length>0&&value.length<=TIMELINE_VALUE_MAX&&!/[\u0000-\u001f\u007f]/u.test(value);
  if(r.op==='timeline-declare'&&(r.facet==='owner'||r.facet==='progress')&&hasValue&&keys('facet','value'))
    return {op:'timeline-declare',messageId,facet:r.facet,value};
  if(r.op!=='timeline-edit'||!id(r.claimId))return null;
  const claimId=r.claimId;
  if((r.action==='confirm'||r.action==='reject')&&keys('claimId','action'))return {op:r.op,messageId,claimId,action:r.action};
  if((r.action==='correct'||r.action==='transition')&&hasValue&&keys('claimId','action','value','effectiveAt')&&(r.effectiveAt===undefined||
    (id(r.effectiveAt)&&r.effectiveAt<=Date.now())))return {op:r.op,messageId,claimId,action:r.action,value,...(r.effectiveAt===undefined?{}:{effectiveAt:r.effectiveAt})};
  return null;
}
