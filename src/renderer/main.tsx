import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import type { DesktopBridge, IndexedSession, SourceStatus, StewardLayout, WorkspaceStatus } from '../shared/desktop';
import './style.css';
import { ItemsPage } from './items';
import { sessionTitle } from './session-locator';
import { HandPage, ReviewPage } from './hand';
import { sourceNames, SourcePermissions } from './sources';
import { FlowPage } from './flow';
import { StewardPanel } from './steward';
import { SettlementsPage } from './settlements';
import { WorkspaceDivider, WorkspaceFocusToggle, splitShare } from './split-layout';

declare global {
  interface Window { allDesktop?: DesktopBridge }
}

const stateLabels: Record<SourceStatus['status'], string> = {
  ready: '可读取', partial: '部分记录', unavailable: '暂不可用',
};
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
function sourceNote(source: SourceStatus) {
  if (source.status === 'unavailable') {
    const codes = source.issues.map((issue) => issue.code);
    if (codes.includes('permission_denied')) return ' · 无读取权限';
    if (codes.includes('not_found') || codes.includes('codex_log_directories_not_available')) return ' · 找不到日志目录';
    return ' · 保留上次收录';
  }
  return source.scope === 'desktop-cache-only' ? ' · 仅本机缓存' :
    source.scope==='desktop-index'?' · 本机对话索引':source.scope==='desktop-export'?' · 本机导出快照':'';
}

const issueNames: Record<string, string> = {
  not_found: '文件或目录不存在', permission_denied: '无读取权限', invalid_zstd: '压缩日志无效',
  incomplete_log: '日志尾部不完整', metadata_header_only: '大日志已核对原始会话头，正文由后台分段整理', not_rollout: '非会话文件', dsh_unsupported_version: '暂不支持的 DSH 版本',
  dsh_unknown_format: '未知 DSH 格式', superseded_dsh_log: '已被新版代替', other_grok_account: '非当前 Grok 账户',
  antigravity_index_format:'无法读取 Antigravity 对话索引；请检查应用版本或稍后刷新',
  claude_export_format:'不是可识别的 Claude Chat 导出，请核对 conversations.json',
  desktop_row_limit:'达到本机索引条数上限',desktop_invalid_row:'已略过不符合会话格式的条目',
  grok_cloud_history_unknown: '云端完整性未知', grok_earlier_messages_truncated: '本地副本早期内容被裁剪',
  not_grok_replica: '非会话副本', grok_hashed_keys_unverified: '未知哈希缓存格式',
  grok_unsupported_schema: '未知 Grok 缓存版本', forgotten: '已批准遗忘', duplicate_page: '重复分页',
};
function SessionDirectory({ status, onChange }: { status: WorkspaceStatus; onChange: () => void }) {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<IndexedSession[] | 'error' | null>(null);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void window.allDesktop!.searchTitles(query).then(
        (found) => { if (active) setRows(found); },
        () => { if (active) setRows('error'); },
      );
    }, 120);
    return () => { active = false; clearTimeout(timer); };
  }, [query, status.lastRefresh, status.sources]);
  return (
    <section className="directory" aria-labelledby="heading">
      <h1 id="heading">会话目录</h1>
      <p>{status.fixture ? '这是合成样本，不读取你的真实对话。' : '仅列出本机索引，不保存聊天正文。'}</p>
      <div className="source-list" aria-label="会话来源状态">
        {status.details.map((source) => <div key={source.provider + ':' + source.profile}>
          <div className="source-line"><strong>{sourceNames[source.provider]}</strong>
            <span>{stateLabels[source.status]}{sourceNote(source)}</span></div>
          {!status.fixture && <details className="scan-detail">
            <summary>{source.files.discovered ?? 0} 个文件 / 本轮 {source.observed} 条独立会话</summary>
            <p>解析 {source.files.parsed ?? 0} · 跳过 {source.files.skipped ?? 0} · 失败 {source.files.failed ?? 0}</p>
            {source.issues.map((issue) => <p key={issue.code}>{issueNames[issue.code] ?? `其他限制（${issue.code}）`}：{issue.count}</p>)}
          </details>}
        </div>)}
      </div>
      <label htmlFor="session-search">按会话标题或 ID 搜索</label>
      <input id="session-search" type="search" value={query} maxLength={256}
        placeholder="例如：已归档" onChange={(event) => setQuery(event.target.value)} />
      {rows === null ? <p className="results-note">正在读取本地索引…</p>
        : rows === 'error' ? <p className="results-note">暂时读不到索引，请刷新重试。</p>
        : rows.length === 0 ? <p className="results-note">{status.refreshing ? '正在建立索引…'
          : query.trim() ? '没有匹配的会话。试试更短的关键词。' : '尚未发现会话。'}</p>
        : <ul className="results" aria-label="会话搜索结果">
          {rows.map((row) => <li key={[row.provider, row.profile, row.nativeId].join(':')}>
            <span>{sessionTitle(row)}
              {!status.fixture && <details className="session-inspect"><summary>查看本地定位</summary>
                <small>{row.archived && '归档 · '}{row.compressed && '压缩日志 · '}
                  {row.updatedAt ? new Date(row.updatedAt).toLocaleString('zh-CN') : '时间未知'}</small>
                <code>{row.nativeId}</code>
              </details>}</span>
            <small>{sourceNames[row.provider]}{row.stale && ' · 上次收录'}</small>
          </li>)}
        </ul>}
      {!status.fixture && <SourcePermissions onChange={onChange} />}
    </section>
  );
}

