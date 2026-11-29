import {PROVIDER_NAMES} from '../shared/desktop';
import { useEffect, useState } from 'react';
import { TRACK_NAMES } from '../shared/desktop';
import type { IndexedSession, ItemCommand, ItemFields, SessionRef, Track, WorkItem } from '../shared/desktop';
import { ContinuationControl } from './continuation';
import { sessionTitle } from './session-locator';

const names = PROVIDER_NAMES;
const tracks = Object.keys(TRACK_NAMES) as Track[];
const key = (s: SessionRef) => [s.provider, s.profile, s.nativeId].join('/');
const defaults: ItemFields = { name: '', intent: '', progress: '', tracks: ['software'] };

function ItemEditor({ initial, onSave, onCancel, busy }: {
  initial: ItemFields; onSave: (fields: ItemFields) => void; onCancel: () => void; busy: boolean;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <form className="item-form" onSubmit={(event) => { event.preventDefault(); onSave(draft); }}>
      <label htmlFor="item-name">事项名称</label>
      <input id="item-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        maxLength={120} required />
      <fieldset>
        <legend>主线（可多选）</legend>
        {tracks.map((track) => <label key={track}><input type="checkbox" checked={draft.tracks.includes(track)}
          onChange={(e) => setDraft({ ...draft, tracks: e.target.checked
            ? [...draft.tracks, track] : draft.tracks.filter((k) => k !== track) })} />{TRACK_NAMES[track]}</label>)}
      </fieldset>
      <label htmlFor="item-intent">为什么做</label>
      <textarea id="item-intent" value={draft.intent} maxLength={4000}
        onChange={(e) => setDraft({ ...draft, intent: e.target.value })} />
      <label htmlFor="item-progress">上次确认的进展</label>
      <textarea id="item-progress" value={draft.progress} maxLength={4000}
        onChange={(e) => setDraft({ ...draft, progress: e.target.value })} />
      <label htmlFor="item-next">下一步 <small>选填</small></label>
      <textarea id="item-next" value={draft.nextStep??''} maxLength={4000} placeholder="下次回来，先做哪一件事？"
        onChange={(e) => setDraft({ ...draft, nextStep: e.target.value })} />
      <label htmlFor="item-blocker">当前阻碍 <small>选填</small></label>
      <textarea id="item-blocker" value={draft.blocker??''} maxLength={4000} placeholder="例如：等对方确认试用时间"
        onChange={(e) => setDraft({ ...draft, blocker: e.target.value })} />
      <div className="actions"><button disabled={busy || !draft.name.trim() || !draft.tracks.length}>保存事项</button>
        <button type="button" className="quiet" onClick={onCancel}>取消</button></div>
    </form>
  );
}

