import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ContinuationAction as Action, ContinuationResult, IndexedSession } from '../shared/desktop';
import { SessionLocator } from './session-locator';

const reasonText: Record<ContinuationResult['reason'], string> = {
  desktop_requested: '系统已接收桌面打开请求。请在 Codex 桌面核对是否已进入原会话。',
  desktop_unavailable: '未能交给 Codex 桌面。没有自动打开终端，请选择一种后备方式。',
  terminal_requested: '终端已启动 Codex 进程。请在终端核对是否已进入原会话。',
  preview_only: '这是合成会话，不会启动 Codex。可复制示例定位，不会生成恢复命令。',
  missing_takeover: '入口不可用。请重新选择会话或检查事项的接手方。',
  inactive_account: '原来源已停用或已切换账户。请重新启用原来源。',
  stale_source: '会话已不在最新索引里，仅提供上次收录的定位。',
  missing_source: '原来源目录不可用，仅提供会话定位。',
  invalid_location: '原工作目录不可用，仅提供会话定位。',
  invalid_thread_id: '没有有效的续聊 ID，仅提供会话定位。',
  codex_unavailable: '未找到可启动的 Codex。可复制恢复命令，在已安装 Codex 的 PowerShell 中运行。',
  terminal_unavailable: '未找到 Windows Terminal。可复制恢复命令，在 PowerShell 中运行。',
  launch_failed: '系统未能启动应用。可以手动重试，或复制恢复命令。',
  grok_reference: '已显示本机缓存定位；没有打开这个 Bot，也未跳转到具体对话。',
  dsh_reference: '已显示本机会话定位；没有打开 DeepSeek Harness。',
  desktop_reference: '已显示会话定位，没有自动切换应用。',
  claude_web_requested: '已请求在浏览器打开这条 Claude 聊天。若需登录，请选择原账户。',
  grok_bot_requested: '已请求定位到这个 Grok Bot。仅定位 Bot，不是跳到某条对话或消息；请自行核对。',
  grok_bot_unavailable: '未能确认此 Bot 的打开请求。可使用下方定位信息核对，不会自动重试。',
  dsh_session_requested: '已向 DSH 发出请求，但没有收到目标会话的确认。未重复启动，请在 DSH 核对。',
  dsh_selected: 'DSH 已选中原会话，返回的会话 ID 与所选目标一致。',
  dsh_bridge_needed: '首次使用请允许 O 启用本地跳转扩展。只需一次，不用绑定每条会话。',
  dsh_bridge_not_ready: '扩展已安装，但没有找到可确认的 DSH 跳转控件。请先从托盘显示 DSH 主窗口，再点这条会话；不必重装扩展。',
  dsh_target_unverified: 'O 找到了索引记录，但没能把它核对到唯一的 DSH 原会话文件。没有切换会话；请刷新会话目录后再试。',
  dsh_session_unavailable: '未打开原会话。当前 DSH 只支持直接打开默认来源中的普通会话；可查看下方记录信息。',
  dsh_file_selected_requested: '已请求资源管理器选中日志文件；此操作不切换 DSH 对话。',
  manual_command: '请在 PowerShell 中运行恢复命令。',
};
const referenceOnly = new Set<ContinuationResult['reason']>([
  'missing_source', 'invalid_location', 'invalid_thread_id', 'stale_source', 'grok_reference', 'dsh_reference',
]);
type ButtonProps = { label: string; busy: boolean; disabled: boolean; click: () => void };
type ControlProps = {
  session: IndexedSession; fixture?: boolean; disabled?: boolean;
  run: (action: Action) => Promise<ContinuationResult>; renderPrimary: (props:ButtonProps) => ReactNode;
  variant: 'flow' | 'hand' | 'item'; compact?: boolean;
};

