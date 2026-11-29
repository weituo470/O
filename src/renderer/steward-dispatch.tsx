import {useEffect,useRef,useState} from 'react';
import {PROVIDERS,PROVIDER_NAMES} from '../shared/desktop';
import type {DispatchCommand,DispatchState,DispatchTarget,FolderChoice} from '../shared/delegation';
import {ProviderLogo} from './provider-logo';
import './steward-dispatch.css';

export type DispatchDraft={target:DispatchTarget;text:string};
const phaseText={starting:'检查本机 Codex',running:'新会话已创建 · 执行中',finished:'本轮已完成',failed:'未确认完成',interrupted:'已中断 · 未重发'};
const localTime=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
export function StewardDispatch({draft,onClose}:{draft:DispatchDraft;onClose:()=>void}){
  const [state,setState]=useState<DispatchState|null>(null);
  const [target,setTarget]=useState(draft.target),[text,setText]=useState(draft.text);
  const [folder,setFolder]=useState<FolderChoice>(null),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
  const [problem,setProblem]=useState(false),box=useRef<HTMLTextAreaElement>(null),lock=useRef(false);
  useEffect(()=>{box.current?.focus();let live=true;
    const read=()=>{if(lock.current)return;void window.allDesktop?.dispatch({op:'list'}).then(v=>{if(live&&!lock.current&&v&&'receipts' in v)setState(v);},
      ()=>{if(live&&!lock.current)setProblem(true);});};
    read();const t=setInterval(read,1600);return()=>{live=false;clearInterval(t);};
  },[]);
  async function invoke(cmd:DispatchCommand){
    if(lock.current)return;
    lock.current=true;setBusy(true);setStatus('');setProblem(false);
    try{
      const v=await window.allDesktop!.dispatch(cmd);
      if(cmd.op==='choose-folder'){if(v&&'token' in v)setFolder(v);return;}
      if(!v||!('receipts' in v))throw Error('没有收到派单回执。');
      setState(v);
      if(cmd.op==='start'&&v.receipts[0]?.id!==state?.receipts[0]?.id){setText('');setFolder(null);}
      setStatus(v.notice??(v.continuation?(v.continuation.outcome==='requested'?'已请求打开，请在 Codex 核对原会话。':
        '暂时无法直接打开。可复制原会话 ID，在原工具查找；如未接入默认 Codex 来源，可先接入。'):''));
    }catch(e){setProblem(true);setStatus(e instanceof Error?e.message.replace(/^Error invoking remote method [\s\S]*?: (?:Error: )?/u,''):'未能完成操作。');}
    finally{setBusy(false);lock.current=false;}
  }
  const active=state?.receipts.some(r=>r.phase==='starting'||r.phase==='running');
  return <section className="dispatch-panel" aria-label="派任务" onKeyDown={e=>{if(e.key==='Escape'&&!busy){e.stopPropagation();onClose();}}}>
    <header><h2>派任务</h2><button type="button" onClick={onClose} disabled={busy}>返回对话</button></header>
    <form onSubmit={e=>{e.preventDefault();if(!text.trim()||!state||state.demo)return;
      if(target==='codex'&&folder)void invoke({op:'start',folderToken:folder.token,text});
      else if(target!=='codex')void invoke({op:'copy-draft',target,text});}}>
      <label>交给<select value={target} disabled={busy} onChange={e=>setTarget(e.target.value as DispatchTarget)}>
        {PROVIDERS.map(p=><option key={p} value={p}>{PROVIDER_NAMES[p]}</option>)}</select></label>
      <label>任务内容<textarea ref={box} value={text} maxLength={8000} rows={4} placeholder="写清想完成的事、限制和交付物" disabled={busy} onChange={e=>setText(e.target.value)}/></label>
      {target==='codex'&&<div className="dispatch-folder"><button type="button" disabled={busy||!state||state.demo||active}
        onClick={()=>void invoke({op:'choose-folder'})}>{folder?'更换项目目录':'选择项目目录'}</button>
        {folder&&<code title={folder.directory}>{folder.directory}</code>}</div>}
      <p>{state?.demo?'示例不会创建会话。':target==='codex'?'确认后在本机 Codex 开独立会话。本版使用只读沙箱，不自动改文件。':
        '这个工具暂不支持由 O 自动新建会话。可复制任务，到原工具新开会话并粘贴。'}</p>
      <button type="submit" className="dispatch-primary" disabled={!state||state.demo||busy||!text.trim()||(target==='codex'&&(!folder||active))}>
        {target==='codex'?'确认派给 Codex':'复制任务'}</button>
    </form>
    {status&&<p role={problem?'alert':'status'} className="dispatch-status">{status}</p>}
    {state&&state.receipts.length>0&&<div className="dispatch-history"><h3>最近派单</h3><ul>
      {state.receipts.map(r=><li key={r.id}><div className="dispatch-row"><ProviderLogo provider="codex" size={19}/><div>
        <strong>{r.title}</strong><small>{r.project} · {localTime.format(r.at)} · {phaseText[r.phase]}</small>
        {r.note&&<p>{r.note}</p>}</div></div>
        {r.threadId&&<div className="dispatch-folder"><button type="button" disabled={busy} onClick={()=>void invoke({op:'open',id:r.id})}>打开原会话</button>
          <button type="button" disabled={busy} onClick={()=>void invoke({op:'copy-id',id:r.id})}>复制会话 ID</button></div>}</li>)}
    </ul></div>}
  </section>;
}
