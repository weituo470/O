import type { Track } from '../shared/desktop';
import { dayMs, riverTracks, type RiverEntry, type RiverWindow } from './river-layout.ts';

export type Point3 = readonly [number,number,number];
type Point2 = { x:number; y:number; z:number; k:number };
export type ForestCamera = { yaw:number; pitch:number; zoom:number };
export const initialForestCamera:ForestCamera={yaw:0,pitch:.75,zoom:1};
export const forestColors:Record<Track,string>={life:'#176a56',software:'#5c49a0',metacognition:'#90501e'};

const clamp=(x:number,a:number,b:number)=>Math.max(a,Math.min(b,x));
export const orbit=(c:ForestCamera,dx:number,dy:number)=>({...c,yaw:clamp(c.yaw+dx,-.67,.67),pitch:clamp(c.pitch+dy,.40,1.12)});
export const forestZoom=(c:ForestCamera,k:number)=>({...c,zoom:clamp(c.zoom*k,.75,1.65)});

const fieldW=16,fieldH=9,eye=32;
const cp0=Math.cos(initialForestCamera.pitch),sp0=Math.sin(initialForestCamera.pitch);

/** Place an anchor in world space from its home-view composition and height.
 * Inverting the ground-plane projection gives a real X/Z triangle, not screen offsets.
 * Height only layers real project/session anchors above their roots; it is not a metric. */
function worldPoint(u:number,v:number,y=0):Point3{
  const down=(v-.5)*fieldH;
  const z=(down*(eye-y*sp0)+eye*y*cp0)/(eye*sp0+down*cp0);
  const k=eye/(eye-z*cp0-y*sp0);
  return [(u-.5)*fieldW/k,y,z];
}
export const treeBase:Record<Track,Point3>={
  life:worldPoint(.5,.25),software:worldPoint(.25,.64),metacognition:worldPoint(.75,.64),
};

/** The scene and accessible hit targets share the same projection and home pose. */
export function projector(width:number,height:number,c:ForestCamera){
  const sx=Math.min(width,height*2.65)/fieldW*c.zoom,sy=Math.min(height,width*1.15)/fieldH*c.zoom;
  const cy=Math.cos(c.yaw),sn=Math.sin(c.yaw),cp=Math.cos(c.pitch),sp=Math.sin(c.pitch);
  return ([x,y,z]:Point3):Point2=>{
    const horizontal=x*cy-z*sn, depth=x*sn+z*cy;
    const near=depth*cp+y*sp, up=y*cp-depth*sp, k=eye/(eye-near);
    return {x:width*.5+horizontal*sx*k,y:height*.5-up*sy*k,z:near,k};
  };
}

type Slot=readonly [number,number];
type EntityKind='project'|'session'|'overflow';
export interface ForestCluster {
  key:string; track:Track; tracks:Track[]; kind:EntityKind; project:string|null;
  projectCount:number; title:string; entries:RiverEntry[]; point:Point3;
}
type Entity=Omit<ForestCluster,'point'>;
const recentFirst=(a:RiverEntry,b:RiverEntry)=>b.time-a.time||a.key.localeCompare(b.key);
const trackBit=(track:Track)=>1<<riverTracks.indexOf(track);
const maskOf=(tracks:readonly Track[])=>tracks.reduce((n,t)=>n|trackBit(t),0);
const upperSlots:readonly Slot[]=[[.355,.095],[.645,.095],[.185,.095],[.815,.095]];
const lowerSlots:readonly Slot[]=[[.125,.86],[.31,.86],[.075,.45],[.07,.65]];
const compactUpper:readonly Slot[]=[[.215,.14],[.785,.14]];
const compactLower:readonly Slot[]=[[.125,.84],[.365,.86]];

