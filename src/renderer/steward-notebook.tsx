import {PROVIDER_NAMES} from '../shared/desktop';
import { useCallback, useEffect, useRef, useState } from 'react';
import {memoryLabels} from '../shared/desktop';
import type { MemoryPage,StewardState,StewardCommand } from '../shared/desktop';

export function StewardNotebook({state,close,personOnly=false}:{state:StewardState;close:()=>void;personOnly?:boolean}){
  const [group,groupSet]=useState<'pending'|'confirmed'>(personOnly||state.memory.pending?'pending':'confirmed');
  const [page,setPage]=useState(0),[data,setData]=useState<MemoryPage|null>(null);
  const [edit,setEdit]=useState<{id:number;text:string;project:string}|null>(null);
  const [notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const title=useRef<HTMLHeadingElement>(null);
  const serial=useRef(0);
  const l=state.learning;
  const origin:Record<string,string>={...PROVIDER_NAMES,steward:'你对总管说的话'};
  const fetchPage=useCallback(async()=>{
    const seq=++serial.current;
    const r=await window.allDesktop!.steward({op:'memories',group,page,personOnly});
    if(seq===serial.current && 'memoryPage' in r && r.memoryPage)setData(r.memoryPage);
  },[group,page,personOnly]);
  useEffect(()=>{void fetchPage().catch(()=>setNotice('记忆暂时无法读取，请重新打开。'));
    const off=window.allDesktop!.onStewardChanged(()=>void fetchPage().catch(()=>{}));return ()=>{serial.current++;off();};
  },[fetchPage]);
  useEffect(()=>{title.current?.focus();},[]);
  async function change(cmd:StewardCommand){
    if(busy)return;
    setBusy(true);setNotice('');
    try{const r=await window.allDesktop!.steward(cmd);if('messages' in r){setNotice(r.memoryNotice??(cmd.op==='review-memory'?'已更新本机记忆。':''));setEdit(null);await fetchPage();}}
    catch(e){setNotice(String(e).split('Error: ').at(-1)!.slice(0,200));}
    finally{setBusy(false);}
  }
  return <section className="steward-notebook" aria-label="总管记忆">
    <header><h2 ref={title} tabIndex={-1}>{personOnly?'关于你的线索':'总管记忆'}</h2><button onClick={close}>{personOnly?'返回人物卡':'返回聊天'}</button></header>
    {!personOnly&&<section className="learning-coverage" aria-label="本机整理范围">
      <h3>{!l.enabled?'本机整理已暂停':l.unread?'正在读已有记录':'本机整理已开启'}</h3>
      {l.enabled&&!l.permitted.length&&state.sourceCoverage.some(s=>['codex','dsh','grokbot'].includes(s.provider))&&<div>
        <p>整理已开启，但当前没有工具的正文学习授权。标题仍然能搜；只在发言中出现的词可能找不到。</p>
        <button disabled={busy||state.pending} onClick={()=>void change({op:'learning',enabled:true})}>核对本机来源授权…</button>
      </div>}
      <p>{l.total?'已检查 '+(l.total-l.unread)+' / '+l.total+' 条记录，其中完整 '+l.done+'、非本人排除 '+l.excluded+'、部分 '+l.partial+'、失败 '+l.failed+'。':'从已经接入的工具开始。总管会先找证据，再来问你。'}</p>
      <details><summary>看范围与缺口</summary>
        <p>已授权正文：{l.permitted.map(s=>origin[s]??s).join('、')||'无'}。只整理本机可见记录，不代表云端全部历史。</p>
        {state.sourceCoverage.map(s=><small key={s.provider}>{origin[s.provider]} 来源索引：{s.available?'可访问':'不可访问'}；遇到 {s.files} 个文件，略过 {s.skipped}、失败 {s.failed}。非会话文件不计入聊天总数。</small>)}
        {l.providers.map(p=><small key={p.provider}>{origin[p.provider]} · 完整 {p.done} / 排除 {p.excluded} / 部分 {p.partial} / 失败 {p.failed} / 待读 {p.unread}</small>)}
        {l.gaps.map(g=><small key={g.provider+g.reason}>{origin[g.provider]} · {g.reason}：{g.count}</small>)}
        <small>已筛出 {l.statements} 条发言片段；从历史中新增 {l.candidates} 条候选。读完不等于理解全部内容。</small>
        <small>想找原会话？回到聊天问“我在哪说过黑客松？”，或输入“本机查：关键词”。这类检索不调用模型。</small>
        <small>项目登记 {state.registry.projects} 项，已查看 {state.registry.docs} 份项目说明或状态文件；缺失或略过 {state.registry.skipped} 项文件或登记。</small>
        {l.enabled&&<button disabled={busy} onClick={()=>void change({op:'learning',enabled:true})}>重新核对权限和未读全的记录</button>}
      </details>
      <button disabled={busy||state.pending} onClick={()=>void change({op:'learning',enabled:!l.enabled})}>{l.enabled?'暂停本机整理':'开启本机整理'}</button>
      <label><input type="checkbox" checked={state.askEnabled} disabled={busy} onChange={e=>void change({op:'ask-enabled',enabled:e.target.checked})}/> 资料有缺口时，允许总管主动问我</label>
      {l.error&&<p role="status">{l.error}</p>}
    </section>}
    <nav aria-label="记忆状态">{(['pending','confirmed'] as const).map(g=><button key={g} aria-pressed={group===g}
      onClick={()=>{groupSet(g);setPage(0);setEdit(null);}}>{g==='pending'?'待确认':'已确认'}{!personOnly&&' · '+state.memory[g]}</button>)}</nav>
    {data?.group===group && !data.rows.length && <p>{group==='pending'?'暂无待确认线索。直接聊天，或从已接入的历史里找一次。':'尚无已确认记忆。你可以先看看「待确认」。'}</p>}
    {data?.group===group && data.rows.map(f=><article key={f.id}><small>{f.project||'关于你'} · {memoryLabels[f.facet]||'记忆'}</small>
      {edit?.id===f.id?<>{f.kind==='project'&&<label>归属项目<input maxLength={120} value={edit.project} onChange={e=>setEdit({...edit,project:e.target.value})}/></label>}
        <textarea aria-label="修正记忆" rows={3} maxLength={480} value={edit.text} onChange={e=>setEdit({...edit,text:e.target.value})}/></>:<p>{f.text}</p>}
      <details><summary>依据 · {f.source}</summary><blockquote>{f.evidence}</blockquote></details>
      <div>{(group==='pending'||edit?.id===f.id)&&<button disabled={busy} onClick={()=>void change({op:'review-memory',id:f.id,action:'accept',text:edit?.id===f.id?edit.text:f.text,...(edit?.id===f.id&&f.kind==='project'?{project:edit.project}:{})})}>{edit?.id===f.id?'保存修正':'确认记住'}</button>}
      <button disabled={busy} onClick={()=>setEdit(edit?.id===f.id?null:{id:f.id,text:f.text,project:f.project})}>{edit?.id===f.id?'取消修正':'修正'}</button>
      <button disabled={busy} onClick={()=>void change({op:'review-memory',id:f.id,action:'forget'})}>{group==='pending'?'忽略':'不再记住'}</button></div>
    </article>)}
    {data?.group===group && data.pages>1 && <nav aria-label="记忆分页"><button disabled={!data.page} onClick={()=>setPage(data.page-1)}>上一页</button>{data.page+1} / {data.pages}<button disabled={data.page+1>=data.pages} onClick={()=>setPage(data.page+1)}>下一页</button></nav>}
    <p role="status">{notice}</p>
    {!personOnly&&<><label><input type="checkbox" checked={state.memory.share} disabled={busy||state.pending} onChange={e=>void change({op:'share-memory',enabled:e.target.checked})}/> 允许普通聊天把相关的已确认记忆发给 Codex</label>
    <small>默认仅本机使用；不会另外附上来源原文或整本记忆。</small></>}
  </section>;
}
