import { useEffect, useRef, useState } from 'react';
import { SHORTCUTS, TRACK_NAMES } from '../shared/desktop';
import type { IndexedSession, Review, Shortcut, ShortcutStatus, SourcePermission, Provider, WorkItem, WorkspaceStatus } from '../shared/desktop';
import { ContinuationControl } from './continuation';
import { sessionTitle } from './session-locator';
import { sourceNames, SourcePermissions } from './sources';

const readScope: Record<Provider,string> = {
  dsh:'仅读取 sessions 中的会话日志，提取标题、ID、时间与定位信息。',
  codex:'仅读取会话日志及标题索引，提取标题、ID、时间与定位信息。',
  grokbot:'仅读取当前账号的本机会话缓存，提取 Bot ID、时间与定位信息。',
  antigravity:'仅读取本机索引的标题、时间和会话 ID，不读正文。',
  claude:'仅读取你已下载的 Claude Chat 导出；不登录云端或保存正文。',
};

const handClock = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function ActivityTime({value}:{value:string|null}){
  const stamp=value?Date.parse(value):NaN;
  return Number.isFinite(stamp)?<time className="hand-time" dateTime={value!} title={'最后活动（本地时间）：'+handClock.format(stamp)}>{handClock.format(stamp)}</time>
    :<span className="hand-time">时间未知</span>;
}

function HandSearchScope({visible, status, onConnected}:{
  visible:boolean; status:WorkspaceStatus; onConnected:()=>void;
}){
  const bridge=window.allDesktop!;
  const [scope,setScope]=useState<{enabled:SourcePermission[];defaults:SourcePermission[]}|null>(null);
  const [busy,setBusy]=useState<Provider|null>(null);
  const [notice,setNotice]=useState(''), [custom,setCustom]=useState(false);
  const lock=useRef(false), alive=useRef(false);
  const [revision,reload]=useState(0);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useEffect(()=>{
    if(!visible || status.fixture)return;
    let active=true;
    void bridge.sourcePermissions({op:'discover-defaults'}).then(next=>{
      if(active)setScope({enabled:next.enabled,defaults:next.defaults??[]});
    },()=>{if(active)setScope(null);});
    return ()=>{active=false;};
  },[bridge,visible,status.fixture,status.sources,revision]);
  async function connect(shown:SourcePermission){
    if(lock.current || status.fixture || !visible)return;
    lock.current=true;setBusy(shown.provider);setNotice('');
    try{
      const {draft}=await bridge.sourcePermissions({op:'prepare-default',provider:shown.provider});
      if(!alive.current)return;
      if(draft?.provider!==shown.provider || draft.directory!==shown.directory || !draft.token){
        setNotice('默认目录已变化，未授权读取。请核对更新后的目录。');reload(n=>n+1);return;
      }
      const next=await bridge.sourcePermissions({op:'enable',provider:shown.provider,token:draft.token});
      if(!alive.current)return;
      setScope(old=>({enabled:next.enabled,defaults:(old?.defaults??[]).filter(s=>s.provider!==shown.provider)}));
      setNotice('已接入 '+sourceNames[shown.provider]+'。索引完成后会自动重搜，无需重新输入。');
      onConnected();
    }catch{
      if(alive.current){setNotice('未能完成接入。请检查目录，或选择其他目录。');reload(n=>n+1);}
    }finally{lock.current=false;if(alive.current)setBusy(null);}
  }
  if(status.fixture || !visible)return null;
  const names=scope?.enabled.map(s=>sourceNames[s.provider]) ?? [...new Set(status.details.map(s=>sourceNames[s.provider]))];
  const candidates=scope?.defaults.filter(s=>!scope.enabled.some(e=>e.provider===s.provider))??[];
  return <section className="hand-search-scope" aria-label="搜索范围">
    <p className="scope-line">{names.length?'已接入的会话来源：'+names.join('、'):status.sources?'正在核对已接入的来源…':'还没有接入会话来源。'}</p>
    {candidates.length>0 && <><h2>还有未接入的本机来源</h2>
      <p className="scope-privacy">接入后会自动重搜。只在本机建立索引，不保存正文，不上传。</p>
      <ul>{candidates.map(s=><li key={s.provider}>
        <div><strong>{sourceNames[s.provider]}</strong><span className="source-path">{s.directory}</span>
          <small>{readScope[s.provider]}</small></div>
        <button type="button" className="quiet" disabled={!!busy} data-connect-default={s.provider}
          onClick={()=>void connect(s)}>{busy===s.provider?'正在接入…':'接入 '+sourceNames[s.provider]+' 并搜索'}</button>
      </li>)}</ul></>}
    {notice && <p className="feedback" role="status">{notice}</p>}
    <button type="button" className="quiet" disabled={!!busy} aria-expanded={custom}
      onClick={()=>setCustom(v=>!v)}>{custom?'收起来源设置':'管理来源或选择其他目录'}</button>
    {custom && <SourcePermissions onChange={()=>{onConnected();reload(n=>n+1);}}/>}
  </section>;
}

