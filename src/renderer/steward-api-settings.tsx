import {useEffect,useRef,useState} from 'react';
import {API_BASES, API_NAMES, API_PROVIDERS, deepseekEfforts,
  type ApiCommand,type ApiConnection,type ApiDraft,type ApiEffort,type ApiProvider,type ApiSettings,
} from '../shared/steward-api';
import type {StewardState} from '../shared/desktop';
import './steward-api-settings.css';

const seed=(provider:ApiProvider):ApiDraft=>({provider,label:provider==='openai-compatible'?'':API_NAMES[provider],key:'',
  baseUrl:provider==='openai-compatible'?'':API_BASES[provider],model:'',vision:false,shareContext:false,effort:null});
const settingsError=(e:unknown)=>String(e instanceof Error?e.message:e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'').slice(0,230);
const effortText:Record<ApiEffort,string>={none:'关闭',low:'低',high:'高',max:'最高'};

export function StewardApiSettings({settings,onClose,onChange,onLegacy,disabled}:{
  settings:ApiSettings;onClose:()=>void;onChange:(s:StewardState)=>void;onLegacy:()=>void;disabled:boolean;
}){
  const [draft,setDraft]=useState<ApiDraft|null>(()=>settings.connections.length||settings.error?null:seed('deepseek'));
  const [busy,setBusy]=useState<'test'|'save'|'other'|null>(null),[note,setNote]=useState(''),[error,setError]=useState('');
  const [remove,setRemove]=useState<ApiConnection|null>(null);
  const heading=useRef<HTMLHeadingElement>(null), form=useRef<HTMLFormElement>(null), lock=useRef(false);
  useEffect(()=>{heading.current?.focus({preventScroll:true});},[]);
  const live=settings.connections.find(p=>p.id===draft?.id);
  const sameAddress=!!live&&live.baseUrl===draft?.baseUrl.trim().replace(/\/+$/u,'');
  const edit=(p:ApiConnection)=>{
    const {hasKey:_,...d}=p;
    setDraft({...d,key:''});setNote('');setError('');setRemove(null);scrollEditor();
  };
  function scrollEditor(){requestAnimationFrame(()=>form.current?.scrollIntoView({block:'nearest'}));}
  function patch(p:Partial<ApiDraft>){
    setDraft(v=>v?{...v,...p}:v);setNote('');setError('');
  }
  async function run(cmd:ApiCommand, success:string){
    if(lock.current||disabled)return;
    lock.current=true;setBusy(cmd.op==='api-test'?'test':cmd.op==='api-save'?'save':'other');setNote('');setError('');
    try{
      const r=await window.allDesktop!.steward(cmd);
      if(!('messages' in r))throw Error('未收到配置结果，请重试。');
      onChange(r);
      if(cmd.op==='api-save'){setDraft(null);requestAnimationFrame(()=>heading.current?.focus({preventScroll:true}));}
      if(cmd.op==='api-remove'){setRemove(null);setDraft(null);}
      setNote(r.apiNotice??success);
    }catch(e){setError(settingsError(e));}
    finally{lock.current=false;setBusy(null);}
  }
  function submit(kind:'test'|'only'|'default'){
    if(!draft||!form.current?.reportValidity())return;
    const {id,revision,key,...fields}=draft;
    const payload={...fields,...(id?{id,revision}:{}),...(key?.trim()?{key}: {})};
    if(kind==='test')void run({op:'api-test',draft:payload},'连接已测试。');
    else void run({op:'api-save',draft:payload,makeDefault:kind==='default'},kind==='default'?'已保存并设为默认。':'已保存。');
  }
  const blocked=disabled||!!busy;
  const options=draft?deepseekEfforts(draft.provider,draft.model.trim()):[];
  const hasLocalAddress=!!draft&&/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(draft.baseUrl.trim())&&draft.provider==='openai-compatible';
  return <section id="steward-api-settings" className="steward-model-form steward-api-settings" aria-labelledby="steward-api-heading"
    aria-busy={!!busy} onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.stopPropagation();e.preventDefault();if(!busy)onClose();}}}>
    <div className="steward-api-inner">
      <header className="steward-api-header">
        <div><h2 id="steward-api-heading" tabIndex={-1} ref={heading}>模型连接</h2>
          <p>选择总管的默认模型。不需要登录 ChatGPT，也不需要安装 Codex。</p></div>
        <button type="button" onClick={onClose} disabled={!!busy}>完成</button>
      </header>
      {settings.error?<p role="alert" className="steward-model-error">{settings.error}</p>:<>
        {!!settings.connections.length&&<ul className="steward-api-list" aria-label="已保存的连接">
          {settings.connections.map(p=><li key={p.id}>
            <div><strong>{p.label}</strong>{settings.active===p.id&&<span className="steward-api-badge">默认</span>}
              <small>{API_NAMES[p.provider]} · {p.model} · {p.baseUrl}</small></div>
            <div className="steward-api-actions">
              {settings.active!==p.id&&<button type="button" disabled={blocked} aria-label={'设为默认：'+p.label}
                onClick={()=>void run({op:'api-default',id:p.id,revision:p.revision},'已设为默认：'+p.label)}>设为默认</button>}
              <button type="button" disabled={blocked} aria-label={'编辑：'+p.label} onClick={()=>edit(p)}>编辑</button>
            </div>
          </li>)}
        </ul>}
        {!draft?<button type="button" className="steward-api-primary" disabled={blocked}
          onClick={()=>{setDraft(seed('deepseek'));setRemove(null);setNote('');setError('');scrollEditor();}}>添加连接</button>:
          <form ref={form} className="steward-api-editor" aria-label={draft.id?'编辑连接':'新连接'}
            onSubmit={e=>{e.preventDefault();submit(settings.active===null&&!draft.id?'default':'only');}}>
            <fieldset disabled={blocked}>
              <legend>{draft.id?'编辑连接':'新连接'}</legend>
              <div className="steward-model-fields">
                <div><label htmlFor="steward-api-provider">API 类型</label>
                  <select id="steward-api-provider" value={draft.provider} disabled={!!draft.id}
                    onChange={e=>{setDraft(seed(e.target.value as ApiProvider));setNote('');setError('');}}>
                    {API_PROVIDERS.map(p=><option key={p} value={p}>{API_NAMES[p]}{p==='anthropic'?' · 原生 API':''}</option>)}
                  </select></div>
                <div><label htmlFor="steward-api-label">连接名称</label>
                  <input id="steward-api-label" required maxLength={48} value={draft.label} placeholder="例如：个人开发"
                    onChange={e=>patch({label:e.target.value})}/></div>
                <div className="steward-api-wide"><label htmlFor="steward-api-base">API 基础地址</label>
                  <input id="steward-api-base" required value={draft.baseUrl} maxLength={400} autoComplete="off" spellCheck={false}
                    readOnly={draft.provider!=='openai-compatible'} placeholder="https://example.com/v1"
                    onChange={e=>patch({baseUrl:e.target.value,shareContext:false})}/></div>
                <div className="steward-api-wide"><label htmlFor="steward-api-key">API Key{hasLocalAddress?'（本机地址可留空）':''}</label>
                  <input id="steward-api-key" type="password" autoComplete="new-password" value={draft.key??''} maxLength={2048}
                    spellCheck={false} required={!hasLocalAddress&&!(live?.hasKey&&sameAddress)}
                    placeholder={live?.hasKey&&sameAddress?'已保存 · 留空保留旧密钥':'粘贴你的 API Key'}
                    onChange={e=>patch({key:e.target.value})}/></div>
                <div><label htmlFor="steward-api-model">模型 ID</label>
                  <input id="steward-api-model" required maxLength={150} spellCheck={false} value={draft.model} autoComplete="off"
                    placeholder={draft.provider==='deepseek'?'例如：deepseek-flash':'填写供应商给出的完整模型 ID'}
                    onChange={e=>patch({model:e.target.value,effort:null,vision:false})}/></div>
                {!!options.length&&<div><label htmlFor="steward-api-effort">思考强度</label>
                  <select id="steward-api-effort" value={draft.effort??''} onChange={e=>patch({effort:(e.target.value||null) as ApiEffort|null})}>
                    <option value="">跟随模型</option>{options.map(e=><option key={e} value={e}>{effortText[e]}</option>)}
                  </select></div>}
              </div>
              <div className="steward-api-checks">
                <label><input type="checkbox" checked={draft.vision} onChange={e=>patch({vision:e.target.checked})}/>
                  这个模型支持图片输入</label>
                <label><input type="checkbox" checked={draft.shareContext} onChange={e=>patch({shareContext:e.target.checked})}/>
                  允许附带最近的总管聊天和已授权的个人资料、记忆及项目摘要</label>
              </div>
              <p>未授权时，云端只接收本轮消息、附件和总管基本指令。测试只发一条合成文字，可能产生少量 API 费用。</p>
              <div className="steward-api-actions steward-api-editor-actions">
                <button type="button" onClick={()=>submit('test')}>{busy==='test'?'测试中…':'测试连接'}</button>
                {settings.connections.length>0&&<button type="button" onClick={()=>{setDraft(null);setNote('');setError('');}}>取消编辑</button>}
                {!draft.id&&<button type="button" onClick={()=>submit('only')}>仅保存</button>}
                {draft.id?<button type="submit">{busy==='save'?'保存中…':'保存修改'}</button>:
                  <button type="button" className="steward-api-primary" onClick={()=>submit('default')}>{busy==='save'?'保存中…':'保存并设为默认'}</button>}
              </div>
            </fieldset>
            {live&&!remove&&<button type="button" className="steward-api-quiet" disabled={blocked} onClick={()=>setRemove(live)}>删除这条连接</button>}
            {live&&remove?.id===live.id&&<div className="steward-api-actions" role="group" aria-label="确认删除">
              <span>删除此连接？{settings.active===live.id?'不会自动切换到其他模型。':''}</span>
              <button type="button" disabled={blocked} onClick={()=>setRemove(null)}>保留</button>
              <button type="button" disabled={blocked} onClick={()=>void run({op:'api-remove',id:remove.id,revision:remove.revision},'连接已删除。')}>确认删除</button>
            </div>}
          </form>}
        {(error||note||busy)&&<p className={error?'steward-model-error':'steward-api-status'} role={error?'alert':'status'}>
          {error||note||(busy==='test'?'正在测试当前模型，未读取你的聊天…':'正在保存配置…')}</p>}
        <details className="steward-api-legacy"><summary>其他选项</summary>
          <div className="steward-api-actions">
            {settings.active!==null&&<button type="button" disabled={blocked}
              onClick={()=>void run({op:'api-default',id:null},'已停用默认模型。本机功能仍可使用。')}>停用默认模型</button>}
            <button type="button" disabled={blocked} onClick={settings.active==='codex'?onLegacy:
              ()=>void run({op:'api-default',id:'codex'},'已选用本机 Codex 通道。需要自行安装并登录才可发起请求。')}>
              {settings.active==='codex'?'调整 Codex 模型':'改用本机 Codex（可选）'}</button>
          </div>
        </details>
      </>}
    </div>
  </section>;
}
