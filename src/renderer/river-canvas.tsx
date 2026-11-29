import {useEffect,useMemo,useRef,useState} from 'react';
import type {CSSProperties,KeyboardEvent as ReactKey,PointerEvent as ReactPointer} from 'react';
import {PROVIDER_NAMES,TRACK_NAMES} from '../shared/desktop';
import type {FlowSnapshot,SessionRef} from '../shared/desktop';
import {ProviderLogo} from './provider-logo';
import {sessionTitle} from './session-locator';
import {dayMs,inRiverWindow,laneY,layoutRiver,refKey,riverIndex,riverTracks,timeX,zoomRiver} from './river-layout';
import type {RiverCamera,RiverEntry,RiverGroup,RiverLane,RiverWindow} from './river-layout';
import './river-canvas.css';

type Props={snapshot:FlowSnapshot;onSelect:(r:SessionRef)=>void;onUnassigned:()=>void;onSources?:()=>void;onWindowChange?:()=>void;selectedRef?:SessionRef|null;demo?:boolean};
const identity:RiverCamera={x:0,y:0,k:1};
const names={...TRACK_NAMES,unassigned:'未归线'};
const colors:Record<RiverLane,string>={life:'#19745f',software:'#6253ac',metacognition:'#a4622d',unassigned:'#64717e'};
const fullDate=new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const axisDate=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit'});
const strip=(e:RiverEntry):SessionRef=>({provider:e.session.provider,profile:e.session.profile,nativeId:e.session.nativeId});
type Icon='river'|'minus'|'plus'|'fit'|'close'|'folder';
function Glyph({type}:{type:Icon}){
  const paths:Record<Icon,string>={river:'M2 6C8 1 14 11 22 5M2 12C10 5 14 19 22 11M2 18C9 11 16 24 22 17',
    minus:'M5 12h14',plus:'M5 12h14M12 5v14',fit:'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5',
    close:'M6 6l12 12m0-12L6 18',folder:'M3 6h6l2 3h10v10H3z'};
  return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[type]}/></svg>;
}
function riverPath(lane:RiverLane,c:RiverCamera,w:number,h:number,float:boolean){
  // Sample in screen coordinates so any pan (even far from the dated range)
  // remains O(viewport width); no enormous off-screen SVG or backing texture.
  const points:string[]=[];const stride=Math.max(4,Math.min(18,22*c.k));
  for(let sx=-20;sx<w+20+stride;sx+=stride){const y=c.y+c.k*laneY(lane,(sx-c.x)/c.k,h,float);
    points.push((points.length?'L':'M')+sx.toFixed(1)+' '+y.toFixed(1));}
  return points.join(' ');
}
function compact(v:string,n:number){const chars=Array.from(v);return chars.length>n?chars.slice(0,n-1).join('')+'…':v;}
const pageSize=8;

