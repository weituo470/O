import {useEffect,useId,useRef,useState} from 'react';
import type {FormEvent} from 'react';
import {TIMELINE_VALUE_MAX,timelineSourceScope,type ProjectTimelineView,type ProjectTimelineClaim as Claim,type TimelineCommand,type TimelineFacet} from '../shared/project-timeline';
import './project-timeline.css';

const formatDate=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'short',day:'numeric'});
function date(t:number|null){return t!==null&&Number.isFinite(t)&&!Number.isNaN(new Date(t).getTime())?formatDate.format(t):null;}
function isoLocalDay(){const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');}
type Perform=(cmd:TimelineCommand)=>Promise<string|undefined>;
type Editor={claim?:Claim;facet:TimelineFacet;mode:'correct'|'transition'|'reject'|'declare'};

function SourceNote({claim,locate,disabled}:{claim:Claim;locate:()=>void;disabled:boolean}){
  const e=claim.evidence,at=date(claim.effectiveAt),recorded=date(claim.recordedAt);
  return <details className="timeline-evidence">
    <summary aria-label={'查看依据：'+claim.value}>查看依据</summary>
    <div className="timeline-source">
      <strong>{e.label||({user:'你在 O 中的说明',workspace:'本机项目记录',session:'已授权会话'}[e.kind])}</strong>
      {e.quote&&<blockquote>{e.quote}</blockquote>}
      <small>{at?(e.kind==='session'?'据此日的发言：':e.kind==='workspace'?'据此日的记录：':'适用日期：')+at:'适用日期未注明'}{recorded?' · 记入 O：'+recorded:''}</small>
      {e.kind==='session'&&<button className="timeline-locate" type="button" disabled={disabled} onClick={locate}>定位原会话</button>}
      {e.anchor&&<details className="timeline-anchor"><summary>技术定位编号</summary><code>{e.anchor}</code></details>}
    </div>
  </details>;
}

export function ProjectTimelineCard({view,messageId,disabled,perform,onSettings}:{view:ProjectTimelineView;messageId:number;
  disabled:boolean;perform:Perform;onSettings:()=>void}){
  const prefix=useId(),locked=useRef(false),[working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [exporting,setExporting]=useState(false),[exportResult,setExportResult]=useState<{message:string;failed:boolean}|null>(null);
  const [edit,setEdit]=useState<Editor|null>(null),[value,setValue]=useState(''),[effective,setEffective]=useState('');
  const input=useRef<HTMLInputElement>(null),trigger=useRef<HTMLElement|null>(null),card=useRef<HTMLElement>(null);
  const busy=disabled||working;
  // Another window can resolve a candidate while this editor is open. Never submit a draft against a replaced claim.
  useEffect(()=>{
    if(!edit||locked.current)return;
    const ids=[view.owner,view.progress,...view.previousOwners,...view.candidates,...view.conflicts,...(view.undated??[])];
    const stale=edit.claim?!ids.some(c=>c?.id===edit.claim!.id&&c.value===edit.claim!.value&&c.state===edit.claim!.state)
      :edit.mode==='declare'&&Boolean(edit.facet==='owner'?view.owner:view.progress);
    if(stale){setEdit(null);setError('记录已在别处更新。请核对最新结论后再修改。');}
  },[view,edit]);
  function focusBack(){requestAnimationFrame(()=>{const el=trigger.current;if(el?.isConnected)el.focus({preventScroll:true});else card.current?.focus({preventScroll:true});});}
  function start(next:Editor,target:HTMLElement){trigger.current=target;setError('');setNotice('');setEffective('');
    setEdit(next);setValue(next.mode==='correct'?next.claim?.value??'':'');
    requestAnimationFrame(()=>{input.current?.focus({preventScroll:true});input.current?.select();});}
  function cancel(){setEdit(null);setError('');focusBack();}
  async function exportCard(){
    if(locked.current||busy||edit)return;
    locked.current=true;setExporting(true);setWorking(true);setExportResult(null);
    try{
      const message=await perform({op:'timeline-export',messageId});
      if(!message)throw Error('没有收到本地保存回执，请检查导出目录后再试。');
      setExportResult({message,failed:false});
    }catch(e){setExportResult({message:e instanceof Error?e.message:'没有确认长图已保存，请重试。',failed:true});}
    finally{setExporting(false);setWorking(false);locked.current=false;}
  }
  async function commit(cmd:TimelineCommand,success:string){
    if(locked.current||busy)return;locked.current=true;setWorking(true);setError('');setNotice('');
    try{const result=await perform(cmd);setEdit(null);setNotice(result||success);if(edit)focusBack();}
    catch(e){setError(e instanceof Error?e.message:'没有确认保存成功，请重试。');}
    finally{locked.current=false;setWorking(false);}
  }
  function save(e:FormEvent){
    e.preventDefault();if(!edit||busy)return;
    if(edit.mode==='declare')return void commit({op:'timeline-declare',messageId,facet:edit.facet,value:value.trim()},'已记入你的说明。');
    if(!edit.claim)return;
    const ids={messageId,claimId:edit.claim.id},v=value.trim();
    if(edit.mode==='reject')return void commit({op:'timeline-edit',...ids,action:'reject'},'已撤回；这条记录不再作为结论。');
    const when=effective?new Date(effective+'T00:00:00').getTime():undefined;
    if(when!==undefined&&(!Number.isFinite(when)||when>Date.now())){setError('请选择今天或更早的实际日期。');return;}
    if(edit.mode==='correct')return void commit({op:'timeline-edit',...ids,action:'correct',value:v,...(when===undefined?{}:{effectiveAt:when})},'已纠正；旧说法不再作为结论。');
    void commit({op:'timeline-edit',...ids,action:'transition',value:v,...(when===undefined?{}:{effectiveAt:when})},
      edit.facet==='owner'?'已记录交接，原负责人保留在历史中。':'已记入新进展。');
  }
  function form(){
    if(!edit)return null;
    const name=edit.facet==='owner'?'负责人':'进展';
    const canTransfer=edit.claim!==undefined&&edit.claim.id===(edit.facet==='owner'?view.owner?.id:view.progress?.id)&&edit.claim.state==='accepted';
    return <form className="timeline-editor" aria-label="订正项目记忆" onSubmit={save} onKeyDown={e=>{
      if(e.key==='Escape'&&!e.nativeEvent.isComposing&&!working){e.preventDefault();e.stopPropagation();cancel();}
    }}>
      {edit.claim&&<fieldset disabled={busy}><legend>这条记录怎么改？</legend>
        {(['correct',...(canTransfer?['transition' as const]:[]),'reject'] as const).map(mode=><label key={mode}>
          <input type="radio" name={prefix+'-mode'} checked={mode===edit.mode} onChange={()=>{
            setEdit({...edit,mode});setValue(mode==='correct'?edit.claim!.value:'');setEffective('');setError('');
          }}/>{{correct:'原记录有误',transition:edit.facet==='owner'?'发生了交接':'有了新进展',reject:'撤回这条'}[mode]}</label>)}
      </fieldset>}
      {edit.mode==='reject'?<p className="timeline-hint">不再用这条记录回答问题。原始会话不会被修改。</p>:<>
        <label className="timeline-field">{edit.mode==='transition'?(edit.facet==='owner'?'新的负责人':'新的进展'):edit.mode==='declare'?'补充'+name:'正确的'+name}
        <input ref={input} required maxLength={TIMELINE_VALUE_MAX} value={value} disabled={busy}
          onChange={e=>setValue(e.target.value)} placeholder={edit.facet==='progress'?'写下已完成或仍在进行的具体工作':'人名、工具或会话名称'}/></label>
        {edit.mode==='transition'&&<label className="timeline-field">{edit.facet==='owner'?'交接':'进展变更'}日期（不填按现在）
          <input type="date" value={effective} max={isoLocalDay()} disabled={busy} onChange={e=>setEffective(e.target.value)}/></label>}
        {edit.mode==='correct'&&edit.claim?.effectiveAt===null&&<label className="timeline-field">已知适用日期（可留空）
          <input type="date" value={effective} max={isoLocalDay()} disabled={busy} onChange={e=>setEffective(e.target.value)}/></label>}
        <p className="timeline-hint">{edit.mode==='transition'?(edit.facet==='owner'?'原负责人会列入历史。':'此前进展保留，新记录作为最新进展。'):edit.mode==='correct'?'替换错误结论，不会把错误记录写成真实变更。':'按你的说明记入本机，不修改原始会话。'}</p>
      </>}
      <div className="timeline-edit-actions"><button type="submit" className="timeline-primary" disabled={busy||(edit.mode!=='reject'&&
        (!value.trim()||value.trim()===edit.claim?.value&&!(edit.mode==='correct'&&edit.claim?.effectiveAt===null&&effective)))}>{working?'正在保存…':edit.mode==='reject'?'确认撤回':edit.mode==='transition'?(edit.facet==='owner'?'记录交接':'记入新进展'):'保存'}</button>
        <button type="button" disabled={working} onClick={cancel}>取消</button></div>
    </form>;
  }
  function fact(c:Claim,canConfirm:boolean=false){
    return <div className="timeline-fact" key={c.id} data-claim={c.id}>
      <p className="timeline-value">{c.value}</p>
      <div className="timeline-fact-tools"><SourceNote claim={c} disabled={busy||!!edit}
        locate={()=>void commit({op:'timeline-locate',messageId,claimId:c.id},'已请求定位，请核对来源工具中的原会话。')}/>
        {canConfirm&&<button type="button" disabled={busy||!!edit} onClick={()=>void commit({op:'timeline-edit',messageId,claimId:c.id,action:'confirm'},'已确认这条记录。')}>确认属实</button>}
        <button type="button" className="timeline-correct" disabled={busy||!!edit} onClick={e=>start({facet:c.facet,claim:c,mode:'correct'},e.currentTarget)}>纠错</button>
      </div>
      {edit?.claim?.id===c.id&&form()}
    </div>;
  }
  const conflicts=new Set(view.conflicts.map(c=>c.id));
  const uncertain=[...view.conflicts,...view.candidates.filter(c=>!conflicts.has(c.id))];
  // A disputed fact must never also appear in an authoritative slot, even if source adapters disagree.
  const current=view.owner&&!conflicts.has(view.owner.id)?view.owner:null;
  const progress=view.progress&&!conflicts.has(view.progress.id)?view.progress:null;
  const previous=view.previousOwners.filter(c=>!conflicts.has(c.id));
  const shown=new Set([current,progress,...previous,...uncertain].map(c=>c?.id));
  const undated=(view.undated??[]).filter(c=>!shown.has(c.id));
  function slot(facet:TimelineFacet,claim:Claim|null){
    if(claim)return fact(claim);
    const disputed=uncertain.some(c=>c.facet===facet&&c.relation!=='previous');
    return <><p className="timeline-unknown">{disputed?'有线索待核对，暂不下结论。':'尚无可核实的记录。'}</p>
      {!view.conflicts.some(c=>c.facet===facet)&&<button type="button" disabled={busy||!!edit} onClick={e=>start({facet,mode:'declare'},e.currentTarget)}>我来补充</button>}
      {edit?.mode==='declare'&&edit.facet===facet&&form()}</>;
  }
  const h=view.reconstruction,scope=timelineSourceScope(h);
  return <section className="project-timeline" aria-label={view.project+'的项目记忆'} ref={card} tabIndex={-1}>
    <header className="timeline-head"><div className="timeline-heading"><span>项目记忆</span><h3>{view.project}</h3></div>
      <button className="timeline-export" type="button" disabled={busy||!!edit} onClick={()=>void exportCard()}
        title="将此回答和当前可查看的依据保存为本地 PNG 长图，不截取桌面" aria-busy={exporting}>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M10 2.5v9m-3.5-3.2 3.5 3.5 3.5-3.5M3.5 12v3.5c0 .8.7 1.5 1.5 1.5h10c.8 0 1.5-.7 1.5-1.5V12" strokeLinecap="round" strokeLinejoin="round"/></svg>
        {exporting?'正在保存长图…':'导出回答与依据'}
      </button>
      {exportResult&&<p className={'timeline-export-receipt'+(exportResult.failed?' error':'')} role={exportResult.failed?'alert':'status'}>{exportResult.message}</p>}
    </header>
    <div className="timeline-slot" data-slot="previous"><h4>之前谁负责</h4>
      {previous.length?previous.map(c=>fact(c)):<p className="timeline-unknown">尚无可核实的前任记录。</p>}</div>
    <div className="timeline-slot timeline-current" data-slot="owner"><h4>现在谁负责</h4>{slot('owner',current)}</div>
    <div className="timeline-slot" data-slot="progress"><h4>进展到哪了</h4>{slot('progress',progress)}</div>
    {undated.length>0&&<details className="timeline-candidates timeline-undated"><summary>已确认 · 生效时间未知（不作为当前） · {undated.length}</summary>
      <p className="timeline-hint">知道适用日期的话，点「纠错」补上；不会用记入 O 的时间代替。</p>
      {undated.map(c=><div className="timeline-clue" key={c.id}><small>{c.facet==='owner'?'负责人':'进展'}</small>{fact(c)}</div>)}</details>}
    {uncertain.length>0&&<details className="timeline-candidates"><summary>待核对的线索 · {uncertain.length}</summary>
      <p className="timeline-hint">这些记录还不是结论。请先看依据，再决定是否采用。</p>
      {uncertain.map(c=><div className="timeline-clue" key={c.id}><small>{conflicts.has(c.id)?'来源有分歧 · ':''}{c.facet==='progress'?'进展':c.relation==='previous'?'曾任负责人':'负责人'}</small>
        {fact(c,c.state==='candidate')}</div>)}</details>}
    <footer className="timeline-history"><div><strong>从历史记录补齐</strong>
      <p>{!h?'只回看本项目已获准读取的本机记录。':!h.enabled?'本机学习尚未开启；不会读取会话正文。':
        h.eligible===0?'尚未找到本项目可读取的历史记录。':'可回看的 '+h.eligible+' 份记录：已查 '+h.complete+'，待查 '+h.pending+'，不完整 '+h.partial+'。'}</p>
        {scope&&<p className="timeline-scope">{scope.label}</p>}</div>
      <div className="timeline-history-actions">
        {(!h||h.enabled)&&<button type="button" disabled={busy||!!edit} onClick={()=>void commit({op:'timeline-rebuild',messageId},'已核对本机历史记录。')}>
          {working&&!edit&&!exporting?'处理中…':h&&h.complete+h.partial>0?(h.pending?'继续补齐历史':'重新核对历史'):'补齐历史'}</button>}
        {(h&&!h.enabled||scope?.offerSettings)&&<button type="button" disabled={busy||!!edit} onClick={onSettings}>查看本机学习设置</button>}
      </div>
    </footer>
    {(error||notice)&&<p role={error?'alert':'status'} className={'timeline-feedback'+(error?' error':'')}>{error||notice}</p>}
  </section>;
}