function SourceContinuation({ session, fixture = false, disabled = false, compact, run, renderPrimary, variant }: ControlProps) {
  const lock = useRef(false);
  const [pending, setPending] = useState<'open'|'copy'|'copy-title'|'reveal'|'setup'|null>(null);
  const [setup,setSetup]=useState(false), [reveal,setReveal]=useState(false);
  const [view, setView] = useState(false);
  const [fileRef,setFileRef] = useState<string|null>(null);
  const [note, setNote] = useState('');
  // Keep the last confirmed native open separate from later copy/log actions.
  // A receipt is historical, not a live assertion about the DSH window.
  const [confirmed,setConfirmed] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const grok = session.provider === 'grokbot';
  const label = fixture ? '预览会话定位' : session.stale ? '查看上次定位' : session.provider==='claude'?'在网页打开 Claude 会话':
    session.provider==='antigravity'?'手动定位到反重力（不能一键直跳）':grok ? '定位这个 Bot' : '在 DSH 打开原会话';
  const openHelp = fixture ? '演示不会打开真实应用。'
    : session.stale ? '记录不在最新索引内，仅可查看上次定位。'
    : session.provider==='antigravity'?'显示原标题和 ID，不会新建会话。'
    : session.provider==='claude'?'打开 Claude 网页上的原对话，不会新建聊天。'
    : grok ? '若能定位，仅打开对应的 Bot，不是其中的一条消息。'
    : '按会话 ID 打开默认 DSH 中的原对话，不会新建对话或自动打开日志。';
  async function enableBridge(){
    if(lock.current || disabled || fixture || grok)return;
    lock.current=true;setPending('setup');
    try{const r=await window.allDesktop!.sourcePermissions({op:'dsh-bridge',mode:'Install'});
      setNote(r.bridgeNote??'未收到启用回执。');}
    catch{setNote('无法启用 DSH 跳转，可先定位原文件。');}
    finally{lock.current=false;setPending(null);}
  }
  async function request(action:'open'|'copy'|'copy-title'|'reveal') {
    if (lock.current || disabled) return;
    lock.current=true; setPending(action); setNote('');if(action==='open')setConfirmed(false);
    try {
      const r=await run(action);  // never copy, open a new chat or launch another app as fallback
      const denied = r.reason === 'inactive_account' || r.reason === 'missing_takeover' || (r.outcome==='unavailable' && !r.fallback);
      setUnavailable(denied); setView(!denied);
      if(action==='open' || denied){setSetup(!denied && r.reason==='dsh_bridge_needed');setReveal(!denied && r.canRevealDsh===true);
        setConfirmed(!denied && r.outcome==='selected' && r.reason==='dsh_selected');}
      setFileRef(!denied && !fixture && session.provider==='dsh' && r.fallbackKind==='reference' && r.fallback?.includes('\n') ? r.fallback : null);
      if(action==='copy-title' && r.fallback)setNote('已复制原标题。在反重力的会话搜索框粘贴即可查找；没有自动跳转。');
      else if (action==='copy' && r.fallback) setNote(r.reason==='manual_command' ? '已复制恢复命令；请在 PowerShell 中运行。' : '已复制会话定位，未打开来源应用。');
      else if(action==='open' && session.provider==='antigravity' && r.reason==='desktop_reference')setNote('目前不能一键切回反重力桌面的原会话。可用下方原标题在反重力中查找。');
      else if (r.reason==='preview_only') setNote('这是示例定位，没有启动真实应用。');
      else if(action==='reveal' && r.reason==='dsh_reference')setNote('未收到资源管理器的选中回执，可在下方核对日志路径。');
      else if(r.reason!=='dsh_selected')setNote(reasonText[r.reason]);
    } catch {
      // Do not expose an older card after validation failed (the source may have been revoked).
      setView(false); setUnavailable(true);setReveal(false);setSetup(false);setConfirmed(false);
      setNote(action==='copy' ? '复制失败，请刷新来源后再试。' : '没有收到系统回执。请先核对来源状态，避免重复启动。');
    } finally { lock.current=false; setPending(null); }
  }
  const loading = pending==='copy' || pending==='copy-title' ? '正在复制…' : pending==='setup'?'正在检查扩展设置…':pending==='reveal'?'正在定位日志…':'正在定位…';
  return <div className="resume-controls" aria-busy={!!pending}>
    {renderPrimary({label:pending==='open' ? loading : label,disabled:disabled || !!pending,busy:!!pending,click:() => void request('open')})}
    {!compact && <p className={variant==='flow'?'flow-action-note':'results-note'}>{openHelp}</p>}
    {confirmed && <div className="continuation" role="status" data-testid="dsh-native-receipt">上次打开回执：{reasonText.dsh_selected}</div>}
    {(pending || note) && <div className="continuation" role="status">{pending ? loading : note}</div>}
    {view && !unavailable && <>{setup && <button type="button" disabled={disabled || !!pending} onClick={()=>void enableBridge()}>启用 DSH 一键跳转</button>}
      <SessionLocator row={session} fileRef={fileRef}/>
      {session.provider==='antigravity' && !session.stale && session.title?.trim() && <button className="flow-secondary" type="button" data-testid={variant+'-copy-title'} disabled={disabled||!!pending}
        onClick={()=>void request('copy-title')}>复制搜索标题</button>}
      {reveal && <button type="button" className="flow-secondary" data-testid={variant+'-reveal-log'} disabled={disabled || !!pending} onClick={()=>void request('reveal')}>在资源管理器中查看日志</button>}
      <button className="flow-secondary" type="button" data-testid={variant+'-copy'} disabled={disabled || !!pending}
        onClick={() => void request('copy')}>{pending==='copy'?loading:'复制会话定位'}</button></>}
  </div>;
}

/** No renderer-created commands/URLs. Every click asks main about the exact
 * same target again. Never follow a receipt by automatically opening a second app. */
