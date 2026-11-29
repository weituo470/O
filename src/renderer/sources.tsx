import { useEffect, useState } from 'react';
import type { Provider, SourceCommand, SourcePermissionsResult } from '../shared/desktop';
import {PROVIDERS,PROVIDER_NAMES} from '../shared/desktop';

export const sourceNames = PROVIDER_NAMES;
const scope: Record<Provider, string> = {
  codex: '选择 Codex 数据根。仅识别 sessions、archived_sessions 下的会话日志及 session_index.jsonl 标题索引，不读取登录凭据。',
  dsh: '选择 DeepSeek Harness 数据根。仅读取 sessions 下识别出的普通或压缩会话日志。',
  grokbot: '选择 Grok Bot 桌面应用数据根。仅识别当前账户、本机缓存的会话副本；云端完整性未知。',
  antigravity:'选择 Antigravity App 的本机数据根（含 conversation_summaries.db）。仅读取标题、时间和会话 ID，不读聊天正文。',
  claude:'Claude 桌面版 → 设置 → 隐私 → 导出数据。解压后选择含 conversations.json 的目录。只建立普通 Chat 的会话索引，不含 Code 或 Cowork；需要时用新导出更新。',
};

export function SourcePermissions({ onChange }: { onChange: () => void }) {
  const bridge = window.allDesktop!;
  const [state, setState] = useState<SourcePermissionsResult>({ enabled: [], draft: null });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => {
    let active = true;
    void bridge.sourcePermissions({ op: 'list' }).then((next) => { if (active) setState(next); },
      () => { if (active) setNote('无法读取来源权限，请切回此页面重试。'); });
    return () => { active = false; };
  }, [bridge]);

  async function run(command: SourceCommand) {
    setBusy(true); setNote('');
    try {
      const next=await bridge.sourcePermissions(command);setState(next);
      if(command.op==='dsh-bridge')setNote(next.bridgeNote??'未收到扩展设置回执。');
      if(command.op==='set-tray-refresh')setNote(next.trayRefresh?'已开启：窗口隐藏或最小化时也会定时刷新已授权目录。':'已关闭托盘定时刷新。');
      if (command.op === 'enable') { setNote('已授权，正在本机扫描。'); onChange(); }
      if (command.op === 'disable') { setNote('已停止扫描该来源，并从会话目录隐藏旧索引。'); onChange(); }
    } catch {
      setState((value) => ({ ...value, draft: null }));
      setNote(command.op==='set-tray-refresh'?'未能保存托盘刷新设置，请重试。':'未能更改权限。请重新选择现有的本机数据根目录；不能选择整个磁盘、网络目录或目录链接。');
    } finally { setBusy(false); }
  }

  return <details className="source-permissions" open>
    <summary>管理来源权限</summary>
    <p>默认不读取任何来源。选择目录后还要单独确认；已授权目录在下次启动时继续有效。</p>
    <p className="results-note">本机只读，不上传。解析时读取指定日志以提取标题、时间、会话 ID 和必要定位字段，不保存聊天正文。</p>
    <p className="results-note">停用会停止后续扫描并隐藏旧索引，不删除来源或已有事项。需要从 O 移除已保存入口，请用遗忘审批。</p>
    <section className="permission-row" aria-label="托盘刷新设置">
      <label><input type="checkbox" checked={state.trayRefresh===true} disabled={busy||!!state.draft||state.trayRefresh===undefined}
        onChange={e=>void run({op:'set-tray-refresh',enabled:e.target.checked})}/> 在托盘中也刷新已授权的会话目录</label>
      <p className="results-note">默认关闭。打开后，O 隐藏或最小化时仍每分钟检查已授权目录，不新增来源、调用模型或开启自启动。完全退出后不会扫描；下次打开重新检查当前可读记录，不能还原期间已消失的内容。</p>
    </section>
    {note && <p className="feedback" role="status">{note}</p>}
    {PROVIDERS.map((provider) => {
      const enabled = state.enabled.find((entry) => entry.provider === provider);
      const draft = state.draft?.provider === provider ? state.draft : null;
      return <section className="permission-row" key={provider} aria-label={sourceNames[provider] + ' 来源权限'}>
        <div className="section-heading"><strong>{sourceNames[provider]}</strong>
          <span className="local">{enabled ? '已授权' : '未授权'}</span></div>
        <p className="results-note">{scope[provider]}</p>
        {enabled && <p className="source-path">{enabled.directory}</p>}
        <div className="actions">
          <button className="quiet" disabled={busy} onClick={() => void run({ op: 'pick', provider })}>
            {enabled ? '更换目录' : provider==='claude'?'选择导出目录':'选择目录'}</button>
          {enabled && <button className="quiet" disabled={busy} onClick={() => void run({ op: 'disable', provider })}>停用此来源</button>}
        </div>
        {provider==='dsh' && <details><summary>DSH 原会话跳转扩展</summary>
          <p>仅适用于本机默认 DSH 桌面来源。安装和移除都会再请你确认，不更改聊天。</p>
          {enabled && <button className="quiet" disabled={busy} onClick={()=>void run({op:'dsh-bridge',mode:'Install'})}>启用一键跳转</button>}
          <button className="quiet" disabled={busy} onClick={()=>void run({op:'dsh-bridge',mode:'Remove'})}>移除扩展</button>
        </details>}
        {draft && <div className="continuation">
          <strong>待确认：{sourceNames[provider]}</strong>
          <p className="source-path">{draft.directory}</p>
          <p>现在尚未扫描。确认后只读取上文说明的文件。</p>
          <div className="actions">
            <button className="quiet" disabled={busy} onClick={() => void run({ op: 'cancel', provider })}>取消</button>
            <button disabled={busy} onClick={() => void run({ op: 'enable', provider, token: draft.token })}>确认并只读扫描</button>
          </div>
        </div>}
      </section>;
    })}
  </details>;
}
