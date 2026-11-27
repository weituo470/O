import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { PersonCard, PersonCardEdit, PersonFacet, StewardProfile } from '../shared/desktop';
import './person-card.css';

const dimensions: { key: PersonFacet; title: string; prompt: string }[] = [
  { key: 'background', title: '角色与经历', prompt: '你平时做什么？哪段经历最能说明你的背景？' },
  { key: 'strength', title: '擅长的事', prompt: '别人遇到什么问题时，常会来找你？' },
  { key: 'goal', title: '近期重心', prompt: '接下来一个月，哪件事最值得先推进？' },
  { key: 'longGoal', title: '长期方向', prompt: '拉长到一两年，你希望持续投入什么？' },
  { key: 'preference', title: '协作偏好', prompt: '总管怎样帮你，最合你的习惯？' },
];
type Edit = { kind: 'profile'; original: StewardProfile; draft: StewardProfile }
  | { kind: 'fact'; facet: PersonFacet; text: string; id?: number; expected?: string };
type Props = {
  profile: StewardProfile; card: PersonCard; disabled: boolean;
  onSaveProfile: (next: StewardProfile, expected?: StewardProfile) => Promise<void>;
  onSaveFact: (edit: PersonCardEdit) => Promise<void>;
  onClose: () => void; onReview: () => void;
};
function matches(a: StewardProfile, b: StewardProfile) {
  return a.address === b.address && a.about === b.about && a.share === b.share;
}
function Mark({ initial }: { initial?: string }) {
  return <span className="person-card-mark" aria-hidden="true">{initial ||
    <svg width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 7.5c4-.7 8.3.1 11 2.8 2.7-2.7 7-3.5 11-2.8v17c-4.3-.6-8 .1-11 2.5-3-2.4-6.7-3.1-11-2.5zM16 10.5v15"/>
      <path d="M9 12.8c1.5.1 2.5.4 3.8 1.1M9 16.7c1.5.1 2.5.4 3.8 1.1m6.4-3.9c1.3-.7 2.3-1 3.8-1.1"/>
    </svg>}</span>;
}
export function PersonCardView({ profile, card, onSaveProfile, onSaveFact, onClose, onReview, disabled }: Props) {
  const [edit, setEdit] = useState<Edit|null>(null);
  const [expanded,setExpanded]=useState<Partial<Record<PersonFacet,boolean>>>({});
  const [error, setError] = useState(''), [saved, setSaved] = useState('');
  const [discard, setDiscard] = useState<'close'|'review'|null>(null);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false), entry = useRef<HTMLButtonElement|null>(null);
  const screen = useRef<HTMLElement|null>(null), cancelLeave = useRef<HTMLButtonElement|null>(null);
  const mismatch = edit?.kind==='profile'&&!matches(edit.original,profile);
  const identityDirty = edit?.kind==='profile'&&!matches(edit.original,edit.draft);
  const dirty = identityDirty || (edit?.kind==='fact'&&edit.text!==(edit.expected??''));
  const blocked=disabled||saving;
  // Return each action to its launcher. A newly filled section can change position
  // slightly: use a stable facet-keyed section and do not reset the whole card.
  function restoreFocus(){requestAnimationFrame(()=>entry.current?.isConnected&&entry.current.focus({preventScroll:true}));}
  function reset(){setEdit(null);setDiscard(null);setError('');restoreFocus();}
  function leave(where:'close'|'review'){
    if(lock.current)return;
    if(dirty){setDiscard(where);requestAnimationFrame(()=>cancelLeave.current?.focus());return;}
    if(where==='close')onClose();else onReview();
  }
  const heading=useId(), successId=useId(), editId=useId(), errorId=useId();
  const editKey=!edit?'':edit.kind==='profile'?'identity':edit.facet;
  useEffect(()=>{
    if(editKey){const first=screen.current?.querySelector<HTMLInputElement|HTMLTextAreaElement>('[data-card-input]');first?.focus();}
  },[editKey]);
  useEffect(()=>{screen.current?.querySelector<HTMLElement>('.person-card-title')?.focus({preventScroll:true});},[]);
  function start(btn:HTMLButtonElement,next:Edit){if(blocked||edit)return;entry.current=btn;setError('');setSaved('');setEdit(next);}
  async function submit(e:FormEvent){
    e.preventDefault();if(!edit||blocked||lock.current||mismatch)return;
    if(edit.kind==='fact'&&!edit.text.trim())return;
    lock.current=true;setSaving(true);setError('');
    try{
      if(edit.kind==='profile')await onSaveProfile(edit.draft,edit.original);
      else await onSaveFact({facet:edit.facet,text:edit.text.trim(),...(edit.id===undefined?{}:{id:edit.id,expected:edit.expected})});
      setSaved('已保存到人物卡。');reset();
    }catch(err){setError(err instanceof Error?err.message:'这次未能保存，输入还在。');}
    finally{lock.current=false;setSaving(false);}
  }
  const buttons=(cannotSave:boolean)=><div className="person-card-editor-actions">
    {error&&<p className="person-card-error" id={errorId} role="alert">{error}</p>}
    {mismatch&&<p className="person-card-error" role="alert">另一窗口已更新基本资料。请取消后，基于最新内容重新编辑。</p>}
    <button type="submit" className="person-card-save" disabled={blocked||cannotSave||mismatch}>{saving?'正在保存…':'保存'}</button>
    <button type="button" className="person-card-cancel" disabled={saving} onClick={reset}>取消</button>
  </div>;
  const ordered=[...dimensions].sort((a,b)=>Number(card.rows.some(r=>r.facet===b.key))-Number(card.rows.some(r=>r.facet===a.key)));
  return <section ref={screen} className="person-card" aria-labelledby={heading} onKeyDown={e=>{
    if(e.key!=='Escape'||e.nativeEvent.isComposing||e.keyCode===229)return;
    e.preventDefault();e.stopPropagation();
    if(saving)return;
    if(discard){setDiscard(null);screen.current?.querySelector<HTMLElement>('[data-card-input]')?.focus();}
    else if(edit){if(dirty){setSaved('内容未保存。可以继续填写、保存，或点「取消」放弃这次修改。');}else reset();}
    else onClose();
  }}>
    <div className="person-card-toolbar"><div className="person-card-toolbar-inner">
      <h2 className="person-card-title" id={heading} tabIndex={-1}>我的人物卡</h2>
      <button type="button" className="person-card-close" disabled={saving} onClick={()=>leave('close')}><span aria-hidden="true">←</span> 返回对话</button>
    </div></div>
    <div className="person-card-scroll"><div className="person-card-paper">
      <header className="person-card-identity">
        <div className="person-card-byline"><Mark initial={Array.from(profile.address.trim())[0]}/>
          <div><span className="person-card-caption">我的称呼</span><h3>{profile.address||'未填写称呼'}</h3></div>
          <button className="person-card-edit-profile" type="button" disabled={blocked||!!edit}
            onClick={e=>start(e.currentTarget,{kind:'profile',original:{...profile},draft:{...profile}})}>{profile.address||profile.about?'编辑基本资料':'填写基本资料'}</button>
        </div>
        {profile.about?<p className="person-card-intro">{profile.about}</p>:
          <p className="person-card-empty-intro">可以留下一句自我介绍，不必使用真名。</p>}
      </header>
      {edit?.kind==='profile'&&<form className="steward-profile person-card-identity-form" onSubmit={submit}>
        <label htmlFor="steward-address">怎么称呼你</label>
        <input data-card-input id="steward-address" maxLength={48} value={edit.draft.address} disabled={blocked}
          onChange={e=>{setError('');setEdit({...edit,draft:{...edit.draft,address:e.target.value}});}}/>
        <label htmlFor="steward-about">自我介绍</label>
        <textarea id="steward-about" rows={3} maxLength={480} placeholder="你想让总管首先了解什么？" value={edit.draft.about} disabled={blocked}
          onChange={e=>{setError('');setEdit({...edit,draft:{...edit.draft,about:e.target.value}});}}/>
        <label className="person-card-sharing"><input type="checkbox" checked={edit.draft.share} disabled={blocked}
          onChange={e=>setEdit({...edit,draft:{...edit.draft,share:e.target.checked}})}/>
          <span>聊天时参考称呼和自我介绍<small>开启后，发送普通消息时这两项会一并发给 Codex。下面五个维度遵循独立的记忆共享设置。</small></span>
        </label>
        {buttons(!identityDirty)}
      </form>}
      <div className="person-card-body">
        <div className="person-card-record">
          <span>以下只列你已确认的内容。</span>
          <button type="button" className="person-card-review" disabled={saving} onClick={()=>leave('review')}>
            {card.pending?`待确认的个人线索 · ${card.pending}`:'查看记忆'} <span aria-hidden="true">→</span></button>
        </div>
        {ordered.map(dim=>{
          const rows=card.rows.filter(r=>r.facet===dim.key), open=edit?.kind==='fact'&&edit.facet===dim.key?edit:null;
          const visible=expanded[dim.key]?rows:rows.slice(0,2);
          return <section className="person-card-dimension" data-facet={dim.key} key={dim.key} aria-label={dim.title}>
            <header><h3>{dim.title}</h3><button className="person-card-add" type="button" disabled={blocked||!!edit}
              aria-label={'补充'+dim.title} onClick={e=>start(e.currentTarget,{kind:'fact',facet:dim.key,text:''})}>
              <span aria-hidden="true">＋</span> 补充</button></header>
            {!rows.length&&!open&&<p className="person-card-hint">{dim.prompt}</p>}
            {visible.map(row=><div key={row.id} className="person-card-fact" data-row-id={row.id}>
              <p>{row.text}</p><div className="person-card-provenance"><small className="person-card-source">来源：{row.source||'已确认的个人记忆'}</small>
                <button className="person-card-edit" type="button" disabled={blocked||!!edit} onClick={e=>start(e.currentTarget,{
                  kind:'fact',facet:dim.key,id:row.id,expected:row.text,text:row.text})}>更正</button></div>
            </div>)}
            {rows.length>2&&<button type="button" className="person-card-more" disabled={!!edit||saving}
              aria-expanded={!!expanded[dim.key]} onClick={()=>setExpanded(prev=>({...prev,[dim.key]:!prev[dim.key]}))}>
                {expanded[dim.key]?'收起更多记录':`其余 ${rows.length-2} 条记录`}</button>}
            {open&&<form className="person-card-fact-form" onSubmit={submit}>
              <label htmlFor={editId}>{open.id===undefined?'补充':'更正'}{dim.title}</label>
              <textarea data-card-input id={editId} className="person-card-fact-text" rows={3} maxLength={480} disabled={blocked}
                aria-describedby={error?errorId:undefined} value={open.text} placeholder={dim.prompt}
                onChange={e=>{setEdit({...open,text:e.target.value});setError('');}}/>
              {buttons(!open.text.trim()||open.text.trim()===open.expected)}
            </form>}
          </section>;
        })}
      </div>
    </div></div>
    {!!saved&&<div className="person-card-feedback" id={successId} role="status">{saved}</div>}
    {discard&&<div className="person-card-confirm" role="group" aria-label="未保存的修改">
      <span>这段修改还没保存。</span><button ref={cancelLeave} type="button" onClick={()=>{setDiscard(null);screen.current?.querySelector<HTMLElement>('[data-card-input]')?.focus();}}>继续填写</button>
      <button type="button" onClick={()=>{if(discard==='close')onClose();else onReview();}}>放弃修改并离开</button></div>}
  </section>;
}