export default function RiverCanvas({snapshot,onSelect,onUnassigned,onWindowChange,selectedRef,demo=false}:Props){
  const [days,setDays]=useState<RiverWindow>(5),[clock,setNow]=useState(Date.now),[project,setProject]=useState(''),
    [size,setSize]=useState({w:800,h:366}),[camera,setCamera]=useState<RiverCamera>(identity),
    [opened,setOpened]=useState<string|null>(null),[page,setPage]=useState(0),[dragging,setDragging]=useState(false);
  const stage=useRef<HTMLDivElement>(null),closeBtn=useRef<HTMLButtonElement>(null),lastCluster=useRef<HTMLButtonElement|null>(null);
  const pointers=useRef(new Map<number,{x:number;y:number}>());
  const index=useMemo(()=>riverIndex(snapshot),[snapshot]);
  const now=useMemo(()=>demo?index.entries.reduce((last,entry)=>Number.isFinite(entry.time)?Math.max(last,entry.time):last,-Infinity):clock,[index,clock,demo]);
  const anchor=Number.isFinite(now)?now:clock;
  const eligible=useMemo(()=>inRiverWindow(index,days,anchor),[index,days,anchor]);
  const projects=useMemo(()=>{const m=new Map<string,string>();for(const e of eligible)if(e.project)m.set(e.project,e.projectName);return [...m].sort((a,b)=>a[1].localeCompare(b[1],'zh-CN')||a[0].localeCompare(b[0]));},[eligible]);
  const activeProject=projects.some(([id])=>id===project)?project:'';
  const entries=useMemo(()=>eligible.filter(e=>!activeProject||e.project===activeProject),[eligible,activeProject]);
  const start=anchor-days*dayMs,float=entries.some(e=>e.lane==='unassigned'),{w,h}=size;
  const lanes:RiverLane[]=float?[...riverTracks,'unassigned']:riverTracks;
  const counts=useMemo(()=>Object.fromEntries((['life','software','metacognition','unassigned'] as const).map(t=>[t,entries.filter(e=>t==='unassigned'?e.lane===t:e.tracks.includes(t)).length])),[entries]);
  const groups=useMemo(()=>layoutRiver(entries,start,anchor,w,h,camera.k),[entries,start,anchor,w,h,camera.k]);
  const shown=groups.filter(g=>{const x=g.x*camera.k+camera.x,y=g.y*camera.k+camera.y;return x>=-60&&x<=w+60&&y>=-45&&y<=h+45;});
  const active=opened?groups.find(g=>g.key===opened&&g.entries.length>1):null;
  const selected=selectedRef?refKey(selectedRef):null;
  const tickCount=w<420?3:w<680?4:6;
  function dismiss(focus=false){setOpened(null);setPage(0);if(focus)requestAnimationFrame(()=>{(lastCluster.current?.isConnected?lastCluster.current:stage.current)?.focus();});}
  function fit(){dismiss();setCamera(identity);}
  function cycle(n:RiverWindow){if(n===days)return;setDays(n);setProject('');setNow(Date.now());fit();onWindowChange?.();}
  function zoom(f:number){dismiss();setCamera(c=>zoomRiver(c,f,w/2,h/2));}
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),60000);return ()=>clearInterval(timer);},[]);
  useEffect(()=>{
    const el=stage.current;if(!el)return;
    const measure=()=>setSize(old=>{const w=el.clientWidth,h=el.clientHeight;return w>0&&h>0&&(old.w!==w||old.h!==h)?{w,h}:old;});
    measure();const ro=new ResizeObserver(measure);ro.observe(el);return ()=>ro.disconnect();
  },[]);
  useEffect(()=>{
    const el=stage.current;if(!el)return;
    function wheel(e:WheelEvent){if((e.target as Element).closest('.river-pop'))return;
      e.preventDefault();const r=el!.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;
      const unit=e.deltaMode===1?16:e.deltaMode===2?r.height:1;
      setOpened(null);
      if(e.shiftKey||Math.abs(e.deltaX)>Math.abs(e.deltaY)*1.25)setCamera(c=>({...c,x:c.x-(e.deltaX||e.deltaY)*unit,y:c.y}));
      else setCamera(c=>zoomRiver(c,Math.exp(-Math.max(-300,Math.min(300,e.deltaY*unit))*.002),x,y));
    }
    el.addEventListener('wheel',wheel,{passive:false});return()=>el.removeEventListener('wheel',wheel);
  },[]);
  useEffect(()=>{if(active)closeBtn.current?.focus({preventScroll:true});},[opened,!!active]);
  const point=(e:ReactPointer<HTMLDivElement>)=>{const r=e.currentTarget.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};};
  function down(e:ReactPointer<HTMLDivElement>){
    if(e.button!==0||(e.target as Element).closest('button,select,.river-pop,.river-empty'))return;
    const pos=point(e);e.currentTarget.focus({preventScroll:true});e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId,pos);setDragging(true);dismiss();
  }
  function move(e:ReactPointer<HTMLDivElement>){
    const map=pointers.current,old=map.get(e.pointerId);if(!old)return;
    const next=point(e),other=[...map].find(([id])=>id!==e.pointerId)?.[1];map.set(e.pointerId,next);
    if(!other){setCamera(c=>({...c,x:c.x+next.x-old.x,y:c.y+next.y-old.y}));return;}
    const distance=(a:{x:number;y:number})=>Math.hypot(a.x-other.x,a.y-other.y);
    const k=distance(next)/Math.max(1,distance(old));const mx=(old.x+other.x)/2,my=(old.y+other.y)/2;
    setCamera(c=>{const z=zoomRiver(c,k,mx,my);return {...z,x:z.x+(next.x-old.x)/2,y:z.y+(next.y-old.y)/2};});
  }
  function release(e:ReactPointer<HTMLDivElement>){pointers.current.delete(e.pointerId);if(!pointers.current.size)setDragging(false);}
  function keydown(e:ReactKey<HTMLDivElement>){
    if(e.key==='Escape'&&opened){e.preventDefault();dismiss(true);return;}
    if(e.target!==stage.current)return;
    const pan:{[k:string]:[number,number]}={ArrowRight:[-78,0],ArrowLeft:[78,0],ArrowUp:[0,68],ArrowDown:[0,-68]};
    if(pan[e.key]){const [x,y]=pan[e.key];setCamera(c=>({...c,x:c.x+x,y:c.y+y}));}
    else if(e.key==='+'||e.key==='=')zoom(1.4);else if(e.key==='-')zoom(1/1.4);else if(e.key==='Home')fit();else return;
    e.preventDefault();
  }
  function clickNode(g:RiverGroup,b:HTMLButtonElement){if(g.entries.length===1){dismiss();onSelect(strip(g.entries[0]));}
    else{lastCluster.current=b;setOpened(g.key);setPage(0);}}
  const outside=eligible.length===0&&index.total>0;
  return <section className="river-shell" aria-label="三条主线河流画布">
    <div className="river-bar"><div className="river-heading"><i><Glyph type="river"/></i><div><h2>主线河图</h2><span>沿时间，看项目流向</span></div></div>
      <div className="river-period" role="group" aria-label="显示周期">{([5,15,50] as const).map(d=><button key={d} data-river-period={d} aria-pressed={days===d} onClick={()=>cycle(d)}>{d} 天</button>)}</div>
    </div>
    <div className="river-context"><div className="river-legend" aria-label="河流图例">{lanes.map(t=><span key={t} style={{'--river-ink':colors[t]} as CSSProperties}><i/>{names[t]}<b>{counts[t]}</b></span>)}</div>
      <label className="river-project"><Glyph type="folder"/><select aria-label="画布项目" value={activeProject} onChange={e=>{setProject(e.target.value);fit();onWindowChange?.();}}>
        <option value="">全部项目</option>{projects.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    </div>
    <div ref={stage} className={'river-stage'+(dragging?' is-dragging':'')} data-river-stage="" data-river-total={entries.length} data-river-camera={[camera.x,camera.y,camera.k].join(',')} data-zoom={camera.k.toFixed(3)} data-pan-x={camera.x.toFixed(1)} data-window={days}
      aria-label="河流画布，从左往右为最近更新。方向键平移，加减键缩放，Home 恢复全图。" role="region" tabIndex={0}
      onKeyDown={keydown} onPointerDown={down} onPointerMove={move} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
      <svg className="river-water" width="100%" height="100%" aria-hidden="true">
        {Array.from({length:tickCount},(_,i)=>{const t=start+(anchor-start)*i/(tickCount-1),x=timeX(t,start,anchor,w)*camera.k+camera.x;
          return <g key={i}><line x1={x} x2={x} y1="30" y2={h} stroke="#ccd4db" strokeDasharray="2 7"/><text x={x} y="21" textAnchor="middle" fill="#5e6d79">{i===tickCount-1?(demo?'示例时间': '今天'):axisDate.format(t)}</text></g>;})}
        {lanes.map(lane=>{const d=riverPath(lane,camera,w,h,float),color=colors[lane];return <g key={lane} data-river-lane={lane} fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round">
          {lane!=='unassigned'&&<><path d={d} strokeWidth="18" opacity=".045"/><path d={d} strokeWidth="10" opacity=".10"/><path transform="translate(0,3)" d={d} strokeWidth=".8" opacity=".50"/></>}
          <path d={d} strokeWidth={lane==='unassigned'?1.4:1.9} opacity={counts[lane]?'.75':'.45'} strokeDasharray={lane==='unassigned'?'4 5':undefined}/></g>;})}
        {shown.flatMap(g=>g.links.map(link=>{const x=g.x*camera.k+camera.x,y=g.y*camera.k+camera.y,dx=Math.min(65,42*camera.k),x0=x-dx,y0=laneY(link,(x0-camera.x)/camera.k,h,float)*camera.k+camera.y;
          return <path key={g.key+':'+link} data-river-link={link} d={`M${x0} ${y0} C${x0+dx*.7} ${y0} ${x-dx*.72} ${y} ${x} ${y}`} fill="none" stroke={colors[link]} strokeWidth="2.3" opacity=".8"/>;}))}
      </svg>
      {shown.map(g=>{const first=g.entries[0],n=g.entries.length,cluster=n>1,sameProject=first.project&&g.entries.every(e=>e.project===first.project);
        const title=sessionTitle(first.session);
        const label=cluster?(sameProject?first.projectName:`${n} 段会话`):first.session.title?.trim()?title:first.projectName||title;
        const sublabel=!cluster&&first.projectName&&first.projectName!==label?first.projectName:'';
        const intersections=cluster?g.entries.filter(e=>e.tracks.length>1).length:0;
        const detail=cluster?`${names[g.lane]} · ${n} 段会话${intersections?'（其中 '+intersections+' 段跨主线）':''}，展开逐条查看`:[first.projectName,sessionTitle(first.session),PROVIDER_NAMES[first.session.provider],g.entries[0].tracks.map(t=>names[t]).join('、')||names.unassigned,fullDate.format(first.time)].filter(Boolean).join(' · ');
        return <button key={g.key} type="button" data-river-node={!cluster?first.session.id:undefined} data-river-cluster={cluster?'':undefined} data-river-members={n}
          style={{left:g.x*camera.k+camera.x,top:g.y*camera.k+camera.y,'--river-ink':colors[g.lane]} as CSSProperties}
          className={'river-node'+(cluster?' is-cluster':'')+(g.entries.some(e=>e.key===selected)?' is-selected':'')}
          title={detail} aria-label={detail} onClick={e=>clickNode(g,e.currentTarget)}>
          <ProviderLogo provider={first.session.provider} size={20}/>{cluster&&<span className="river-bundle" aria-hidden="true">{n}</span>}
          <span className="river-node-caption" aria-hidden="true">{compact(label,11)}</span>
          {sublabel&&<span className="river-node-project" aria-hidden="true">{compact(sublabel,11)}</span>}</button>;})}
      {!entries.length&&<div className="river-empty"><strong>{outside?'这个时段没有会话':'河流已就位，等待会话'}</strong>
        <p>{outside?(index.undated?'没有可靠更新时间的会话不计入时间窗口。':'只显示所选时段内有更新的会话。'):'接入来源后，会话会按最近更新时间出现在这里。'}</p>
        {outside&&days<50&&<button onClick={()=>cycle(days===5?15:50)}>看最近 {days===5?15:50} 天 →</button>}</div>}
      {active&&<section className="river-pop" role="dialog" aria-label="聚合会话"><header><div><small>{names[active.lane]} · 相邻时间</small><h3>这里有 {active.entries.length} 段会话</h3></div><button ref={closeBtn} aria-label="关闭会话清单" onClick={()=>dismiss(true)}><Glyph type="close"/></button></header>
        <ul>{active.entries.slice(page*pageSize,(page+1)*pageSize).map(e=><li key={e.key}><button onClick={()=>{dismiss();onSelect(strip(e));}}><ProviderLogo provider={e.session.provider} size={18}/><span><b>{sessionTitle(e.session)}</b><small>{[e.projectName,PROVIDER_NAMES[e.session.provider],fullDate.format(e.time)].filter(Boolean).join(' · ')}</small>{e.tracks.length>1&&<small>{e.tracks.map(t=>names[t]).join(' ＋ ')}</small>}</span></button></li>)}</ul>
        {active.entries.length>pageSize&&<div className="river-pop-pages"><button disabled={!page} onClick={()=>setPage(p=>p-1)}>上一页</button><small>{page+1} / {Math.ceil(active.entries.length/pageSize)}</small><button disabled={(page+1)*pageSize>=active.entries.length} onClick={()=>setPage(p=>p+1)}>下一页</button></div>}
      </section>}
    </div>
    <div className="river-foot"><div className="river-measure"><b>{entries.length}</b> 段会话<span>／</span>{new Set(entries.flatMap(e=>e.project?[e.project]:[])).size} 个项目
      {!!counts.unassigned&&<button onClick={onUnassigned}>查看未归线</button>}</div>
      <div className="river-camera" role="group" aria-label="画布视野"><details className="river-pan-menu"><summary aria-label="平移方向">平移</summary>
        <div>{([['向左看','←',78,0],['向上看','↑',0,68],['向下看','↓',0,-68],['向右看','→',-78,0]] as const).map(([label,mark,x,y])=><button key={label} aria-label={label} title={label} onClick={()=>{dismiss();setCamera(c=>({...c,x:c.x+x,y:c.y+y}));}}>{mark}</button>)}</div></details><button aria-label="缩小画布" disabled={camera.k<=.25} onClick={()=>zoom(1/1.4)}><Glyph type="minus"/></button>
        <output aria-label="缩放比例">{Math.round(camera.k*100)}%</output><button aria-label="放大画布" disabled={camera.k>=16} onClick={()=>zoom(1.4)}><Glyph type="plus"/></button>
        <button data-river-fit="" aria-label="恢复全图" title="恢复全图（Home）" onClick={fit}><Glyph type="fit"/></button></div></div>
    <div className="river-key"><span>拖动画布平移，滚轮缩放；点节点看会话。</span><span>连线表示主线归属，不代表任务接手。</span></div>
  </section>;
}