function App() {
  const [result, setResult] = useState<WorkspaceStatus | 'loading' | 'error'>('loading');
  const [manual, setManual] = useState(false);
  type Page = 'flow' | 'directory' | 'items' | 'hand' | 'review' | 'sources' | 'settlements';
  const [page, setPage] = useState<Page>('flow');
  const [receiptStart,setReceiptStart]=useState<'rules'|'cards'>('rules');
  const [demoNote, setDemoNote] = useState('');
  const more = useRef<HTMLDetailsElement>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const stewardEntry = useRef<HTMLButtonElement>(null);
  const [dockChoice,setDockChoice] = useState<boolean|null>(null);
  const ready = typeof result === 'object';
  const folded = dockChoice ?? (ready && !!result.stewardCollapsed);
  const [layoutChoice, setLayoutChoice] = useState<StewardLayout | null>(null);
  const stored = (ready && result.stewardLayout) || undefined;
  const layout = layoutChoice ?? { focus: !!stored?.focus, share: splitShare(stored?.share ?? 45) };
  const layoutRef = useRef(layout);
  const lastWorkspaceFocus = useRef<HTMLElement | null>(null);
  const [layoutSaveFailed, setLayoutSaveFailed] = useState(false);
  const focused = ready && !folded && layout.focus;
  useLayoutEffect(() => { layoutRef.current = layout; }, [layout]);
  function updateLayout(next: StewardLayout, persist = true) {
    if (next.share !== layoutRef.current.share || next.focus !== layoutRef.current.focus) {
      layoutRef.current = next;
      setLayoutChoice(next);
    }
    if (persist) {
      void window.allDesktop?.steward({ op: 'layout', ...next }).then(
        () => setLayoutSaveFailed(false), () => setLayoutSaveFailed(true));
    }
  }
  function toggleWorkspace() {
    updateLayout({ ...layoutRef.current, focus: !focused });
    requestAnimationFrame(() => {
      if (!focused) {
        const dock = document.getElementById('steward-dock');
        (dock?.querySelector<HTMLElement>('.steward-footer textarea:not(:disabled)') ??
          dock?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus({ preventScroll: true });
      } else if (lastWorkspaceFocus.current?.isConnected) {
        lastWorkspaceFocus.current.focus({ preventScroll: true });
      }
    });
  }
  function go(next: Page) {
    if (more.current) more.current.open = false;
    // Includes global Hand shortcut, which keeps its original listener across page changes.
    if (layoutRef.current.focus) updateLayout({ ...layoutRef.current, focus: false });
    setPage(next);
    if (next !== 'flow') setDemoNote('');
    workspace.current?.scrollTo(0,0);
  }
  const [itemId, setItemId] = useState('');
  const [handFocus, setHandFocus] = useState(0);
  async function check() {
    setManual(true);
    try {
      if (!window.allDesktop) throw new Error('Desktop bridge unavailable');
      setResult(await window.allDesktop.refreshDirectory());
    } catch {
      setResult('error');
    } finally {
      setManual(false);
    }
  }
  useEffect(() => {
    let active = true;
    function getStatus() {
      if (!window.allDesktop) { setResult('error'); return; }
      void window.allDesktop.getWorkspaceStatus().then(
        (value) => { if (active) setResult(value); },
        () => { if (active) setResult('error'); },
      );
    }
    getStatus();
    const poll = setInterval(() => { if (!document.hidden) getStatus(); }, 1500);
    return () => { active = false; clearInterval(poll); };
  }, []);
  useEffect(() => window.allDesktop?.onHandRequested(() => {
    go('hand'); setHandFocus((value) => value + 1);
  }), []);
  useEffect(() => {
    const dismiss = (e: PointerEvent) => {
      if (more.current?.open && e.target instanceof Node && !more.current.contains(e.target)) more.current.open = false;
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && more.current?.open) {
        e.stopImmediatePropagation(); more.current.open = false; more.current.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', dismiss); window.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', dismiss); window.removeEventListener('keydown', escape, true); };
  }, []);
  useEffect(() => {
    if (page !== 'hand') return;
    const hide = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && !(event.target instanceof Element && event.target.closest('.steward-dock'))) {
        event.preventDefault();
        void window.allDesktop?.hand({ op: 'hide' }).catch(() => {});
      }
    };
    window.addEventListener('keydown', hide);
    return () => window.removeEventListener('keydown', hide);
  }, [page]);
  function setFolded(next:boolean){
    if(next===folded)return;
    if(next && layoutRef.current.focus) updateLayout({ ...layoutRef.current, focus: false });
    setDockChoice(next);
    if(next)stewardEntry.current?.focus();
    void window.allDesktop?.steward({op:'dock',collapsed:next}).catch(()=>{});
  }

  return (
    <main className={'workbench shell shell-' + page + ' workspace-frame'}>
      <header className="app-bar">
        <div className="app-brand"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M5 18V7m0 9c0-6 7-2 7-9V4m0 14c0-6 7-2 7-9V7" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
          <circle cx="5" cy="18" r="2.5" fill="currentColor"/><circle cx="12" cy="4" r="2" fill="currentColor"/><circle cx="19" cy="7" r="2" fill="currentColor"/>
        </svg><span className="wordmark">ALL</span></div>
        {ready && <nav className="app-nav" aria-label="工作区">
          <button id="nav-main" aria-current={page === 'flow' ? 'page' : undefined} onClick={() => go('flow')}>主线</button>
          <button aria-current={page === 'hand' ? 'page' : undefined}
            onClick={() => { go('hand'); setHandFocus((n) => n + 1); }}>手边</button>
          <button ref={stewardEntry} className="steward-entry" aria-controls="steward-dock" aria-expanded={!folded}
            onClick={() => setFolded(!folded)}>总管</button>
          <details ref={more} className="more-nav"><summary>更多</summary>
            <div className="more-menu">
              <button aria-current={page === 'settlements' ? 'page' : undefined} onClick={() => {setReceiptStart('rules');go('settlements');}}>任务结算卡</button>
              <button aria-current={page === 'directory' ? 'page' : undefined} onClick={() => go('directory')}>会话目录</button>
              <button aria-current={page === 'items' ? 'page' : undefined} onClick={() => { setItemId(''); go('items'); }}>事项</button>
              <button aria-current={page === 'review' ? 'page' : undefined} onClick={() => go('review')}>遗忘审批</button>
            </div>
          </details>
        </nav>}
        <div className="workspace-tools">
          {ready&&!!result.pendingSettlementRatings&&<button className="receipt-badge" onClick={()=>{setReceiptStart('cards');go('settlements');}}>待评分 {result.pendingSettlementRatings}</button>}
          {layoutSaveFailed && <small role="status">布局仅在本次生效</small>}
          {ready && !folded && <WorkspaceFocusToggle focused={focused} toggle={toggleWorkspace}/>}
          <span className={'local app-mode' + (ready && result.fixture ? ' demo-mode' : '')}>{ready && result.fixture ? '示例工作区' : '本机工作区'}</span>
        </div>
      </header>
      <div className="workspace-layout" data-steward-open={ready && !folded} data-workspace-hidden={focused}
        style={{ '--steward-share': layout.share + '%' } as CSSProperties}>
      <div id="workspace-pane" className="workspace-pane" hidden={focused} ref={workspace}
        onFocusCapture={e => { if (e.target instanceof HTMLElement) lastWorkspaceFocus.current = e.target; }}>
      {demoNote && page === 'flow' && <p className="shell-notice" role="status">{demoNote}</p>}
      {ready && page === 'flow' ? <FlowPage status={result} openSources={() => go('sources')}
        openDemo={!result.demoAvailable ? undefined : () => {
          void window.allDesktop!.hand({op:'demo'}).then(() => setDemoNote('已另开示例窗口。你的工作区没有改变。'),
            () => setDemoNote('未能打开示例窗口。你仍可直接接入自己的来源。'));
        }}
        openItem={(id) => { setItemId(id); go('items'); }} />
        : ready && page === 'sources' ? <section className="directory connect-page">
          <button className="quiet back-button" onClick={() => go('flow')}>‹ 返回主线</button><h1>接入会话来源</h1>
          <SourcePermissions onChange={() => { void window.allDesktop!.getWorkspaceStatus().then(setResult, () => {}); go('flow'); }}/>
        </section>
        : ready && page === 'hand' ? <HandPage status={result} focusKey={handFocus}
        onConnected={()=>{void window.allDesktop!.getWorkspaceStatus().then(setResult,()=>{});}}
        openItem={(id) => { setItemId(id); go('items'); }} />
        : ready && page === 'settlements' ? <SettlementsPage key={receiptStart} initialTab={receiptStart}/>
        : ready && page === 'review' ? <ReviewPage lastRefresh={result.lastRefresh} />
        : ready && page === 'items' ? <ItemsPage fixture={result.fixture} key={itemId} initialId={itemId}
        openReviews={() => go('review')} lastRefresh={result.lastRefresh} />
        : ready && page === 'directory' ? <SessionDirectory status={result} onChange={() => {
          void window.allDesktop?.getWorkspaceStatus().then(setResult, () => {});
        }} /> : <section className="empty" aria-labelledby="heading">
        <svg className="mark" width="52" height="52" viewBox="0 0 52 52" aria-hidden="true">
          <rect width="52" height="52" rx="14" fill="currentColor" />
          <path d="M13 30h6v8h-6zm10-7h6v15h-6zm10-9h6v24h-6z" fill="#fff" />
        </svg>
        <h1 id="heading">把想推进的事放到手边</h1>
        <p>还没有接入会话来源。当前版本不会读取你的聊天记录。</p>
      </section>}
      <footer className="status">
        <div role="status">
          {ready ? <>
            <div data-ready="yes">{result.refreshFailed ? '刷新未完成，保留上次索引'
              : manual || result.refreshing ? '正在刷新…' : '本地索引'}</div>
            <div className="counts"><span data-count="sources">{result.sources}</span> 个来源<span className="separator">/</span><span data-count="sessions">{result.sessions}</span> 条会话</div>
            {result.lastRefresh !== null && <div className="counts">上次刷新 {timeFormat.format(result.lastRefresh)}</div>}
          </> : <div>{result === 'loading' ? '正在打开本地工作区…' : '无法读取本地状态，请重试。'}</div>}
        </div>
        <button type="button" onClick={() => void check()} disabled={result === 'loading' || manual}>
          {ready && (result.fixture || result.sources > 0) ? '刷新会话目录' : '检查本地状态'}
        </button>
      </footer>
      </div>
      {ready && !folded && !focused && <WorkspaceDivider share={layout.share}
        onShare={(share, persist) => updateLayout({ ...layoutRef.current, share }, persist)}/>}
      {ready && <aside id="steward-dock" className="steward-dock" aria-label="常驻总管" hidden={folded}>
        <StewardPanel embedded visible={!folded} onCollapse={() => setFolded(true)}/>
      </aside>}
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).get('panel')==='steward' ? <StewardPanel/> : <App />);