export function HandPage({ openItem, focusKey, status, onConnected }: {
  openItem: (id: string) => void; focusKey: number; status:WorkspaceStatus; onConnected:()=>void;
}) {
  const {fixture,lastRefresh,refreshing}=status;
  const [query, setQuery] = useState('');
  const [searchPhase,setSearchPhase]=useState<'pending'|'settled'|'error'>('pending');
  const [cursor, setCursor] = useState(0);
  const [items, setItems] = useState<WorkItem[]>([]);
  const [sessions, setSessions] = useState<IndexedSession[]>([]);
  const [shortcut, setShortcut] = useState<ShortcutStatus>();
  const [note, setNote] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const bridge = window.allDesktop!;
  useEffect(() => {
    input.current?.focus();
    void bridge.hand({ op: 'status' }).then(setShortcut, () => setNote('暂时无法获取快捷键状态。'));
  }, [bridge, focusKey]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      void Promise.all([bridge.workItems({ op: 'list', query, track: null, onlyAtHand: !query.trim() }),
        bridge.searchTitles(query)]).then(([next, rows]) => {
        if (live) { setItems(next); setSessions(rows); setSearchPhase('settled'); }
      }, () => { if (live) { setItems([]); setSessions([]); setSearchPhase('error'); } });
    }, 100);
    return () => { live = false; clearTimeout(timer); };
  }, [bridge, lastRefresh, status.sources, refreshing, query, focusKey]);
  const count = items.length + sessions.length;
  const selected = Math.min(cursor, Math.max(count - 1, 0));
  useEffect(()=>{
    const view=scroll.current, active=view?.querySelector<HTMLElement>('[data-highlighted="true"]');
    if(!view||!active||input.current!==document.activeElement)return;
    const bounds=view.getBoundingClientRect(),row=active.getBoundingClientRect();
    if(row.bottom>bounds.bottom)view.scrollTop+=row.bottom-bounds.bottom;
    else if(row.top<bounds.top)view.scrollTop-=bounds.top-row.top;
  },[selected]);
  useEffect(()=>{if(scroll.current)scroll.current.scrollTop=0;},[query,focusKey]);

  return <section className="hand-page" aria-labelledby="hand-heading">
    <h1 id="hand-heading">手边</h1>
    <label htmlFor="hand-search">找会话、事项或笔记</label>
    <input ref={input} id="hand-search" type="search" maxLength={256} value={query}
      placeholder="输入标题或会话 ID，按 Enter 继续"
      onChange={(e) => { setQuery(e.target.value); setCursor(0); setItems([]); setSessions([]); setSearchPhase('pending'); }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          setCursor(Math.max(0, Math.min(count - 1, selected + (event.key === 'ArrowDown' ? 1 : -1))));
        } else if (event.key === 'Enter' && count) {
          event.preventDefault();
          if (event.repeat) return;
          if (items[selected]) openItem(items[selected].id);
          else document.getElementById('hand-session-'+(selected - items.length))?.click();
        }
      }} />
    <div className="results-note" aria-live="polite">
      {searchPhase==='error'?'暂时无法读取本地索引，请刷新后重试。':query.trim() ? (count ? `找到 ${items.length} 个事项，显示 ${sessions.length} 条会话` : searchPhase==='pending'?'正在搜索…':refreshing?'正在刷新索引，结果会自动更新。':'当前索引中没有匹配结果。')
        : searchPhase==='pending'?'正在读取最近会话…':count?'跨工具按最后活动时间倒序，最新在前。':status.sources?'当前索引中还没有会话。':'接入来源后，最近的会话会自动出现在这里。'}
    </div>
    {!fixture && query.trim() && <HandSearchScope visible={searchPhase==='settled' && !count}
      status={status} onConnected={onConnected}/>}
    <div className="hand-result-scroll" ref={scroll}>
      {!!items.length && <h2 className="hand-group-label">{query.trim()?'匹配事项':'置顶事项'} <span>{items.length}</span></h2>}
      {!!items.length && <ul className="item-list" aria-label={query.trim()?'匹配事项':'置顶事项'}>
      {items.map((item, index) => <li key={item.id}>
        <button className="item-entry" data-highlighted={index === selected} onClick={() => openItem(item.id)}>
          <strong>{item.name}</strong>
          <small>{item.tracks.map((t) => TRACK_NAMES[t]).join(' / ')}{item.closed ? ' · 已关闭' : !item.atHand ? ' · 已收起' : ''}</small>
        </button>
      </li>)}</ul>}
      {!!sessions.length && <h2 className="hand-group-label">{query.trim()?'匹配会话':'最近会话'} <span>{sessions.length}</span></h2>}
      <ul className="item-list" aria-label={query.trim()?'匹配会话':'最近会话'}>
      {sessions.map((row, index) => <li key={JSON.stringify([row.provider,row.profile,row.nativeId])}>
        <ContinuationControl variant="hand" compact session={row} fixture={fixture}
          run={act => bridge.continueSession({provider:row.provider,profile:row.profile,nativeId:row.nativeId},act)}
          renderPrimary={({label,disabled,click}) => <button className="item-entry" id={'hand-session-'+index}
            disabled={disabled} data-highlighted={index + items.length === selected} onClick={click}>
            <span className="hand-title-line"><strong>{sessionTitle(row)}</strong><ActivityTime value={row.updatedAt}/></span>
            <small>{sourceNames[row.provider]}{row.stale ? ' · 上次收录' : ''} · {label}</small>
          </button>}/>
      </li>)}
      </ul>
    </div>
    <div className="hand-settings">
      {shortcut && <label>唤起快捷键
        <select value={shortcut.preferred} onChange={(e) => {
          void bridge.hand({ op: 'shortcut', value: e.target.value as Shortcut }).then(setShortcut,
            () => setNote('未能更改快捷键。'));
        }}>{SHORTCUTS.map((key) => <option key={key}>{key}</option>)}</select>
      </label>}
      <p role="status" className="results-note">{note || (shortcut?.conflict
        ? `${shortcut.preferred} 未能注册。可从托盘打开${shortcut.active ? '，或继续使用 ' + shortcut.active : ''}。`
        : shortcut?.active ? `${shortcut.active} 打开手边 · Esc 收起` : '可从 Windows 托盘打开手边。')}</p>
      <button className="quiet" onClick={() => void bridge.hand({ op: 'quit' })}>退出 O</button>
    </div>
  </section>;
}

