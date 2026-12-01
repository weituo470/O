import { useId } from 'react';
import type { IndexedSession } from '../shared/desktop';
import {PROVIDER_NAMES} from '../shared/desktop';
import './session-locator.css';

export function sessionTitle(row: Pick<IndexedSession,'title'|'nativeId'>) {
  const id = row.nativeId;
  const short = id.length > 18 ? id.slice(0,6)+'…'+id.slice(-8) : id;
  return row.title?.trim() || '未命名 · '+short;
}

const fmt = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hour12:false});
export function SessionLocator({row,fileRef}: {row: IndexedSession; fileRef?:string|null}) {
  const label = useId();
  const time = row.updatedAt ? Date.parse(row.updatedAt) : NaN;
  const scope = row.provider==='claude'?'普通 Chat 的导出快照，云端内容可能已有变化。':
    row.provider==='antigravity'?'本机桌面会话索引。在反重力按 Ctrl+K（Mac：⌘K），用原标题搜索；重名时核对最近活动。':
    row.provider === 'grokbot' ? row.visibility === 'local-partial'
    ? '本机缓存片段；更早记录可能不全。' : '仅本机可见缓存，不能据此确认云端历史。'
    : row.archived ? '已归档的本机会话日志。' : '本机会话日志。';
  return <section className="session-locator" data-testid="session-locator" aria-labelledby={label}>
    <h4 id={label}>会话定位</h4>
    <dl>
      <div><dt>来源</dt><dd>{row.provider === 'dsh' ? 'DeepSeek Harness（DSH）' : PROVIDER_NAMES[row.provider]}</dd></div>
      <div><dt>标题</dt><dd>{sessionTitle(row)}</dd></div>
      <div><dt>{row.provider === 'grokbot' ? 'Bot ID' : '会话 ID'}</dt><dd><code data-testid="locator-id" dir="ltr">{row.nativeId}</code></dd></div>
      <div><dt>最近活动</dt><dd>{Number.isFinite(time) ? <time dateTime={row.updatedAt!}>{fmt.format(time)}</time> : '时间未知'}</dd></div>
      <div><dt>记录范围</dt><dd>{scope}{row.stale && ' 当前显示上次收录的定位。'}</dd></div>
    </dl>
    {fileRef && <details><summary>查看本地定位详情</summary><pre>{fileRef}</pre></details>}
  </section>;
}
