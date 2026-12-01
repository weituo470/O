import {useEffect,useRef,useState} from 'react';
import {PROVIDER_NAMES} from '../shared/desktop';
import type {OpenLoopCommand,OpenLoopRow,OpenLoopSource,OpenLoopState} from '../shared/open-loops';
import './steward-open-loops.css';

const providerName=(key:string)=>Object.hasOwn(PROVIDER_NAMES,key)?PROVIDER_NAMES[key as keyof typeof PROVIDER_NAMES]:key;
const displayTime=(at:string|null)=>at&&Number.isFinite(Date.parse(at))?new Intl.DateTimeFormat('zh-CN',
  {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(at)):'时间未记录';
function coverage(s:OpenLoopSource){
  if(!s.supported)return '不支持正文核对';
  if(!s.authorized)return '尚未授权核对';
  const {tail=0,excluded=0,unavailable=0}=s;
  const limited=Math.max(0,s.partial-tail-excluded-unavailable);
  const breakdown:[string,number][]=[['完整核对',s.checked],['仅核对末段',tail],['主动排除',excluded],
    ['证据不足',limited],['不可读取',unavailable],['尚待检查',s.pending]];
  return '共 '+s.total+' 段 · '+breakdown.filter(([,n],i)=>i===0||n>0).map(([k,n])=>k+' '+n).join(' · ');
}

/** A local review surface: opening it, reading a row, and locating its original never resolve the task. */
export function StewardOpenLoops({visible,onClose,onCount}:{visible:boolean;onClose:()=>void;onCount:(n:number)=>void}){
  const [state,setState]=useState<OpenLoopState|null>(null),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[receipt,setReceipt]=useState(''),[limit,setLimit]=useState(30);
  const [pauseReview,setPauseReview]=useState(false);
  const version=useRef(0),actionLock=useRef(false),heading=useRef<HTMLHeadingElement>(null);
  async function fetchState(command:OpenLoopCommand){
    if(actionLock.current)return;
    const action=command.op!=='status',v=++version.current;
    if(action){actionLock.current=true;setBusy(true);setReceipt('');}
    try{
      const next=await window.allDesktop!.openLoops(command);
      if(v!==version.current)return;
      setState(next);setError('');onCount(next.enabled?next.total:0);
      if(action){setReceipt(next.message);setPauseReview(false);}
      if(command.op==='review'&&!next.rows.some(r=>r.id===command.id))
        requestAnimationFrame(()=>heading.current?.focus({preventScroll:true}));
    }catch(e){
      if(v===version.current)setError(e instanceof Error?e.message:'读取失败，请重试。');
    }finally{if(action){actionLock.current=false;setBusy(false);}}
  }
  useEffect(()=>{
    if(!visible)return;
    heading.current?.focus({preventScroll:true});
    void fetchState({op:'status'});
    return ()=>{version.current++;};
  },[visible]);
  useEffect(()=>{
    if(!visible||!state?.enabled)return;
    const interval=setInterval(()=>{if(document.visibilityState==='visible'&&!actionLock.current)void fetchState({op:'status'});},4000);
    return ()=>clearInterval(interval);
  },[state?.enabled,visible]);
  useEffect(()=>{if(!receipt)return;const t=setTimeout(()=>setReceipt(''),6500);return ()=>clearTimeout(t);},[receipt]);
  const sources=state?.sources??[],rows=state?.rows??[],checked=sources.reduce((n,s)=>n+s.checked,0);
  const tails=sources.reduce((n,s)=>n+(s.tail??0),0);
  const usable=sources.filter(s=>s.supported&&s.authorized);
  function entry(row:OpenLoopRow){
    const verify=row.kind==='verify';
    return <article key={row.id} className="ol-entry" data-loop-id={row.id} aria-label={row.title}>
      <div className="ol-meta"><span className={'ol-kind '+(verify?'ol-verify':'ol-stalled')}>{verify?'待你验证':'可能中断'}</span>
        <span>{providerName(row.provider)}</span>{row.extent==='tail'&&<span className="ol-tail" title="只依据能验证的最后几轮，不代表已读完整会话">仅核对可信末段</span>}
        <time dateTime={row.at??undefined}>{displayTime(row.at)}</time></div>
      <h3>{row.title||'未命名会话'}</h3><p>{row.label}</p>
      <div className="ol-row-actions"><button type="button" data-loop-action="locate" disabled={busy} onClick={()=>void fetchState({op:'locate',id:row.id})}>回到原会话 <span aria-hidden="true">↗</span></button>
        <button type="button" data-loop-action="done" disabled={busy} onClick={()=>void fetchState({op:'review',id:row.id,decision:'done'})}>{verify?'已验证':'已处理'}</button>
        <button type="button" data-loop-action="dismiss" disabled={busy} onClick={()=>void fetchState({op:'review',id:row.id,decision:'dismissed'})}>忽略</button></div>
    </article>;
  }
  return <section className="open-loops" aria-label="未完成" onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();onClose();}}}>
    <div className="ol-inner"><div className="ol-nav"><button type="button" onClick={onClose}>← 返回对话</button><span>本机观察</span></div>
      <h2 tabIndex={-1} ref={heading}>未完成</h2>
      <p className="ol-caption">找回已经动手、还没收尾的事。</p>
      {error&&<div className="ol-error" role="alert">{error} <button disabled={busy} onClick={()=>void fetchState({op:'status'})}>重试</button></div>}
      {!state&&!error&&<p role="status">正在读取本机记录…</p>}
      {state&&<>
        {!state.enabled?<div className="ol-opt-in"><strong>开启本机监测</strong>
          <p>开启后，总管会在本机读取当前已接入的 Codex、DSH 会话正文，核对是否已有交付、是否等你验证。不会发给模型，也不会代你验收。</p>
          <p>只把清单写入桌面「未完成」文件夹的专属索引，不写入聊天正文，不改其他文件。</p>
          <button type="button" className="ol-primary" disabled={busy} onClick={()=>void fetchState({op:'enable'})}>开启监测</button></div>:
          <div className="ol-monitor"><span><i aria-hidden="true"/>{state.running?'正在检查会话':'监测已开启'}</span>
            <button type="button" disabled={busy||state.running} onClick={()=>void fetchState({op:'refresh'})}>立即检查</button>
            <button type="button" disabled={busy} onClick={()=>setPauseReview(true)}>暂停监测</button></div>}
        {state.enabled&&pauseReview&&<div className="ol-opt-in" role="group" aria-label="确认暂停">
          <strong>要暂停并清除记录吗？</strong><p>O 会清除这项监测的候选和处理记录，并尝试清空自己的桌面索引。原会话不会改变。</p>
          <button type="button" disabled={busy} onClick={()=>void fetchState({op:'pause'})}>暂停并清除</button>{' '}
          <button type="button" disabled={busy} onClick={()=>setPauseReview(false)}>继续监测</button></div>}
        <p className="ol-receipt" role="status">{receipt||state.message}</p>
        <details className="ol-coverage"><summary>监测范围 <span>{usable.length} 个可检查来源 · 完整核对 {checked} 段{tails>0?' · 仅末段 '+tails+' 段':''}</span></summary>
          <p>完整核对与仅看可信末段分开统计。排除的会话不参与判断；未授权、未读或证据不足，不代表没有未完成事项。</p>
          {sources.length?<ul>{sources.map((s,i)=><li key={s.provider+':'+i}><strong>{providerName(s.provider)}</strong>{' '}
            <span>{coverage(s)}</span></li>)}</ul>:<p>尚未接入来源。</p>}
          {state.enabled&&sources.some(s=>s.supported&&!s.authorized)&&<button disabled={busy} onClick={()=>void fetchState({op:'enable'})}>允许核对当前新增的 Codex / DSH 来源</button>}</details>
        <div className="ol-list-head"><h3>待跟进 <b>{state.total}</b></h3>
          <span>{state.enabled?'由你确认是否收尾':'监测未开启'}</span></div>
        {rows.length>0?<div className="ol-list">{rows.slice(0,limit).map(entry)}
          {limit<rows.length&&<button type="button" className="ol-more" onClick={()=>setLimit(n=>n+30)}>再显示 {Math.min(30,rows.length-limit)} 条</button>}</div>:
          <p className="ol-empty">{state.running?'正在核对已授权的会话。':!state.enabled?'开启后，有依据的候选会出现在这里。':!usable.length?'暂无可核对正文的已授权来源。':!checked&&!tails?'当前还没有可据以判断的会话。可在「监测范围」查看原因。':'在已核对的范围里，暂未发现有依据的未完成事项。'}</p>}
        <div className="ol-folder"><strong>桌面清单</strong><div title={state.folder}>桌面 / 未完成 / O-未闭环索引.md</div></div>
      </>}
    </div>
  </section>;
}