export function ReviewPage({ lastRefresh }: { lastRefresh: number | null }) {
  const [items, setItems] = useState<Review[]>([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const bridge = window.allDesktop!;
  useEffect(() => {
    let live = true;
    void bridge.review({ op: 'list' }).then((rows) => { if (live) setItems(rows); },
      () => { if (live) setNotice('无法读取待审批记录。'); });
    return () => { live = false; };
  }, [bridge, lastRefresh]);

  async function choose(review: Review, op: 'approve' | 'reject') {
    setBusy(true);
    try {
      setItems(await bridge.review({ op, kind: review.kind, id: review.id, version: review.version }));
      setNotice(op === 'approve' ? '已从 O 移除，原工具不受影响。' : '已保留，不会自动重提这条候选。');
    } catch {
      setNotice('影响范围可能已变化。请查看更新后的预览，再决定。');
      try { setItems(await bridge.review({ op: 'list' })); } catch { /* keep notice */ }
    } finally { setBusy(false); }
  }
  return <section className="forget-page" aria-labelledby="forget-heading">
    <h1 id="forget-heading">遗忘审批</h1>
    <p>只有你批准，才会移除 O 自己保管的记录。不会删除原工具里的会话。</p>
    {notice && <p className="feedback" role="status">{notice}</p>}
    {!items.length && <p className="results-note">没有待审批事项。</p>}
    {items.map((item) => <article className="item-block" key={item.id}>
      <h2>{item.kind === 'note' ? '临时笔记' : '会话入口'}：{item.label}</h2>
      <p>{item.reason}</p>
      <p className="results-note">{item.kind === 'note'
        ? '会删除笔记和它的搜索记录，不碰事项意图或已确认进展。'
        : '会删除 O 中的入口、相应绑定和搜索记录，防止重扫复现。'}</p>
      {!!item.affected.length && <ul className="review-impact">
        {item.affected.map((a) => <li key={a.itemId}>{a.name}{a.takeover ? ' — 当前接手将置空' : ''}</li>)}
      </ul>}
      {item.kind === 'session' && !item.affected.length && <p className="results-note">没有受影响的事项绑定。</p>}
      <div className="actions">
        <button className="quiet" disabled={busy} onClick={() => void choose(item, 'reject')}>保留</button>
        <button className="danger" disabled={busy} onClick={() => void choose(item, 'approve')}>批准遗忘</button>
      </div>
    </article>)}
  </section>;
}
