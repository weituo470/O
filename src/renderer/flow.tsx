import { useEffect, useMemo, useRef, useState } from 'react';
import { TRACK_NAMES,PROVIDERS } from '../shared/desktop';
import type { FlowProject, FlowSession, FlowSnapshot, Provider, SessionRef, Track, WorkspaceStatus } from '../shared/desktop';
import { ContinuationControl } from './continuation';
import { sessionTitle } from './session-locator';
import { sourceNames } from './sources';
import RiverCanvas from './river-canvas';
import ForestView from './forest-view';
import { ReturnSuggestions } from './return-suggestions';
import './flow.css';

type Lane = Track | 'unassigned';
const tracks: Track[] = ['life', 'software', 'metacognition'];
const providers = PROVIDERS;
const names = { ...TRACK_NAMES, unassigned: '未归线' };
const trackMark = { life: 'life', software: 'branch', metacognition: 'mind' } as const;
const slot: Record<Provider, number> = { codex: 27, dsh: 39, grokbot: 51, antigravity:63,claude:75 };
const pageSize = 10;
const reasons: Record<FlowSession['reason'], string> = {
  bound: '已关联到事项', cwd: '来自同一工作目录', name: '标题与项目名称匹配', semantic: '按标题线索归类',
  manual: '你调整了归属', unassigned: '尚无足够线索', conflict: '归属线索有冲突',
};