export function ContinuationControl(props: ControlProps) {
  return props.session.provider === 'codex' ? <CodexContinuation {...props}/> : <SourceContinuation {...props}/>;
}
function CodexContinuation({ session, fixture = false, disabled = false,
  run, renderPrimary, variant, compact = false }: ControlProps) {
  const { provider, stale } = session;
  const lock = useRef(false);
  const [pending, setPending] = useState<Action | null>(null);
  const [reply, setReply] = useState<ContinuationResult | null>(null);
  const [lastRoute, setLastRoute] = useState<'desktop'|'terminal'|null>(null);
  const [desktopRefFallback, setDesktopRefFallback] = useState(false);
  const [note, setNote] = useState('');
  const [attempted, setAttempted] = useState(false);
  // A native link can work without the old cwd; only CLI continuation needs it.
  const refOnly = stale || provider !== 'codex' || (!!reply && referenceOnly.has(reply.reason)
    && !(lastRoute === 'desktop' && reply.reason === 'invalid_location'));
  const demo = fixture || reply?.reason === 'preview_only';
  const unavailable = reply?.outcome === 'unavailable';
  const busy = !!pending;
  const primaryAction: Action = refOnly ? 'copy' : 'open';
  const label = refOnly ? '复制会话定位' : demo ? '预览会话定位'
    : lastRoute === 'desktop' ? '在 Codex 桌面打开' : '在 Codex 继续';
  const help = demo ? '仅示例，不启动真实应用。'
    : refOnly ? stale ? '上次收录的入口，仅提供定位。' : '仅复制定位，不会打开或新建会话。'
    : '默认来源在 Codex 桌面打开；其他数据目录使用终端。';
  const canOfferFallback = attempted && (reply || (note && !busy)) && !disabled && !unavailable && !refOnly && !demo && !desktopRefFallback;
  const pendingText = pending === 'terminal' ? '正在请求终端…' : pending === 'copy' ? '正在复制…' : demo ? '正在预览…' : '正在请求打开…';

  async function act(action:Action) {
    if (disabled || lock.current) return;
    lock.current = true;
    setPending(action); setNote('');
    if (action !== 'copy') setAttempted(true);
    try {
      const r = await run(action);
      setReply(r);
      const desktop = r.reason === 'desktop_requested' || r.reason === 'desktop_unavailable';
      if (desktop) { setLastRoute('desktop'); setDesktopRefFallback(r.fallbackKind === 'reference'); }
      else if (r.reason === 'invalid_location' && lastRoute === 'desktop') setDesktopRefFallback(true);
      else if (action === 'open' && r.reason === 'terminal_requested') { setLastRoute('terminal'); setDesktopRefFallback(false); }
      const message = r.reason === 'desktop_requested' && r.desktopForeground !== undefined
        ? r.desktopForeground ? 'Codex 桌面已在前台，请核对是否是所选原会话。'
          : 'Windows 已受理，但未检测到 Codex 切到前台。可重试桌面入口，或使用下方后备方式。'
        : action === 'copy' && r.fallback ? (r.reason === 'manual_command'
        ? '已复制恢复命令。请粘贴到 PowerShell 运行。' : '已复制会话定位。'+reasonText[r.reason]) : reasonText[r.reason];
      setNote(desktop && r.fallbackKind === 'reference' ? message+' 原工作目录不可用，后备方式仅可复制定位。' : message);
    } catch {
      setNote(action === 'copy' ? '未能复制，请重试。' :
        '没有收到系统回执。请先检查原工具，再手动选择后备方式，以免重复打开。');
    } finally { lock.current = false; setPending(null); }
  }
  return <div className="resume-controls" aria-busy={busy}>
    {renderPrimary({ label:busy && pending === primaryAction ? pendingText : label, busy, disabled:disabled || busy, click:() => void act(primaryAction) })}
    {!compact && <p className={variant === 'flow' ? 'flow-action-note' : 'results-note'}>{help}</p>}
    {(note || pending) && <div className="continuation" role="status" aria-live="polite">{busy ? pendingText : note}</div>}
    {canOfferFallback && <div className="actions" aria-label="其他续接方式">
      <button type="button" className="flow-secondary" disabled={busy} data-testid={variant+'-terminal'}
        onClick={() => void act('terminal')}>{pending === 'terminal' ? pendingText : '改用终端继续'}</button>
      <button type="button" className="flow-secondary" disabled={busy} data-testid={variant+'-copy'}
        onClick={() => void act('copy')}>{pending === 'copy' ? pendingText : '复制恢复命令'}</button>
    </div>}
    {!refOnly && !unavailable && (desktopRefFallback || (demo && reply?.fallback)) && <button type="button" className="flow-secondary" disabled={busy || disabled}
      data-testid={variant+'-copy'} onClick={() => void act('copy')}>复制会话定位</button>}
  </div>;
}
