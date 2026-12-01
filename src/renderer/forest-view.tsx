import {useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties} from 'react';
import type {PointerEvent as ReactPointer} from 'react';
import {PROVIDER_NAMES,TRACK_NAMES,type FlowSnapshot,type SessionRef,type Track} from '../shared/desktop';
import {ProviderLogo} from './provider-logo';
import {sessionTitle} from './session-locator';
import {dayMs,inRiverWindow,refKey,riverIndex,riverTracks,type RiverWindow} from './river-layout';
import {forestClusters,forestColors,forestZoom,initialForestCamera,orbit,projector,treeBase} from './forest-layout';
import './forest-view.css';

type Props={snapshot:FlowSnapshot; demo?:boolean; selectedRef:SessionRef|null; onChange:()=>void; onSelect:(s:SessionRef)=>void; onUnassigned:()=>void};

const dateFormat=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric'});
const shortDate=(d:number)=>dateFormat.format(d);
const pageSize=10;
function MapMark(){return <svg width="27" height="27" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
  <path d="M14 7v5M5 18v-3a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v3"/>
  <rect x="10.5" y="2.5" width="7" height="5.5" rx="1.7"/><rect x="2" y="18" width="6" height="6" rx="1.7"/><rect x="20" y="18" width="6" height="6" rx="1.7"/>
</svg>;}
function ProjectMark(){return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
  <path d="M3 8V6a1.5 1.5 0 0 1 1.5-1.5H9l2.2 2.4H19a2 2 0 0 1 2 2V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V8Zm0 2h18"/>
</svg>;}
type Pixel={x:number;y:number};
function branchPath(a:Pixel,b:Pixel){
  const mid=(a.y+b.y)/2;
  return `M ${a.x} ${a.y} C ${a.x} ${mid}, ${b.x} ${mid}, ${b.x} ${b.y}`;
}
const trackNames=(tracks:readonly Track[])=>tracks.map(t=>TRACK_NAMES[t]).join('、');
// The rim only repeats evidenced memberships; the number/text also works without colour.
function rim(tracks:Track[]){
  return 'conic-gradient(from -90deg,'+tracks.map((t,i)=>`${forestColors[t]} ${100*i/tracks.length}% ${100*(i+1)/tracks.length}%`).join(',')+')';
}
export default function ForestView({snapshot,demo,selectedRef,onChange,onSelect,onUnassigned}:Props){
  const [days,setDays]=useState<RiverWindow>(5),[project,setProject]=useState(''),[camera,setCamera]=useState(initialForestCamera);
  const [size,setSize]=useState({w:950,h:485}),[clock,setClock]=useState(Date.now),[opened,setOpened]=useState<string|null>(null),[page,setPage]=useState(0);
  const [moving,setMoving]=useState(false);
  const stage=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement|null>(null),closeButton=useRef<HTMLButtonElement>(null);
  const drag=useRef<{id:number;x:number;y:number}|null>(null);
  const index=useMemo(()=>riverIndex(snapshot),[snapshot]);
  const latest=index.entries.findLast(e=>Number.isFinite(e.time))?.time;
  const anchor=demo&&latest!==undefined?latest:clock;
  const eligible=useMemo(()=>inRiverWindow(index,days,anchor),[index,days,anchor]);
  const projects=useMemo(()=>{
    const ps=new Map<string,string>();for(const e of eligible)if(e.project)ps.set(e.project,e.projectName);
    return [...ps].sort((a,b)=>a[1].localeCompare(b[1],'zh-CN')||a[0].localeCompare(b[0]));
  },[eligible]);
  const current=projects.some(([key])=>key===project)?project:'';
  const entries=useMemo(()=>current?eligible.filter(e=>e.project===current):eligible,[eligible,current]);
  const activeSelection=selectedRef?refKey(selectedRef):null;
  const counts=useMemo(()=>Object.fromEntries(riverTracks.map(t=>[t,entries.filter(e=>e.tracks.includes(t)).length])),[entries]);
  const unassigned=entries.filter(e=>!e.tracks.length).length;
  const {w,h}=size,compact=w<620;
  const projectPoint=useMemo(()=>projector(w,h,camera),[w,h,camera]);
  const clusters=useMemo(()=>forestClusters(entries,anchor,days,compact),[entries,anchor,days,compact]);
  const sharedCount=clusters.reduce((sum,g)=>sum+(g.tracks.length>1?g.projectCount:0),0);
  const openedNode=clusters.find(g=>g.key===opened);
  const foldedProjects=useMemo(()=>{
    if(openedNode?.kind!=='overflow'||!openedNode.projectCount)return [];
    const byId=new Map<string,string>();
    for(const e of openedNode.entries)if(e.project)byId.set(e.project,e.projectName);
    return [...byId].sort((a,b)=>a[1].localeCompare(b[1],'zh-CN')||a[0].localeCompare(b[0]));
  },[openedNode]);
  const activeGroup=useMemo(()=>{
    const track=riverTracks.find(t=>opened==='track:'+t);
    if(!track)return openedNode?.kind==='session'?undefined:openedNode;
    const members=entries.filter(e=>e.tracks.includes(track)).sort((a,b)=>b.time-a.time||a.key.localeCompare(b.key));
    return members.length?{key:'track:'+track,title:TRACK_NAMES[track],entries:members}:undefined;
  },[opened,openedNode,entries]);
  const selectedGroup=activeSelection?clusters.find(g=>g.entries.some(e=>e.key===activeSelection)):null;
  const selectedEntry=selectedGroup?.entries.find(e=>e.key===activeSelection);
  const [hoverKey,setHoverKey]=useState<string|null>(null);
  const emphasis=openedNode?.key??selectedGroup?.key??hoverKey;
  const pageCount=activeGroup?Math.ceil(activeGroup.entries.length/pageSize):1;
  const visiblePage=Math.min(page,Math.max(0,pageCount-1));
  useEffect(()=>{const timer=setInterval(()=>setClock(Date.now()),60000);return()=>clearInterval(timer);},[]);
  useLayoutEffect(()=>{
    const el=stage.current;if(!el)return;
    const measure=()=>{const w=el.clientWidth,h=el.clientHeight;if(w&&h)setSize(s=>s.w===w&&s.h===h?s:{w,h});};
    measure();const observer=new ResizeObserver(measure);observer.observe(el);return()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    const el=stage.current;if(!el)return;
    const zoom=(e:WheelEvent)=>{if((e.target as HTMLElement).closest('.forest-sessions'))return;e.preventDefault();setCamera(c=>forestZoom(c,Math.exp(-Math.sign(e.deltaY)*.085)));};
    el.addEventListener('wheel',zoom,{passive:false});return()=>el.removeEventListener('wheel',zoom);
  },[]);
  useEffect(()=>{if(activeGroup)closeButton.current?.focus({preventScroll:true});},[activeGroup?.key]);

  function dismiss(restore=false){setOpened(null);setPage(0);if(restore)requestAnimationFrame(()=>{(trigger.current?.isConnected?trigger.current:stage.current)?.focus({preventScroll:true});});}
  function reset(){setCamera(initialForestCamera);dismiss();}
  function filter(){dismiss();setClock(Date.now());onChange();}
  function start(e:ReactPointer<HTMLDivElement>){
    if(e.button!==0||(e.target as HTMLElement).closest('button, .forest-sessions'))return;
    drag.current={id:e.pointerId,x:e.clientX,y:e.clientY};e.currentTarget.setPointerCapture(e.pointerId);setMoving(true);
  }
  function move(e:ReactPointer<HTMLDivElement>){
    const a=drag.current;if(!a||a.id!==e.pointerId)return;
    const dx=e.clientX-a.x,dy=e.clientY-a.y;a.x=e.clientX;a.y=e.clientY;
    setCamera(c=>orbit(c,dx*.006,dy*.004));
  }
  function stop(e:ReactPointer<HTMLDivElement>){if(drag.current?.id===e.pointerId){drag.current=null;setMoving(false);}}
  return <section className="forest" aria-label="主线拓扑">
    <header className="forest-head">
      <div className="forest-intro"><span className="forest-mark"><MapMark/></span><div><h2>主线拓扑</h2><p>一个项目只画一次，连线指向它涉及的主线。</p></div></div>
      <div className="forest-ranges" role="group" aria-label="拓扑时间范围">
        {([5,15,50] as const).map(n=><button key={n} type="button" aria-pressed={days===n} onClick={()=>{if(days!==n){setDays(n);setProject('');filter();}}}>{n} 天</button>)}
      </div>
    </header>
    <div className="forest-options">
      <span>活动范围 <b>{shortDate(anchor-days*dayMs)} — {shortDate(anchor)}</b></span>
      <select aria-label="筛选拓扑项目" value={current} onChange={e=>{setProject(e.target.value);filter();}}>
        <option value="">全部项目</option>{projects.map(([key,title])=><option key={key} value={key}>{title}</option>)}
      </select>
    </div>
    <div className={'forest-stage'+(moving?' is-orbiting':'')+(sharedCount?' has-shared':'')} data-forest-stage data-yaw={camera.yaw} data-pitch={camera.pitch} data-zoom={camera.zoom} ref={stage}
      tabIndex={0} aria-label="三维主线拓扑，方向键旋转，Home 回正" onPointerDown={start} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
      onKeyDown={e=>{
        if(e.target!==e.currentTarget)return;
        const dir:Record<string,[number,number]>={ArrowLeft:[-.09,0],ArrowRight:[.09,0],ArrowUp:[0,-.06],ArrowDown:[0,.06]};
        if(e.key==='Home'){e.preventDefault();reset();}
        else if(dir[e.key]){e.preventDefault();setCamera(c=>orbit(c,...dir[e.key]));}
      }}>
      <svg className="forest-links" aria-hidden="true" width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
        {clusters.flatMap(g=>(g.kind==='session'||(g.kind==='overflow'&&!g.projectCount)?[g.track]:g.tracks).map(t=>{
          const focused=g.key===emphasis, shared=g.tracks.length>1&&g.projectCount>0;
          return <path key={JSON.stringify([g.key,t])} data-topology-edge="branch" data-track={t} data-topology-project={g.project??undefined}
            d={branchPath(projectPoint(treeBase[t]),projectPoint(g.point))} fill="none" stroke={forestColors[t]}
            opacity={focused ? 1 : emphasis ? .26 : shared ? .84 : .49} strokeWidth={focused?2.8:shared?2:1.35}/>;
        }))}
        {selectedEntry&&selectedGroup&&selectedEntry.tracks.length>1&&selectedEntry.tracks.map(t=>{
          const d=branchPath(projectPoint(treeBase[t]),projectPoint(selectedGroup.point));
          return <g key={t} fill="none"><path d={d} stroke="#f8fafb" strokeWidth="3.5"/><path data-topology-edge="membership" data-track={t} d={d} stroke={forestColors[t]} strokeWidth="2" strokeDasharray="4 4"/></g>;
        })}
      </svg>
      {riverTracks.map(t=>{
        const p=projectPoint(treeBase[t]);
        return <button type="button" key={t} className="forest-tree-label" data-forest-tree={t}
          disabled={!counts[t]} aria-expanded={opened==='track:'+t} aria-label={TRACK_NAMES[t]+'，'+counts[t]+' 段会话'}
          title={counts[t]?'查看这条主线的全部会话（含跨线）':'当前筛选范围内没有会话'}
          onClick={e=>{trigger.current=e.currentTarget;onChange();setOpened('track:'+t);setPage(0);}} style={{left:p.x,top:p.y,'--tone':forestColors[t]} as CSSProperties}>
          <b>{TRACK_NAMES[t]}</b><span>{counts[t]} 段会话</span></button>;
      })}
      {clusters.map(g=>{
        const s=g.entries[0].session,p=projectPoint(g.point);
        if(p.x<20||p.x>w-20||p.y<19||p.y>h-28)return null;
        const group=g.kind!=='session',current=g.key===selectedGroup?.key,shared=g.tracks.length>1&&g.projectCount>0;
        const info=group?`${g.title} · ${trackNames(g.tracks)} · ${g.entries.length} 段会话`:`${sessionTitle(s)} · ${PROVIDER_NAMES[s.provider]}`;
        return <button type="button" key={g.key} data-forest-node={group?'group':'single'} className="forest-node"
          data-node-kind={g.kind} data-topology-project={g.project??undefined} data-topology-tracks={g.tracks.join(' ')} data-shared-project={shared||undefined}
          aria-label={info} title={info} aria-pressed={current||activeGroup?.key===g.key}
          aria-expanded={group?activeGroup?.key===g.key:undefined}
          onPointerEnter={()=>setHoverKey(g.key)} onPointerLeave={()=>setHoverKey(null)}
          onFocus={()=>setHoverKey(g.key)} onBlur={()=>setHoverKey(null)}
          style={{left:p.x,top:p.y,'--tone':shared?'#344852':forestColors[g.track],'--rim':shared?rim(g.tracks):undefined,zIndex:Math.min(65,Math.max(8,Math.round(40+p.z*2))) } as CSSProperties}
          onClick={e=>{trigger.current=e.currentTarget;if(group){onChange();setOpened(g.key);setPage(0);}else{dismiss();onSelect(s);}}}>
          {g.entries.length===1&&!shared?<ProviderLogo provider={s.provider} size={20}/>:<ProjectMark/>}{shared?<span className="forest-node-count">{g.tracks.length} 线</span>:group&&g.entries.length>1&&<span className="forest-node-count">{g.entries.length}</span>}
          <span className="forest-node-text">{g.title}</span>
        </button>;
      })}
      {!clusters.length&&<p className="forest-empty-note">{unassigned?'这些会话暂未归入主线。':'这个时间范围内没有已归线会话。'}</p>}
      {activeGroup&&<section className="forest-sessions" aria-label={activeGroup.title+'的会话'} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();dismiss(true);}}}>
        <header><div><b>{activeGroup.title}</b><small>{activeGroup.entries.length} 段会话，最近优先</small></div><button ref={closeButton} type="button" aria-label="关闭会话列表" onClick={()=>dismiss(true)}>×</button></header>
        {openedNode&&<div className="forest-group-context">
          <small>{openedNode.kind==='overflow'?'这一组项目与会话涉及':'本期项目关联'}</small>
          <div>{openedNode.tracks.map(t=><span key={t} style={{'--tone':forestColors[t]} as CSSProperties}>{TRACK_NAMES[t]}</span>)}</div>
          {foldedProjects.length>0&&<select aria-label="在图中单独查看折叠的项目" value="" onChange={e=>{
            if(e.target.value){setProject(e.target.value);filter();stage.current?.focus({preventScroll:true});}
          }}><option value="">在图中单独查看项目…</option>{foldedProjects.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>}
        </div>}
        <ul>{activeGroup.entries.slice(visiblePage*pageSize,(visiblePage+1)*pageSize).map(({session,key,projectName,time,tracks})=><li key={key}>
          <button type="button" data-forest-session data-session-tracks={tracks.join(' ')} onClick={()=>{
            const target=trigger.current;dismiss();target?.focus({preventScroll:true});onSelect(session);
          }}><ProviderLogo provider={session.provider} size={19}/><span><b>{sessionTitle(session)}</b>
            <small>{PROVIDER_NAMES[session.provider]} · {shortDate(time)}{projectName&&openedNode?.kind!=='project'?' · '+projectName:''}</small>
            <small className="forest-session-tracks">{trackNames(tracks)}</small></span></button>
        </li>)}</ul>
        {pageCount>1&&<footer><button type="button" onClick={()=>setPage(visiblePage-1)} disabled={visiblePage===0}>上一页</button>
          <span>{visiblePage+1} / {pageCount}</span><button type="button" onClick={()=>setPage(visiblePage+1)} disabled={visiblePage+1===pageCount}>下一页</button></footer>}
      </section>}
    </div>
    <footer className="forest-footer">
      <div><b>{entries.length-unassigned}</b> 段已归线 <span aria-hidden="true">/</span> {unassigned} 段未归线
        {unassigned>0&&<button type="button" className="forest-unassigned" onClick={onUnassigned}>查看未归线</button>}
        {sharedCount>0&&<span className="forest-shared-total">本期 {sharedCount} 个跨线项目</span>}
      </div>
      <div className="forest-camera" role="group" aria-label="拓扑镜头">
        <button type="button" aria-label="缩小拓扑" onClick={()=>setCamera(c=>forestZoom(c,1/1.17))}>−</button>
        <span>{Math.round(camera.zoom*100)}%</span><button type="button" aria-label="放大拓扑" onClick={()=>setCamera(c=>forestZoom(c,1.17))}>+</button>
        <button type="button" onClick={reset}>回正</button>
      </div>
    </footer>
    <div className="forest-help"><span className="forest-key"><i/>本期主线关联</span><span className="forest-key"><i className="dashed"/>所选会话的跨线归属</span><span className="forest-tip">拖动旋转 · 滚轮缩放 · 回正恢复品字视角</span></div>
  </section>;
}