type IconName = 'life' | 'branch' | 'mind' | 'arrow' | 'folder' | 'copy' | 'connect' | 'clock' | 'pin' | 'stack';
function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, React.ReactNode> = {
    life: <><path d="M3 18.5h18M4 16l5.2-6.5 3.1 3.8 2.3-2.9 5.4 6.5"/><circle cx="16" cy="6.8" r="2"/></>,
    branch: <><circle cx="7" cy="5" r="2"/><circle cx="7" cy="19" r="2"/><circle cx="17" cy="7" r="2"/><path d="M7 7v10m10-8c0 4-3.2 5.2-7.5 5.2H7"/></>,
    mind: <><path d="M7.8 19v-3.4C4.8 14 4 12.2 4 9.4A6.4 6.4 0 0 1 10.5 3c3.8 0 6.1 2.4 6.5 5.3l2.2 4.2h-2.5V16h-4v3"/><path d="M8 10.3a2.5 2.5 0 1 1 4.1 1.8"/></>,
    arrow: <><path d="M5 12h13m-5-5 5 5-5 5"/></>,
    folder: <path d="M3 7a2 2 0 0 1 2-2h4l2.2 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>,
    copy: <><rect x="8" y="8" width="11" height="12" rx="2"/><path d="M15 8V5.5A1.5 1.5 0 0 0 13.5 4h-8A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/></>,
    connect: <><path d="M8 3v5m8-5v5M6 8h12v2a6 6 0 0 1-12 0zm6 8v5"/></>,
    clock: <><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3.5 2"/></>,
    pin: <><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/></>,
    stack: <><path d="m3 8 9-4 9 4-9 4zm0 4 9 4 9-4m-18 4 9 4 9-4"/></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
const title = sessionTitle;
const refOf = (s: SessionRef): SessionRef => ({ provider: s.provider, profile: s.profile, nativeId: s.nativeId });
const equals = (a: SessionRef | null, b: SessionRef) => a?.provider === b.provider && a.profile === b.profile && a.nativeId === b.nativeId;
function timestamp(v: string | null) { const time = v ? Date.parse(v) : NaN; return Number.isFinite(time) ? time : -Infinity; }
const shortDate = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const longDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
function dateText(v: string | null, full = false) {
  const time = timestamp(v); return Number.isFinite(time) ? (full ? longDate : shortDate).format(time) : '时间未知';
}
function newest(p: FlowProject) { return p.sessions.reduce((v, s) => Math.max(v, timestamp(s.updatedAt)), -Infinity); }
function defaultLane(snap: FlowSnapshot | null): Track {
  let choice: Track = 'software', recent = -Infinity, has = false;
  for (const lane of snap?.lanes ?? []) {
    if (lane.id === 'unassigned' || !lane.projects.some(p => p.sessions.length)) continue;
    const time = lane.projects.reduce((v, p) => Math.max(v, newest(p)), -Infinity);
    if (!has || time > recent || (time === recent && lane.id === 'software')) { choice = lane.id; recent = time; has = true; }
  }
  return choice;
}
function laneCount(snap: FlowSnapshot | null, lane: Lane) {
  return snap?.lanes.find(l => l.id === lane)?.projects.reduce((v, p) => v + p.sessions.length, 0) ?? 0;
}

// Only report a rail within a single project's timeline. A rail joins the project
// spine once; it never merges into another source or claims parent/child history.
function Rail({ s, index, count, extents, active }: {
  s: FlowSession; index: number; count: number; extents: Map<Provider, [number, number]>; active: boolean;
}) {
  return <svg aria-hidden="true" className="flow-rail" viewBox="0 0 80 80" preserveAspectRatio="none">
    <path className="flow-spine" d={`M9 ${index === 0 ? 40 : 0}V${index === count - 1 ? 40 : 80}`}/>
    {providers.map(provider => {
      const range = extents.get(provider), x = slot[provider];
      if (!range || index < range[0] || index > range[1]) return null;
      const start = index === range[0], end = index === range[1];
      const d = start ? `M9 40 C${x - 7} 40 ${x - 15} 48 ${x} 48 ${end ? '' : 'V80'}`
        : `M${x} 0V${end ? 48 : 80}`;
      return <path key={provider} className={`flow-line src-${provider}`} d={d}/>;
    })}
    <circle cx="9" cy="40" r="2.8" className="flow-spine-dot"/>
    <g className={`src-${s.provider}`} transform={`translate(${slot[s.provider]} 48)`}>
      {active && <circle r="10" className="flow-halo"/>}
      <circle r={active ? 5.5 : 4.5} className="flow-dot"/>
    </g>
  </svg>;
}
function NodeDetail({ lane, project, node, setLane, busyAdjust, fixture, backToGraph, canvas=false, openProject }: {
  lane: Lane; project: FlowProject; node: FlowSession; setLane: (value: Track[] | 'auto') => void;
  busyAdjust: boolean; fixture: boolean; backToGraph: () => void; canvas?:boolean; openProject?:()=>void;
}) {
  const memberships=node.tracks??(lane==='unassigned'?[]:[lane]);
  const signature=tracks.filter(t=>memberships.includes(t)).join(',');
  const [draft,setDraft]=useState<Track[]>(memberships);
  useEffect(()=>setDraft(tracks.filter(t=>signature.split(',').includes(t))),[signature,node.id]);
  return <aside id="flow-inspector" className={'flow-detail'+(canvas?' river-inspector':'')} data-testid="flow-detail" aria-label="节点详情"
    tabIndex={-1} onKeyDown={e=>{if(canvas&&e.key==='Escape'){e.stopPropagation();backToGraph();}}}>
    <div className="flow-inspect-cap"><Icon name="pin" size={16}/><span>节点详情</span>
      <button className="flow-back" onClick={backToGraph}>{canvas?'关闭详情':'返回轨迹'}</button></div>
    <div className={`flow-tool-label src-${node.provider}`}><i/>{sourceNames[node.provider]}{equals(project.takeover, node) && <span className="flow-takeover">接手会话</span>}</div>
    <h3 className="flow-detail-title">{title(node)}</h3>
    <dl className="flow-facts">
      <div><dt>更新时间</dt><dd>{dateText(node.updatedAt, true)}</dd></div>
      <div><dt>所属主线</dt><dd>{memberships.map(t=>names[t]).join(' · ')||'未归线'}</dd></div>
      {canvas&&<div><dt>所属项目</dt><dd>{openProject?<button type="button" className="flow-project-link" onClick={openProject}>{project.name} ›</button>:project.name}</dd></div>}
      <div><dt>归属依据</dt><dd>{reasons[node.reason]}</dd></div>
      <div><dt>记录范围</dt><dd>{node.stale ? '上次收录，来源待刷新' : node.provider==='claude'?'本机导出快照':node.provider==='antigravity'?'本机对话索引':node.provider === 'grokbot' ? '仅本机可见缓存' : node.archived ? '已归档的本机日志' : '本机会话日志'}</dd></div>
    </dl>
    <ContinuationControl session={node} fixture={fixture} disabled={busyAdjust} variant="flow"
      run={act => window.allDesktop!.continueSession(refOf(node),act)}
      renderPrimary={({label,disabled,click}) => <button className="flow-primary flow-wide" data-testid="flow-continue"
        disabled={disabled} onClick={click}><Icon name={node.stale || node.provider === 'grokbot' ? 'pin' : 'arrow'} size={17}/>{label}</button>}/>
    <details className="flow-adjust" data-testid="flow-adjust">
      <summary>调整主线归属</summary>
      <fieldset className="flow-multi"><legend>选择适用的主线，可多选</legend>
        {tracks.map(t=><label key={t}><input type="checkbox" checked={draft.includes(t)} data-flow-membership={t} disabled={busyAdjust}
          onChange={e=>setDraft(e.target.checked?[...draft,t]:draft.filter(x=>x!==t))}/>{names[t]}</label>)}
      </fieldset>
      <button className="flow-secondary" data-testid="flow-apply" disabled={busyAdjust || (tracks.filter(t=>draft.includes(t)).join(',')===signature && node.corrected)} onClick={() => setLane(draft)}>{draft.length?'应用调整':'移到未归线'}</button>
      {node.corrected&&<button className="flow-link" disabled={busyAdjust} onClick={()=>setLane('auto')}>恢复自动归线</button>}
    </details>
  </aside>;
}

export function FlowPage({ status, openSources, openItem, openDemo }: {
  status: WorkspaceStatus; openSources: () => void; openItem: (id: string) => void; openDemo?: () => void;
}) {
  const [snap, setSnap] = useState<FlowSnapshot | null>(null), [failed, fail] = useState(false), [reload, retry] = useState(0);
  const scope=JSON.stringify([status.fixture,status.sources,status.sessions,status.details.map(s=>[s.provider,s.profile,s.status]).sort()]);
  const [loadedScope,setLoadedScope]=useState('');
  const [view,setView]=useState<'forest'|'river'|'list'>('forest');
  const [riverRef,selectRiver]=useState<SessionRef|null>(null);
  const riverTrigger=useRef<Element|null>(null);
  const riverHit=useMemo(()=>{
    if(!riverRef||!snap)return null;
    for(const lane of snap.lanes)for(const project of lane.projects){const node=project.sessions.find(s=>equals(riverRef,s));if(node)return {lane:lane.id,project,node};}return null;
  },[snap,riverRef]);
  const [laneChoice, chooseLane] = useState<Lane | null>(null), [projectId, setProjectId] = useState<string | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null), [page, setPage] = useState<number | null>(null);
  const [busyAdjust, setBusyAdjust] = useState(false), [notice, setNotice] = useState('');
  const readGen = useRef(0);
  const railRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const sequence = ++readGen.current; let live = true; fail(false);
    void window.allDesktop!.flow().then(s => { if (live && sequence === readGen.current) {setSnap(s);setLoadedScope(scope);} }, () => { if (live && sequence === readGen.current) fail(true); });
    return () => { live = false; };
  }, [status.lastRefresh,scope,reload]);
  const lane = laneChoice ?? defaultLane(snap);
  const projects = useMemo(() => {
    const ps = snap?.lanes.find(l => l.id === lane)?.projects ?? [];
    return ps.map(p => ({p, t:newest(p)})).sort((a,b) => b.t - a.t || a.p.name.localeCompare(b.p.name, 'zh-CN')).map(v=>v.p);
  }, [snap, lane]);
  const project = projects.find(p => p.id === projectId) ?? projects[0];
  const nodes = useMemo(() => [...(project?.sessions ?? [])].sort((a,b) => timestamp(b.updatedAt) - timestamp(a.updatedAt) || a.id.localeCompare(b.id)), [project]);
  const extents = useMemo(() => {
    const map = new Map<Provider, [number, number]>();
    nodes.forEach((s, i) => map.set(s.provider, [map.get(s.provider)?.[0] ?? i, i])); return map;
  }, [nodes]);
  const pages = Math.ceil(nodes.length / pageSize);
  // Pin an explicitly chosen node by identity, even when a refresh inserts
  // enough newer activity to push it to another page. On first entry only,
  // prefer the project's declared takeover to a merely more recent sibling.
  const selectedIndex = nodeId === null ? -1 : nodes.findIndex(s => s.id === nodeId);
  const takeoverIndex = page === null && nodeId === null && project?.takeover
    ? nodes.findIndex(s => equals(project.takeover,s)) : -1;
  const preferredIndex = selectedIndex < 0 ? takeoverIndex : selectedIndex;
  const currentPage = preferredIndex >= 0 ? Math.floor(preferredIndex/pageSize)
    : Math.min(page ?? 0, Math.max(pages - 1, 0));
  const start = currentPage * pageSize, shown = nodes.slice(start, start + pageSize);
  const node = preferredIndex >= 0 ? nodes[preferredIndex] : shown[0];
  const firstDated = nodes.findLast(s => Number.isFinite(timestamp(s.updatedAt)));
  const latestDated = nodes.find(s => Number.isFinite(timestamp(s.updatedAt)));
  const unassignedCount = laneCount(snap, 'unassigned');
  const noSources = !status.fixture && status.sources === 0 && status.sessions === 0 && !snap?.lanes.some(l=>l.projects.length);
  function closeRiver(){selectRiver(null);requestAnimationFrame(()=>{
    const el=riverTrigger.current?.isConnected?riverTrigger.current:document.querySelector('[data-forest-stage], [data-river-stage]');
    (el as HTMLElement|null)?.focus?.({preventScroll:true});});}
  function showRiverNode(r:SessionRef){
    riverTrigger.current=document.activeElement;selectRiver(r);setNotice('');
    requestAnimationFrame(()=>document.getElementById('flow-inspector')?.focus({preventScroll:true}));
  }
  function openUnassigned(){navigate('unassigned');setView('list');selectRiver(null);}
  function navigate(next: Lane) { chooseLane(next); setPage(null); setProjectId(null); setNodeId(null); setNotice(''); }
  function pickNode(s: FlowSession, nextPage: number) {
    chooseLane(lane); setProjectId(project.id); setPage(nextPage); setNodeId(s.id); setNotice('');
  }
  async function move(target: Track[] | 'auto',editing:FlowSession|undefined=node) {
    if (!editing) return;
    setBusyAdjust(true); setNotice('');
    try {
      const updated = await window.allDesktop!.setFlowTrack(refOf(editing), target === 'auto' ? null : target);
      ++readGen.current; setSnap(updated); fail(false);
      const dest = updated.lanes.flatMap(l => l.projects.map(p => ({l:l.id, p}))).find(({p}) => p.sessions.some(s => equals(editing,s)));
      if (dest) {
        chooseLane(dest.l); setProjectId(dest.p.id);
        const sorted = [...dest.p.sessions].sort((a,b) => timestamp(b.updatedAt) - timestamp(a.updatedAt) || a.id.localeCompare(b.id));
        const index = sorted.findIndex(s => equals(editing,s)); setNodeId(sorted[index].id); setPage(Math.floor(index/pageSize));
      }
      setNotice(target === 'auto' ? '已恢复自动归线。' : '已保存这条会话的主线归属。');
    } catch { setNotice('未能保存归属，请刷新后重试。'); }
    finally { setBusyAdjust(false); }
  }
  return <section className={'flow-page '+(view!=='list'?'flow-river-page':'flow-list-page')} data-flow-root="" data-testid="flow-page" aria-labelledby="flow-title">
    <header className="flow-header"><div><h1 id="flow-title">工作主线</h1><p>{view==='forest'?'看清项目与会话归属，接着上次的进展。':view==='river'?'从会话的交汇处，接着上次的进展。':'按项目回到上次停下的地方。'}</p></div>
      <div className="flow-view-actions"><div className="flow-view-switch" role="group" aria-label="主线视图">
        <button type="button" data-testid="flow-view-forest" aria-pressed={view==='forest'} onClick={()=>{if(view!=='forest')selectRiver(null);setView('forest');setNotice('');}}>3D 拓扑</button>
        <button type="button" data-testid="flow-view-river" aria-pressed={view==='river'} onClick={()=>{if(view!=='river')selectRiver(null);setView('river');setNotice('');}}>河流</button>
        <button type="button" data-testid="flow-view-list" aria-pressed={view==='list'} onClick={()=>{setView('list');selectRiver(null);setNotice('');}}>列表</button></div>
      {unassignedCount > 0 && <button className="flow-pending" data-testid="flow-unassigned" aria-pressed={view==='list'&&lane === 'unassigned'} onClick={openUnassigned}>
        <Icon name="stack" size={16}/>未归线 <b>{unassignedCount}</b></button>}
      </div>
    </header>
    <ReturnSuggestions key={scope} snapshot={!failed&&scope===loadedScope?snap:null} fixture={status.fixture}
      indexFailed={failed} retryIndex={()=>retry(v=>v+1)} hasSources={status.sources>0||status.fixture}/>
    {view==='list'&&<nav className="flow-tabs" aria-label="三条工作主线">{tracks.map(t =>
      <button key={t} className={`flow-tab track-${t}`} data-testid={`flow-track-${t}`} aria-pressed={lane === t} onClick={() => navigate(t)}>
        <Icon name={trackMark[t]} size={20}/><span>{names[t]}</span><small>{laneCount(snap,t)}</small>
      </button>)}</nav>}
    {failed ? <div className="flow-empty"><h2>暂时读不到主线</h2><p>你的记录未被更改。</p><button className="flow-secondary" onClick={() => retry(v=>v+1)}>重新读取</button></div>
    : !snap || loadedScope!==scope ? <div className="flow-empty" role="status">正在读取本地主线…</div>
    : view!=='list'?<>
      <div className="flow-river-frame">
        {view==='forest'?<ForestView snapshot={snap} demo={status.fixture} selectedRef={riverRef} onChange={()=>selectRiver(null)} onSelect={showRiverNode} onUnassigned={openUnassigned}/>
        :<RiverCanvas snapshot={snap} demo={status.fixture} selectedRef={riverRef} onWindowChange={()=>selectRiver(null)} onSelect={showRiverNode} onUnassigned={openUnassigned} onSources={openSources}/>}
        {riverHit&&<NodeDetail key={riverHit.node.id} lane={riverHit.lane} project={riverHit.project} node={riverHit.node}
          canvas backToGraph={closeRiver} fixture={status.fixture} busyAdjust={busyAdjust} setLane={v=>void move(v,riverHit.node)}
          openProject={()=>{chooseLane(riverHit.lane);setProjectId(riverHit.project.id);setNodeId(riverHit.node.id);setPage(null);setView('list');selectRiver(null);}}/>}
      </div>
      {noSources&&<div className="river-first-actions"><button className="flow-secondary" data-testid="flow-connect" onClick={openSources}><Icon name="connect" size={16}/>接入本机来源</button>
        {openDemo&&<button className="flow-link" data-testid="flow-demo" onClick={openDemo}>看看示例</button>}</div>}</>
    : noSources ? <div className="flow-empty flow-first">
        <div className="flow-empty-emblem"><Icon name="branch" size={40}/></div>
        <h2>接入第一个会话来源</h2><p>从已使用的工具接入本机会话，例如 Codex 或 Antigravity。<br/>接入后，可在「手边」搜索原会话。</p>
        <div className="flow-first-actions"><button className="flow-primary" data-testid="flow-connect" onClick={openSources}><Icon name="connect" size={17}/>接入本机来源</button>
        {openDemo && <button className="flow-secondary" data-testid="flow-demo" onClick={openDemo}>看看示例</button>}</div>
        <small>只读本机索引，不上传聊天内容。</small></div>
    : !project ? <div className="flow-empty"><Icon name={lane === 'unassigned' ? 'stack' : trackMark[lane]} size={30}/>
      <h2>{status.refreshing ? '正在整理会话' : `${names[lane]}还没有项目`}</h2>
      <p>{unassignedCount && lane !== 'unassigned' ? '有些会话暂未归线，可在「未归线」中调整。' : status.fixture ? '可以切换到其他有活动的主线。' : '切换到其他主线，或查看已接入的来源。'}</p>
      {!status.fixture && <button className="flow-secondary" data-testid="flow-connect" onClick={openSources}>查看会话来源</button>}</div>
    : <div className="flow-workspace">
      <div className="flow-project-bar"><div className="flow-project-picker"><Icon name="folder" size={21}/><span>项目</span>
        <select aria-label="选择项目" value={project.id} onChange={e => { chooseLane(lane); setProjectId(e.target.value); setNodeId(null); setPage(null); setNotice(''); }}>
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
        <span className="flow-total">{nodes.length} 个节点</span></div>
      <div className="flow-columns">
        <aside className="flow-project-aside" aria-label="项目脉络">
          <h2>项目脉络</h2>
          {project.intent ? <div className="flow-project-note"><h3>意图</h3><p>{project.intent}</p></div>
            : firstDated && <div className="flow-project-note"><h3>最早记录</h3><p>{dateText(firstDated.updatedAt, true)}</p></div>}
          {project.progress ? <div className="flow-project-note"><h3>已确认进展</h3><p>{project.progress}</p></div>
            : extents.size > 0 && <div className="flow-project-note"><h3>涉及工具</h3>
              <div className="flow-source-list">{providers.filter(p => extents.has(p)).map(p =>
                <span className={`src-${p}`} key={p}><i/>{sourceNames[p]}</span>)}</div></div>}
          {project.takeover ? <div className="flow-project-note"><h3>下一步</h3><p>从指定的 {sourceNames[project.takeover.provider]} 会话接手。</p></div>
            : latestDated && <div className="flow-project-note"><h3>最近活动</h3><p>{sourceNames[latestDated.provider]}<br/>{dateText(latestDated.updatedAt, true)}</p></div>}
          {project.itemId && <button className="flow-link" onClick={() => openItem(project.itemId!)}>查看事项 <Icon name="arrow" size={15}/></button>}
        </aside>
        <section className="flow-graph" aria-label="项目会话轨迹">
          <div className="flow-graph-heading"><h2>会话轨迹</h2><span><Icon name="clock" size={14}/>最近优先</span></div>
          {!nodes.length ? <p className="flow-no-nodes">此项目还没有会话节点。</p> : <>
            <ol className="flow-nodes" ref={railRef} aria-label="时间节点">
            {shown.map((s,i) => <li key={s.id}><button type="button" className={`flow-node src-${s.provider}`} data-testid="flow-node" data-node-id={s.id}
              aria-pressed={node.id === s.id} aria-controls="flow-inspector" onClick={() => {
                pickNode(s,currentPage);
                if (window.matchMedia('(max-width:680px)').matches) requestAnimationFrame(() => document.getElementById('flow-inspector')?.scrollIntoView({block:'start'}));
              }}
              onKeyDown={e => { if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                e.preventDefault(); const at = Math.max(0,Math.min(i + (e.key === 'ArrowDown' ? 1 : -1),shown.length-1));
                railRef.current?.querySelectorAll('button')[at]?.focus(); pickNode(shown[at], currentPage); }}>
              <Rail s={s} index={start+i} count={nodes.length} extents={extents} active={node.id === s.id}/>
              <span className="flow-node-text"><strong>{title(s)}</strong><span className="flow-node-meta"><b>{sourceNames[s.provider]}</b><time dateTime={s.updatedAt ?? undefined}>{dateText(s.updatedAt)}</time>
                {s.stale && <span>上次收录</span>}</span></span>
            </button></li>)}</ol>
            {pages > 1 && <div className="flow-pagination"><button disabled={currentPage === 0} aria-label="较新的节点" onClick={() => pickNode(nodes[(currentPage-1)*pageSize],currentPage-1)}>较新</button>
              <span>{currentPage+1} / {pages}</span><button disabled={currentPage+1>=pages} aria-label="较早的节点" onClick={() => pickNode(nodes[(currentPage+1)*pageSize],currentPage+1)}>较早</button></div>}
            <p className="flow-caption">轨道按工具区分，连线表示同项目活动。</p></>}
        </section>
        {node && <NodeDetail key={node.id} lane={lane} project={project} node={node} setLane={v => void move(v)} busyAdjust={busyAdjust} fixture={status.fixture}
          backToGraph={() => { const current = railRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]'); current?.focus(); current?.scrollIntoView({block:'center'}); }}/>}
      </div></div>}
    {notice && <p className="flow-feedback" role="status">{notice}</p>}
  </section>;
}
