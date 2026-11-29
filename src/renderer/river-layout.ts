import type { FlowSnapshot, FlowSession, SessionRef, Track } from '../shared/desktop';

export const riverTracks:Track[]=['life','software','metacognition'];
export const dayMs=86400000;
export type RiverWindow=5|15|50;
export type RiverLane=Track|'unassigned';
export type RiverEntry={key:string;session:FlowSession;time:number;tracks:Track[];lane:RiverLane;project:string|null;projectName:string};
export type RiverIndex={entries:RiverEntry[];undated:number;total:number};
export type RiverGroup={key:string;x:number;y:number;lane:RiverLane;entries:RiverEntry[];links:Track[]};
export const refKey=(s:SessionRef)=>JSON.stringify([s.provider,s.profile,s.nativeId]);
export function riverIndex(snapshot:FlowSnapshot):RiverIndex{
  const byRef=new Map<string,RiverEntry>();let undated=0;
  for(const lane of snapshot.lanes)for(const project of lane.projects)for(const session of project.sessions){
    const key=refKey(session),labels=(session as FlowSession & {tracks?:Track[]}).tracks;
    const tracks=riverTracks.filter(t=>labels?labels.includes(t):lane.id===t);
    const existing=byRef.get(key);
    if(existing){
      existing.tracks=riverTracks.filter(t=>existing.tracks.includes(t)||tracks.includes(t));
      existing.lane=existing.tracks[0]??'unassigned';continue;
    }
    const sourceId=(project as typeof project & {canonicalId?:string}).canonicalId??project.id;
    const projectId=sourceId.startsWith('independent:')?null:sourceId;
    const time=session.updatedAt?Date.parse(session.updatedAt):NaN;
    if(!Number.isFinite(time))undated++;
    byRef.set(key,{key,session,time,tracks,lane:tracks[0]??'unassigned',project:projectId,projectName:projectId?project.name:''});
  }
  return {entries:[...byRef.values()].sort((a,b)=>(a.time||0)-(b.time||0)||a.key.localeCompare(b.key)),undated,total:byRef.size};
}
export function inRiverWindow(index:RiverIndex,days:RiverWindow,now:number){
  return index.entries.filter(e=>Number.isFinite(e.time)&&e.time>=now-days*dayMs&&e.time<=now);
}
export function timeX(t:number,start:number,end:number,w:number){
  const m=Math.min(90,Math.max(26,w*.10));
  return m+(t-start)/(end-start)*Math.max(1,w-2*m);
}
export function laneY(lane:RiverLane,x:number,h:number,hasFloating:boolean){
  const i=lane==='unassigned'?3:riverTracks.indexOf(lane);
  const range=h-98,base=58+range*(i+.28)/(hasFloating?3.55:2.62);
  return base+Math.sin(x/115+i*1.37)*9+Math.sin(x/224+i*.8)*6;
}
// Bin visually neighboring nodes relative to the camera *scale* (not its pan).
// Each member remains reachable through the group's list, including identical timestamps.
export function layoutRiver(entries:RiverEntry[],start:number,end:number,w:number,h:number,scale:number):RiverGroup[]{
  const lanes:RiverLane[]=[...riverTracks,'unassigned'],groups:RiverGroup[]=[];
  const hasFloat=entries.some(e=>e.lane==='unassigned');
  for(const lane of lanes){
    let batch:RiverEntry[]=[],first=0,sum=0;
    const finish=()=>{
      if(!batch.length)return;const x=sum/batch.length;
      const links=batch[0].tracks.filter(t=>t!==lane&&batch.every(e=>e.tracks.includes(t)));
      groups.push({key:batch[0].key,x,y:laneY(lane,x,h,hasFloat),lane,entries:batch,links});
      batch=[];sum=0;
    };
    for(const entry of entries){if(entry.lane!==lane)continue;
      const x=timeX(entry.time,start,end,w);
      if(batch.length&&(x-first)*scale>=Math.min(92,Math.max(66,w/8)))finish();
      if(!batch.length)first=x;batch.push(entry);sum+=x;
    }
    finish();
  }
  return groups;
}
export type RiverCamera={x:number;y:number;k:number};
export function zoomRiver(c:RiverCamera,factor:number,x:number,y:number):RiverCamera{
  const k=Math.min(16,Math.max(.25,c.k*factor)),ratio=k/c.k;
  return {x:x-(x-c.x)*ratio,y:y-(y-c.y)*ratio,k};
}
