import {useEffect,useRef,useState} from 'react';
import type {BroadcastCommand,BroadcastTarget,BroadcastView,RelayTarget} from '../shared/broadcast';
import './steward-broadcast.css';

const labels:Record<string,string>={ready:'可以执行',manual:'需手动操作',unavailable:'无可用通道',pending:'处理中',written:'已核对写入',failed:'失败',unknown:'未核实',replied:'已收到原回复',skipped:'未写规则'};
const describe=(error:unknown)=>String(error instanceof Error?error.message:error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'').slice(0,180);
function Receipt({name,value}:{name:string;value:BroadcastTarget['rule']|BroadcastTarget['chat']}){
  return <div className="bc-receipt" data-state={value.state}><dt>{name}</dt><dd><strong>{labels[value.state]??'未核实'}</strong>
    <small>{value.note}</small></dd></div>;
}
export function StewardBroadcast({view,onUpdate,onClose,onCompose}:{view:BroadcastView|null;onUpdate:(v:BroadcastView)=>void;onClose:()=>void;onCompose:()=>void}){
  const [ids,setIds]=useState<string[]>(()=>view?.targets.filter(t=>t.selected).map(t=>t.id)??[]);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[uncertain,setUncertain]=useState(false),[copied,setCopied]=useState(false);
  const [choice,setChoice]=useState(''),[copiedRelay,setCopiedRelay]=useState('');
  const [proof,setProof]=useState<BroadcastView['proof']>(),[contactNotice,setContactNotice]=useState('');
  const [recovering,setRecovering]=useState(false),[recoveryNote,setRecoveryNote]=useState('');
  const proofPanel=useRef<HTMLElement>(null),proofTrigger=useRef<HTMLButtonElement>(null);
  const mounted=useRef(true),busy=useRef(false),heading=useRef<HTMLHeadingElement>(null),update=useRef(onUpdate);update.current=onUpdate;
  const current=useRef(view);current.current=view;
  // Switching receipts must keep the pages the user has already loaded. Treat the
  // list as a snapshot until reopening; new broadcasts cannot shift its cursor.
  function keepHistory(r:BroadcastView){
    const prior=current.current;
    return prior?.phase!=='draft'&&prior?.history?.length?{...r,history:prior.history,historyMore:prior.historyMore}:r;
  }
  useEffect(()=>{mounted.current=true;heading.current?.focus({preventScroll:true});return()=>{mounted.current=false};},[]);
  useEffect(()=>{if(proof){proofPanel.current?.focus({preventScroll:true});proofPanel.current?.scrollIntoView({block:'nearest'});}},[proof]);
  function hideProof(){setProof(undefined);setContactNotice('');proofTrigger.current?.focus({preventScroll:true});}
  useEffect(()=>{
    if(!view||view.phase!=='running')return;
    let live=true,timer:ReturnType<typeof setTimeout>;const id=view.id;
    const poll=async()=>{
      try{const r=await window.allDesktop!.broadcast({op:'get',id});if(!live)return;
        if(!r||r.id!==id)throw Error('未找到这条广播的回执。');
        setError('');update.current(keepHistory(r));if(r.phase!=='running')return;
      }catch(e){if(!live)return;setError('回执暂时未更新：'+describe(e));}
      if(live)timer=setTimeout(poll,1800);
    };timer=setTimeout(poll,800);return ()=>{live=false;clearTimeout(timer);};
  },[view?.id,view?.phase]);
  async function inspect(c:BroadcastCommand,expected:string){
    if(busy.current)return;busy.current=true;setWorking(true);setError('');
    if(c.op==='contact-recover'){setRecovering(true);setRecoveryNote('');}
    try{const r=await window.allDesktop!.broadcast(c);if(!mounted.current)return;
      if(!r||r.id!==expected)throw Error('这条广播的回执不可用。');
      if(c.op==='relay-choose'){setChoice('');setCopiedRelay('');}
      if(c.op==='contact-recover'){
        const before=view?.targets.find(t=>t.id==='codex'&&t.selected)?.chat,after=r.targets.find(t=>t.id==='codex'&&t.selected)?.chat;
        if(!before?.sessionId||after?.sessionId!==before.sessionId||after.state==='replied'&&!after.turnId)throw Error('本次复核没有匹配到原会话和轮次，未显示回复。');
        setRecoveryNote(after.state==='replied'?'已找回本轮原回复，未重新发送广播。':r.contactNotice||'暂未找到可核实的本轮原回复，未重新发送广播。');
      }
      onUpdate(keepHistory(r));
    }catch(e){if(mounted.current)setError(describe(e));}
    finally{busy.current=false;if(mounted.current){setWorking(false);if(c.op==='contact-recover')setRecovering(false);}}
  }
  async function older(){
    const beforeId=view?.history?.at(-1)?.id;
    if(!view||busy.current||!view.historyMore||!beforeId)return;
    busy.current=true;setWorking(true);setError('');
    try{
      const r=await window.allDesktop!.broadcast({op:'history-more',id:view.id,beforeId});
      if(!mounted.current)return;
      if(!r||r.id!==view.id||!r.history||typeof r.historyMore!=='boolean')throw Error('未收到对应的历史记录。');
      const known=new Set(view.history!.map(h=>h.id)),added=r.history.filter(h=>!known.has(h.id)&&known.add(h.id));
      if(!added.length&&r.historyMore)throw Error('历史游标没有前进，请重新打开广播记录。');
      onUpdate({...view,history:[...view.history!,...added],historyMore:r.historyMore});
    }catch(e){if(mounted.current)setError(describe(e));}
    finally{busy.current=false;if(mounted.current)setWorking(false);}
  }
  async function copyRelay(){
    const p=view?.relay?.prompt;if(!p||busy.current)return;busy.current=true;setWorking(true);setError('');
    try{await window.allDesktop!.steward({op:'copy-chat-text',text:p});if(mounted.current)setCopiedRelay(p);}
    catch(e){if(mounted.current)setError(describe(e));}
    finally{busy.current=false;if(mounted.current)setWorking(false);}
  }
  async function inspectContact(op:'contact-proof'|'contact-open'){
    if(!view||busy.current)return;
    const target=view.targets.find(t=>t.id==='codex'&&t.selected&&t.chat.state==='replied')?.chat;
    if(!target?.sessionId||!target.turnId)return;
    busy.current=true;setWorking(true);setError('');setContactNotice('');
    if(op==='contact-proof')setProof(undefined);
    try{
      const r=await window.allDesktop!.broadcast({op,id:view.id});if(!mounted.current)return;
      if(!r||r.id!==view.id)throw Error('无法核实这条广播的原回复。');
      if(op==='contact-open'){
        if(!r.contactNotice)throw Error('Codex 桌面未返回打开结果。');
        setContactNotice(r.contactNotice);return;
      }
      const p=r.proof;
      if(!p||p.source!=='codex-native'||p.broadcastId!==view.id||p.body!==view.body||p.sessionId!==target.sessionId||
          p.turnId!==target.turnId||!p.itemId||!p.reply.trim())
        throw Error('原记录未与这条广播匹配，未显示原回复。');
      setProof(p);
    }catch(e){if(mounted.current){setProof(undefined);setError(describe(e));}}
    finally{busy.current=false;if(mounted.current)setWorking(false);}
  }
  async function run(op:'confirm'|'refresh'|'dismiss'|'copy'){
    if(!view||busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{
      if(op==='copy'){await window.allDesktop!.steward({op:'copy-chat-text',text:view.body});if(mounted.current)setCopied(true);return;}
      const r=await window.allDesktop!.broadcast(op==='confirm'?{op:'confirm',id:view.id,targets:ids}:op==='dismiss'?{op:'dismiss',id:view.id}:{op:'get',id:view.id});
      if(!mounted.current)return;
      if(op==='dismiss'){onClose();return;}
      if(!r||r.id!==view.id)throw Error('没有找到对应广播，不能确认结果。');
      onUpdate(r);setUncertain(false);
    }catch(e){if(mounted.current){const message=describe(e),needsCheck=op==='confirm'&&!message.startsWith('已取消，');
      setError((needsCheck?'确认结果未知，请先重新核对回执。':'')+message);if(op==='confirm')setUncertain(needsCheck);}}
    finally{busy.current=false;if(mounted.current)setWorking(false);}
  }
  const draft=view?.phase==='draft',direct=view?.contactOnly===true,rows=view?.targets.filter(t=>draft||t.selected)??[],selected=rows.filter(t=>ids.includes(t.id));
  const contactLabel=view?.metaTarget==='grokbot'?'Grok Bot · META':view?.metaTarget==='dsh'?'DSH · META / O':'Codex 固定联络会话';
  const saved=rows.filter(t=>t.rule.state==='written').length,replied=rows.filter(t=>t.chat.state==='replied').length;
  return <section className="bc-pane" aria-label={direct?contactLabel:'全员广播'} onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.stopPropagation();e.preventDefault();if(!working){if(proof)hideProof();else onClose();}}}}>
    <div className="bc-scroll"><div className="bc-content">
      <header className="bc-heading"><div><small>总管 / {direct?contactLabel:'全员广播'}</small><h2 tabIndex={-1} ref={heading}>{view?draft?direct?'确认联络消息':'确认广播':direct?'联络回执':'广播回执':'向工具广播'}</h2></div>
        <button type="button" onClick={onClose} disabled={working}>返回对话</button></header>
      {!view?<><p>在总管输入「全体都有！」再写下要求。你可以先看每个工具会收到什么，再决定是否发送。</p><p className="bc-subtle">暂时没有可查看的广播。</p>
        <button type="button" className="bc-primary" onClick={onCompose}>回到输入框</button></>:<>
      {!draft&&!!view.history?.length&&<label className="bc-history">广播记录
        <select disabled={working} value={view.id} onChange={e=>{const id=e.currentTarget.value;if(id!==view.id)void inspect({op:'get',id},id);}}>
          {!view.history.some(v=>v.id===view.id)&&<option value={view.id}>当前查看的广播</option>}
          {view.history.map(v=><option key={v.id} value={v.id}>{new Date(v.at).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})} · {v.title}</option>)}</select></label>}
      {!draft&&(view.historyMore||(view.history?.length??0)>30)&&<div className="bc-history-more">
        <small role="status">已载入 {view.history?.length??0} 条{view.historyMore?'':' · 已到最早'}</small>
        {view.historyMore&&<button type="button" data-bc-history-more disabled={working||view.phase==='running'} onClick={()=>void older()}>载入更早记录</button>}
      </div>}
      <div className="bc-original"><small>你的广播原文</small><blockquote>{view.body}</blockquote></div>
      {draft?<><p className="bc-intro">{view.metaTarget?'只准备发往 '+contactLabel+' 的转达文本，不写规则，也不会替你发送。确认后按提示转达并核对。':direct?'只发送给 Codex。首次联络时 O 会自动建立固定会话，此后沿用同一会话，不修改全局规则。可能消耗 Codex 模型额度。':'先选工具，再确认。全局规则会影响该工具今后使用的会话；发送原文给工具可能消耗其模型额度。'}</p>
        <div className="bc-select"><h3>接收工具</h3>{!direct&&<button type="button" disabled={working||uncertain} onClick={()=>setIds(ids.length===rows.length?[]:rows.map(t=>t.id))}>{ids.length===rows.length?'清除选择':'选择全部'}</button>}</div></>:
        <p className="bc-summary" role="status">{view.phase==='running'?'正在收取回执':'本次回执'} · {direct?'未修改全局规则':saved+'/'+rows.length+' 已写入规则'} · {replied}/{rows.length} 已回复</p>}
      <ul className="bc-targets">{rows.map(t=><li key={t.id} data-bc-target={t.id}><div className="bc-name">{draft&&!direct?
          <label><input type="checkbox" checked={ids.includes(t.id)} disabled={working||uncertain} onChange={e=>{const checked=e.target.checked;setIds(a=>checked?[...new Set([...a,t.id])]:a.filter(id=>id!==t.id));}}/>{t.name}</label>:<h3>{t.name}</h3>}</div>
        <dl className={'bc-lanes'+(direct?' bc-single-lane':'')}>{!direct&&<Receipt name="全局规则" value={t.rule}/>}<Receipt name={t.id==='codex'&&(direct||!!t.chat.turnId)?'固定联络会话':'工具会话'} value={t.chat}/></dl>
        {view.phase==='done'&&t.id==='codex'&&t.selected&&t.chat.state==='unknown'&&t.chat.canRecover===true&&t.chat.sessionId&&
          <div className="bc-contact-recover"><button type="button" data-bc-contact-recover disabled={working} onClick={()=>void inspect({op:'contact-recover',id:view.id},view.id)}>{recovering?'正在核对…':'重新核对原回复'}</button>
            <small>只读核对此次广播，不重发消息，不改全局规则。</small></div>}
        {t.id==='codex'&&recoveryNote&&<p className="bc-recovery-note" role="status">{recoveryNote}</p>}
        {view.phase==='done'&&t.chat.state==='manual'&&(t.id==='grokbot'||t.id==='dsh')&&<div className="bc-relay">
          <button type="button" disabled={working} onClick={()=>void inspect({op:view.metaTarget?'meta-prepare':'relay-choose',target:t.id as RelayTarget,id:view.id},view.id)}>{view.metaTarget?'在 '+contactLabel+' 中转达并核对':view.relay?.target===t.id?'重新选择原会话':'在原会话转达并核对'}</button>
          {view.relay?.target===t.id&&<><p role="status">{view.relay.note}</p>
            {!!view.relay.choices?.length&&<div className="bc-relay-select"><label>选择{t.name}原会话<select value={choice} disabled={working} onChange={e=>setChoice(e.currentTarget.value)}>
              <option value="">请选择</option>{view.relay.choices.map(c=><option key={c.token} value={c.token}>{c.label}</option>)}</select></label>
              <button type="button" disabled={!choice||working} onClick={()=>void inspect({op:'relay-prepare',target:t.id as RelayTarget,id:view.id,token:choice},view.id)}>确认核对范围</button></div>}
            {view.relay.prompt&&<div className="bc-relay-copy"><strong>请在「{view.relay.label}」发送</strong>
              <details><summary>查看带核对码的完整原文</summary><pre>{view.relay.prompt}</pre></details>
              <button type="button" disabled={working} onClick={()=>void copyRelay()}>{copiedRelay===view.relay.prompt?'已复制转达文本':'复制转达文本'}</button>
              <button type="button" disabled={working} onClick={()=>void inspect({op:'relay-check',target:t.id as RelayTarget,id:view.id},view.id)}>核对工具回复</button>
              <small>只有你点核对时才检查回复。重启 O 后需重新选会话并授权。</small></div>}
          </>}
        </div>}
        {t.chat.state==='replied'&&(t.id==='codex'&&t.chat.sessionId&&t.chat.turnId?
          <div className="bc-contact">
            <button type="button" ref={proofTrigger} className="bc-proof-trigger" data-bc-proof-toggle disabled={working} aria-expanded={!!proof} aria-controls={'proof-'+view.id}
              onClick={()=>{if(proof)hideProof();else void inspectContact('contact-proof');}}>{proof?'收起本轮原回复':'查看本轮原回复'}</button>
            {proof&&<article className="bc-proof" ref={proofPanel} tabIndex={-1} id={'proof-'+view.id} data-bc-proof data-broadcast-id={proof.broadcastId} aria-label="Codex 本轮原回复">
              <header><small>固定联络会话</small><h4>Codex 本轮原回复</h4><small>已与 Codex 原始会话记录核对</small></header>
              <div className="bc-proof-body"><small>你的广播</small><blockquote data-bc-proof-body>{proof.body}</blockquote></div>
              <div className="bc-proof-reply"><small>Codex 原回复</small><blockquote data-bc-proof-reply>{proof.reply}</blockquote></div>
              <dl className="bc-proof-ids"><div><dt>会话 ID</dt><dd data-bc-proof-thread>{proof.sessionId}</dd></div>
                <div><dt>轮次 ID</dt><dd data-bc-proof-turn>{proof.turnId}</dd></div>
                <div><dt>回复 ID</dt><dd data-bc-proof-item>{proof.itemId}</dd></div></dl>
              <button type="button" disabled={working} data-bc-contact-open onClick={()=>void inspectContact('contact-open')}>打开 Codex 原会话</button>
              <small className="bc-proof-foot">桌面入口打开整段会话；本轮原文见上方。</small>
              {contactNotice&&<p role="status" className="bc-proof-notice">{contactNotice}</p>}
            </article>}
          </div>:
          t.chat.reply&&<div className="bc-response"><small>{t.name} · 已保存的会话回复</small><blockquote>{t.chat.reply}</blockquote>
            {t.chat.sessionId&&<small>会话 ID：<code>{t.chat.sessionId}</code></small>}{t.id==='codex'&&<small>这条历史回执没有轮次定位，不能逐条核对。</small>}</div>)}</li>)}</ul>
      {!draft&&!direct&&<p className="bc-subtle">写入规则不等于会话已回复。对需要手动操作的工具，可以复制原文自行发送；复制不会变为回执。</p>}
      </>}
    </div></div>
    {view&&<footer className="bc-footer">{error&&<p role="alert">{error}</p>}
      {draft?<><span aria-live="polite">已选 {selected.length} 个工具 · 未确认前不会写入或发送</span><div>
        <button type="button" disabled={working||uncertain} onClick={()=>void run('dismiss')}>取消广播</button>
        {uncertain?<button type="button" className="bc-primary" disabled={working} onClick={()=>void run('refresh')}>重新核对回执</button>:
          <button type="button" className="bc-primary" data-bc-confirm disabled={working||!selected.length} onClick={()=>void run('confirm')}>{working?'正在处理…':view.metaTarget?'准备转达':direct?'确认发给 Codex':'确认广播给 '+selected.length+' 个工具'}</button>}</div></>:
        <div><button type="button" disabled={working} onClick={()=>void run('copy')}>{copied?'已复制原文':'复制广播原文'}</button>
          <button type="button" disabled={working} onClick={onClose}>回到对话</button></div>}</footer>}
  </section>;
}
