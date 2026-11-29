import {useEffect,useMemo,useRef,useState} from 'react';
import {PROVIDER_NAMES} from '../shared/desktop';
import type {FlowSnapshot,SessionRef} from '../shared/desktop';
import type {ReturnSuggestion,ReturnSuggestionsState} from '../shared/return-suggestions';
import {ContinuationControl} from './continuation';
import {ProviderLogo} from './provider-logo';
import {sessionTitle} from './session-locator';
import './return-suggestions.css';

const keyOf=(s:SessionRef)=>JSON.stringify([s.provider,s.profile,s.nativeId]);
function Arrow(){return <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3.5 10h12m-4.8-5 5 5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>;}

function Entry({item,fixture}:{item:ReturnSuggestion;fixture:boolean}){
  const {session,projectName,reason}=item;
  const {provider,profile,nativeId}=session;
  const name=sessionTitle(session);
  return <li data-return-card={nativeId} data-provider={provider} data-profile={profile}>
    <ContinuationControl session={session} fixture={fixture} variant="flow" compact
      run={action=>window.allDesktop!.continueSession({provider,profile,nativeId},action)}
      renderPrimary={({label,disabled,click,busy})=><button type="button" className="return-entry" data-testid="return-continue"
        aria-label={name+'，'+label} title={name+' · '+label} disabled={disabled} onClick={click}>
        <span className="return-logo"><ProviderLogo provider={provider} size={25}/></span>
        <span className="return-entry-copy">
          <span className="return-title">{name}</span>
          <span className="return-reason">{reason}</span>
          <span className="return-origin">{PROVIDER_NAMES[provider]}{projectName&&<><span aria-hidden="true"> · </span>{projectName}</>}</span>
        </span>
        <span className="return-go" aria-hidden="true">{busy?'处理中':fixture?'预览':label.includes('复制')?'复制定位'
          :provider==='grokbot'||provider==='antigravity'?'定位':provider==='claude'?'网页继续':'继续'}<Arrow/></span>
      </button>}/>
  </li>;
}

type Props={snapshot:FlowSnapshot|null;fixture:boolean;indexFailed:boolean;retryIndex:()=>void;hasSources:boolean};
export function ReturnSuggestions({snapshot,fixture,indexFailed,retryIndex,hasSources}:Props){
  const [state,setState]=useState<ReturnSuggestionsState|null>(null),[retry,bump]=useState(0);
  const [readFailed,setReadFailed]=useState(false),[writeFailed,setWriteFailed]=useState(false),[saving,setSaving]=useState(false);
  const area=useRef<HTMLElement>(null),sequence=useRef(0),mounted=useRef(true),writing=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;sequence.current++;};},[]);
  useEffect(()=>{
    if(!snapshot||writing.current)return;
    const n=++sequence.current;let live=true;
    setReadFailed(false);
    void window.allDesktop!.returnSuggestions({op:'list'}).then(result=>{
      if(!live||sequence.current!==n)return;
      // Refreshes must not silently exchange two action targets under the mouse or keyboard.
      const hold=!!area.current?.querySelector('[data-return-card]:is(:hover,:focus-within)');
      setState(prior=>{
        if(!hold||!prior)return result;
        const keys=new Map(prior.suggestions.map((x,i)=>[keyOf(x.session),i]));
        return {...result,suggestions:[...result.suggestions].sort((a,b)=>(keys.get(keyOf(a.session))??Infinity)-(keys.get(keyOf(b.session))??Infinity))};
      });
    },()=>{if(live&&sequence.current===n){setState(null);setReadFailed(true);}});
    return()=>{live=false;};
  },[snapshot,retry]);

  // Only display refs from the current flow snapshot, even if the next ranked result is still in flight.
  const visibleRefs=useMemo(()=>{
    const refs=new Set<string>();
    if(snapshot)for(const lane of snapshot.lanes)for(const p of lane.projects)for(const s of p.sessions)
      if(!s.archived&&!s.stale)refs.add(keyOf(s));
    return refs;
  },[snapshot]);
  const visible=state&&snapshot&&!indexFailed?state.suggestions.filter(item=>visibleRefs.has(keyOf(item.session))):[];
  const failed=indexFailed||readFailed;
  async function setLimit(limit:number){
    if(writing.current||limit===state?.limit||!Number.isInteger(limit)||limit<1||limit>10)return;
    const n=++sequence.current;
    writing.current=true;setSaving(true);setWriteFailed(false);
    try{
      const result=await window.allDesktop!.returnSuggestions({op:'set-limit',limit});
      if(mounted.current&&sequence.current===n){setState(result);setReadFailed(false);}
    }catch{if(mounted.current)setWriteFailed(true);}
    finally{writing.current=false;if(mounted.current)setSaving(false);}
  }
  return <section className="return-strip" ref={area} data-testid="return-suggestions" aria-labelledby="return-heading">
    <div className="return-head">
      <h2 id="return-heading"><svg viewBox="0 0 24 24" width="21" height="21" fill="none" aria-hidden="true"><path d="M8.2 6.4a7.5 7.5 0 1 1-3.3 7.8M4 9l4.6-3.2.9 5.1M12 9v3.7l2.5 1.4" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"/></svg>可能想继续</h2>
      <label className="return-limit" title="设置推荐数量，保存在本工作区">
        <span>显示</span><select aria-label="推荐会话数量" data-testid="return-limit" value={state?.limit??3}
          disabled={!state||saving||failed||!snapshot} onChange={e=>void setLimit(Number(e.target.value))}>
          {Array.from({length:10},(_,i)=><option value={i+1} key={i}>{i+1} 个</option>)}
        </select>
      </label>
    </div>
    {writeFailed&&<p role="alert" className="return-info">数量未能保存，请再选一次。</p>}
    {failed?<div className="return-info" role="status">暂时读不到推荐。 <button type="button" className="return-retry"
      onClick={()=>indexFailed?retryIndex():bump(v=>v+1)}>重新读取</button></div>
    :!state||!snapshot?<p className="return-info" role="status">正在读取本机推荐…</p>
    :visible.length?<ul className="return-list" data-size={visible.length}>{visible.map(item=>
      <Entry key={keyOf(item.session)} item={item} fixture={fixture}/>)}</ul>
    :<p className="return-info" data-testid="return-empty">{hasSources?'暂时没有适合续接的会话。':'接入会话来源后，这里会推荐你可能想继续的会话。'}</p>}
  </section>;
}