// The 3 single-track sectors fan outwards; the 3 paired sectors occupy the
// corresponding sides of the triangle; the all-track sector owns the centre.
// On a crowded narrow screen reserve one anchor per shared set. Filtering down
// to one project reveals that named project in its actual sector.
function slots(mask:number,compact:boolean,sharedKinds:number,groupSize:number):readonly Slot[]{
  if(mask===1)return compact?compactUpper:upperSlots;
  if(mask===2||mask===4){
    const base=compact?compactLower:lowerSlots;
    return mask===2?base:base.map(([u,v])=>[1-u,v]);
  }
  if(compact){
    if(mask===7)return sharedKinds===1&&groupSize>1?[[.34,.425],[.66,.425]]:[[.5,.46]];
    const main:Slot=mask===3?[.225,.425]:mask===5?[.775,.425]:[.5,.65];
    return sharedKinds===1?[main,[.50,.465]]:[main];
  }
  if(mask===3)return [[.265,.435],[.225,.265]];
  if(mask===5)return [[.735,.435],[.775,.265]];
  if(mask===6)return [[.50,.695],[.50,.875]];
  return groupSize>1?[[.42,.485],[.58,.485]]:[[.50,.485]];
}
function collectOverflow(rest:readonly Entity[],mask:number):Entity{
  const {tracks,track}=rest[0],projectCount=rest.reduce((n,e)=>n+e.projectCount,0);
  const title=projectCount===rest.length?'其他 '+projectCount+' 个项目':projectCount?'其他项目与会话':'其他会话';
  return {key:'overflow:'+mask,project:null,kind:'overflow',title,tracks,track,projectCount,
    entries:rest.flatMap(e=>e.entries).sort(recentFirst)};
}
export function forestClusters(rows:readonly RiverEntry[],anchor:number,days:RiverWindow,compact:boolean):ForestCluster[]{
  // RiverIndex normally already deduplicates by [provider,profile,nativeId].
  // Keep the displayed graph idempotent for repeated observations as well.
  const seen=new Map<string,RiverEntry>(),start=anchor-days*dayMs;
  for(const row of rows){
    if(!row.tracks.length||!Number.isFinite(row.time)||row.time<start||row.time>anchor)continue;
    const old=seen.get(row.key);
    if(!old){seen.set(row.key,row);continue;}
    const latest=row.time>old.time?row:old;
    if(row.project!==old.project){seen.set(row.key,latest);continue;}
    const tracks=riverTracks.filter(t=>row.tracks.includes(t)||old.tracks.includes(t));
    seen.set(row.key,{...latest,tracks,lane:tracks[0]});
  }
  const byEntity=new Map<string,RiverEntry[]>();
  for(const row of seen.values()){
    const key=row.project===null?'session:'+row.key:'project:'+row.project;
    const members=byEntity.get(key);
    if(members)members.push(row);else byEntity.set(key,[row]);
  }
  const buckets=new Map<number,Entity[]>();
  for(const [key,members] of byEntity){
    members.sort(recentFirst);
    const top=members[0],project=top.project,tracks=riverTracks.filter(t=>members.some(e=>e.tracks.includes(t)));
    const entity:Entity={key,track:tracks[0],tracks,kind:project===null?'session':'project',project,
      projectCount:project===null?0:1,title:top.projectName||top.session.title||'未命名会话',entries:members};
    const mask=maskOf(tracks),bucket=buckets.get(mask);
    if(bucket)bucket.push(entity);else buckets.set(mask,[entity]);
  }
  const out:ForestCluster[]=[],sharedKinds=[3,5,6,7].filter(mask=>buckets.has(mask)).length;
  for(const mask of [1,2,4,3,5,6,7]){
    const bucket=buckets.get(mask);
    if(!bucket)continue;
    bucket.sort((a,b)=>b.entries[0].time-a.entries[0].time||a.key.localeCompare(b.key));
    const anchors=slots(mask,compact,sharedKinds,bucket.length),cap=anchors.length;
    const shown=bucket.length<=cap?bucket:[...bucket.slice(0,cap-1),collectOverflow(bucket.slice(cap-1),mask)];
    for(const [i,node] of shown.entries()){
      const [u,v]=anchors[i],recency=clamp(1-(anchor-node.entries[0].time)/(dayMs*days),0,1);
      out.push({...node,point:worldPoint(u,v,.40+.32*recency)});
    }
  }
  return out;
}