export function ItemsPage({ lastRefresh, initialId = '', openReviews, fixture = false }: {
  lastRefresh: number | null; initialId?: string; openReviews: () => void; fixture?: boolean;
}) {
  const bridge = window.allDesktop!;
  const [all, setAll] = useState<WorkItem[]>([]);
  const [current, setCurrent] = useState(initialId);
  const [filter, setFilter] = useState<Track | ''>('');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<'new' | 'edit' | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [sessionQuery, setSessionQuery] = useState('');
  const [candidates, setCandidates] = useState<IndexedSession[]>([]);
  const [other, setOther] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [keepNote, setKeepNote] = useState(false);
  const item = all.find((value) => value.id === current);
  const owner = item?.takeover && item.sessions.find(s => key(s) === key(item.takeover!));

  useEffect(() => {
    let active = true;
    void bridge.workItems({ op: 'list', query: '', track: null }).then(
      (rows) => { if (active) setAll(rows); },
      () => { if (active) setNote('无法读取本地事项。请稍后重试。'); },
    );
    return () => { active = false; };
  }, [bridge, lastRefresh]);

  useEffect(() => {
    if (!showPicker) return;
    let active = true;
    const timer = setTimeout(() => {
      void bridge.searchTitles(sessionQuery).then(
        (rows) => { if (active) setCandidates(rows); },
        () => { if (active) setNote('无法读取会话目录，请刷新后重试。'); },
      );
    }, 100);
    return () => { active = false; clearTimeout(timer); };
  }, [bridge, showPicker, sessionQuery, lastRefresh]);

  function select(id: string) {
    setCurrent(id); setEditing(null); setConfirm(false); setShowPicker(false); setSessionQuery('');
    setOther(''); setNote('');
  }

  async function save(command: ItemCommand, message: string) {
    setBusy(true); setNote('');
    try {
      const rows = await bridge.workItems(command);
      if (command.op === 'remove') select('');
      else if (rows[0]) setCurrent(rows[0].id);
      setAll(await bridge.workItems({ op: 'list', query: '', track: null }));
      setEditing(null);
      if (command.op === 'bind') setShowPicker(false);
      setNote(message);
    } catch {
      setNote('没有保存。请确认事项或来源会话仍然可用，再重试。');
    } finally { setBusy(false); }
  }

  const visible = all.filter((x) => (!filter || x.tracks.includes(filter))
    && [x.name, ...x.notes.map((n) => n.body)].some((value) =>
      value.normalize('NFKC').toLowerCase().includes(query.normalize('NFKC').trim().toLowerCase())));

  async function propose(session: SessionRef) {
    try {
      await bridge.review({ op: 'propose', session });
      openReviews();
    } catch { setNote('未能提出遗忘，原会话入口未改动。'); }
  }

  return (
    <section className="items" aria-labelledby="items-heading">
      <div className="section-heading">
        <h1 id="items-heading">{item?.name ?? '事项'}</h1>
        {item ? <button className="quiet" onClick={() => select('')}>返回事项</button>
          : !editing && <button onClick={() => { setEditing('new'); setNote(''); }}>新建事项</button>}
      </div>
      {note && <p className="feedback" role="status">{note}</p>}
      {editing
        ? <ItemEditor key={editing + current} initial={editing === 'edit' && item ? item : defaults}
          busy={busy} onCancel={() => setEditing(null)} onSave={(fields) => void save(
            editing === 'edit' && item ? { op: 'update', id: item.id, fields } : { op: 'create', fields }, '已保存事项。')} />
        : !item ? <>
          <p>这里保存你写下的意图和确认过的进展。日常续聊直接从「主线」或「手边」打开即可。</p>
          <div className="item-filters">
            <label>搜索事项<input type="search" maxLength={120} value={query} onChange={(e) => setQuery(e.target.value)} /></label>
            <label>按主线筛选<select value={filter} onChange={(e) => setFilter(e.target.value as Track | '')}>
              <option value="">全部主线</option>
              {tracks.map((track) => <option value={track} key={track}>{TRACK_NAMES[track]}</option>)}
            </select></label>
          </div>
          {visible.length ? <ul className="item-list">{visible.map((row) => (
            <li key={row.id}><button className="item-entry" onClick={() => select(row.id)}>
              <strong>{row.name}</strong><small>{row.tracks.map((t) => TRACK_NAMES[t]).join(' / ')}</small>
            </button></li>
          ))}</ul> : <p className="results-note">{all.length ? '没有匹配的事项。试试其他关键词或主线。'
            : '还没有事项。可以先记下一个想推进的事，不必绑定会话。'}</p>}
        </> : <>
          <div className="details">
            <p className="item-track-label">{item.tracks.map((t) => TRACK_NAMES[t]).join(' / ')}</p>
            <dl><dt>为什么做</dt><dd>{item.intent || '尚未记录'}</dd>
              <dt>上次确认的进展</dt><dd>{item.progress || '尚未记录'}</dd>
              <dt>下一步</dt><dd>{item.nextStep || '尚未记录'}</dd>
              <dt>当前阻碍</dt><dd>{item.blocker || '尚未记录'}</dd></dl>
            <button className="quiet" onClick={() => setEditing('edit')}>编辑事项</button>
            <button className="quiet" disabled={busy || item.closed} onClick={() => void save(
              { op: 'hand', id: item.id, enabled: !item.atHand }, item.atHand ? '已从手边收起，仍可搜索。' : '已放到手边。'
            )}>{item.atHand ? '从手边收起' : '放到手边'}</button>
          </div>

          <div className="item-block">
            <h2>当前接手：{item.takeover ? names[item.takeover.provider] : '未指定'}</h2>
            <p className="results-note">最近活跃的会话不会自动接手。</p>
            {owner && !owner.inactive
              ? <ContinuationControl key={current+key(owner)} session={owner} fixture={fixture}
                  disabled={busy} variant="item" run={act => bridge.continueItem(current,act)}
                  renderPrimary={({label,disabled,click}) => <button disabled={disabled} data-testid="item-continue" onClick={click}>{label}</button>}/>
              : <p className="results-note">{item.takeover ? '接手来源暂不可用，请检查原来源和账户。' : '指定接手会话后可从这里继续。'}</p>}
            <div className="actions">
              <button className="quiet" disabled={busy || !item.takeover} onClick={() => void save(
                { op: 'takeover', id: item.id, session: null }, '已取消指定接手方。')}>取消指定</button>
            </div>
          </div>

          <div className="item-block">
            <h2>已绑定会话</h2>
            {!item.sessions.length && <p className="results-note">尚未绑定会话，可以先保留这个事项。</p>}
            {item.sessions.map((s) => {
              const owner = item.takeover && key(item.takeover) === key(s);
              return <div className="binding" key={key(s)}>
                <div><strong>{s.inactive ? '非当前账户的会话' : sessionTitle(s)}</strong>
                  <small>{names[s.provider]}{owner ? ' · 接手中' : ''}{s.stale ? ' · 上次收录' : ''}
                    {s.updatedAt ? '　活动于 ' + new Date(s.updatedAt).toLocaleString('zh-CN') : ''}</small></div>
                <div className="actions">
                  <button className="quiet" disabled={busy || !!owner || s.inactive} onClick={() => void save(
                    { op: 'takeover', id: item.id, session: s }, '已指定当前接手方。')}>指定接手</button>
                  <button className="quiet" disabled={busy} onClick={() => void save(
                    { op: 'unbind', id: item.id, session: s }, '已解除绑定；原会话未删除。')}>解除绑定</button>
                  <button className="quiet danger" disabled={busy || s.inactive} onClick={() => void propose(s)}>提议忘记此入口</button>
                </div>
              </div>;
            })}
            <button className="quiet" onClick={() => setShowPicker(!showPicker)}>{showPicker ? '收起会话选择' : '绑定会话'}</button>
            {showPicker && <div className="picker">
              <label htmlFor="binding-search">查找要绑定的会话（标题或 ID）</label>
              <input id="binding-search" type="search" maxLength={256} value={sessionQuery}
                onChange={(e) => setSessionQuery(e.target.value)} />
              {!candidates.length && <p className="results-note">没有可绑定的会话。请检查会话目录。</p>}
              {candidates.map((s) => <button className="item-entry" key={key(s)}
                disabled={busy || item.sessions.some((bound) => key(bound) === key(s))}
                onClick={() => void save({ op: 'bind', id: item.id, session: s }, '会话已绑定。')}>
                {sessionTitle(s)} <small>{names[s.provider]} · {s.nativeId.slice(0, 8)}</small>
              </button>)}
            </div>}
          </div>

          <div className="item-block">
            <h2>关联事项</h2>
            {item.related.map((x) => <div className="actions" key={x.id}>
              <button className="quiet" onClick={() => select(x.id)}>{x.name}</button>
              <button className="quiet" disabled={busy} onClick={() => void save(
                { op: 'unlink', id: item.id, other: x.id }, '已移除关联。')}>移除关联</button>
            </div>)}
            <div className="actions">
              <select aria-label="选择要关联的事项" value={other} onChange={(e) => setOther(e.target.value)}>
                <option value="">选择要关联的事项</option>
                {all.filter((x) => x.id !== item.id && !item.related.some((r) => r.id === x.id))
                  .map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
              <button className="quiet" disabled={busy || !other} onClick={() => {
                void save({ op: 'link', id: item.id, other }, '事项已关联。'); setOther('');
              }}>添加关联</button>
            </div>
          </div>
          <div className="item-block">
            <h2>临时笔记</h2>
            {item.notes.map((n) => <p className="item-note" key={n.id}>{n.body}
              {n.kept && <small>已标为保留</small>}</p>)}
            <form className="item-form" onSubmit={(event) => {
              event.preventDefault();
              void save({ op: 'note', id: item.id, body: noteDraft, kept: keepNote }, '已保存临时笔记。');
              setNoteDraft(''); setKeepNote(false);
            }}>
              <label htmlFor="temp-note">记一条临时笔记</label>
              <textarea id="temp-note" maxLength={4000} value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} />
              <label><input type="checkbox" checked={keepNote} onChange={(e) => setKeepNote(e.target.checked)} /> 标为保留</label>
              <button disabled={busy || !noteDraft.trim()}>保存临时笔记</button>
            </form>
          </div>
          <div className="item-block">
            <button className="quiet" disabled={busy} onClick={() => void save({ op: 'closed', id: item.id, enabled: !item.closed },
              item.closed ? '已重新打开事项。' : '已关闭事项。未标为保留的临时笔记进入遗忘审批。')}>
              {item.closed ? '重新打开事项' : '关闭事项'}
            </button>
            {confirm ? <div className="actions"><p>仅删除 O 里的事项，不会删除原会话。</p>
              <button className="danger" disabled={busy} onClick={() => void save(
                { op: 'remove', id: item.id }, '事项已删除。')}>确认删除事项</button>
              <button className="quiet" onClick={() => setConfirm(false)}>取消</button>
            </div> : <button className="quiet danger" onClick={() => setConfirm(true)}>删除事项</button>}
          </div>
        </>}
    </section>
  );
}
