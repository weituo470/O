export type {DesktopTaskView as DesktopReceipt} from '../shared/desktop-task';
import type {DesktopTaskView as DesktopReceipt} from '../shared/desktop-task';
export type InlineTurn={key:string;anchor:number;text:string;app?:string;working?:boolean;question?:string;receipt?:DesktopReceipt;error?:string;answeredWith?:string};
const labels:Record<DesktopReceipt['state'],string>={done:'已完成',blocked:'操作受阻',confirm:'请确认',waiting:'等待核对',cancelled:'已取消'};
export function InlineAction({row,nickname,onStep}:{row:InlineTurn;nickname:string;onStep:(row:InlineTurn,op:'confirm'|'cancel'|'recheck')=>void}){
  const r=row.receipt;
  return <><article className="steward-message user"><header className="steward-message-byline"><h2>你</h2></header><p>{row.text}</p></article>
    <article className="steward-message assistant" data-action-message>
      <header className="steward-message-byline"><h2>{nickname}</h2></header>
      {row.question?<p>{row.question}</p>:<section className="steward-task-card" data-desktop-task data-state={row.error?'blocked':r?.state??'working'} aria-label="后台电脑任务">
        <header><span className="steward-task-title"><svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="2" y="3" width="16" height="11" rx="2"/><path d="M7 17h6m-3-3v3"/></svg>{(r?.app||row.app||'后台窗口').replace(/\.exe$/i,'')}</span>
          <span className="steward-task-state" role="status">{row.working?'处理中':row.error?'未核实':r?labels[r.state]:'未开始'}</span></header>
        <p>{row.error||r?.note||'正在检查目标窗口…'}</p>
        {(r?.state==='confirm'||r?.state==='waiting')&&!row.error&&<div className="steward-task-actions">
          {r.state==='confirm'?<button type="button" disabled={row.working} data-desktop-confirm onClick={()=>onStep(row,'confirm')}>{r.confirmation||'允许这次操作'}</button>
            :<button type="button" disabled={row.working} data-desktop-recheck onClick={()=>onStep(row,'recheck')}>重新核对</button>}
          <button type="button" disabled={row.working} data-desktop-cancel onClick={()=>onStep(row,'cancel')}>取消任务</button>
        </div>}
        {r?.state==='confirm'&&<small>也可以直接回复「确认」或「取消」。</small>}
        {row.answeredWith&&<small>你的回复：{row.answeredWith}</small>}
      </section>}
    </article></>;
}
