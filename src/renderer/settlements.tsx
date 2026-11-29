import {useEffect,useRef,useState} from 'react';
import type {CardView,CardState,GrokAutoStatus,SettlementCommand,SettlementPageState} from '../shared/settlements';
import './settlements.css';

const tools:Record<string,string>={codex:'Codex',dsh:'DeepSeek Harness',grokbot:'Grok Bot',antigravity:'反重力（Antigravity）',claude:'Claude 桌面 Chat','claude-code':'Claude Code',steward:'O 总管',opencode:'OpenCode',openclaw:'OpenClaw',hermes:'Hermes',cursor:'Cursor','trae-cn':'TRAE CN',cline:'Cline',other:'其他 Agent'};
const policyLabels={installed:'已写入规则',available:'可自动配置',manual:'需在工具内设置',absent:'未检测到配置目录',blocked:'暂不能写入'};
const states={delivered:'待验收',accepted:'已验收',rework:'需返工',aborted:'已中止'};
type Act=(c:SettlementCommand)=>Promise<boolean>;

function Inboxes({data,act,busy,showCards}:{data:SettlementPageState;act:Act;busy:boolean;showCards:()=>void}){
  const [provider,setProvider]=useState('claude');
  const box=data.inboxes.find(b=>b.provider===provider)??data.inboxes[0];
  if(!box)return null;
  const boxName=(id:string)=>id==='other'?'其他本机 Agent':tools[id]??id;
  const name=boxName(box.provider),claude=box.provider==='claude',connector=data.claudeConnector;
  const toggle=()=>void act({op:'inbox',provider:box.provider,enabled:!box.enabled});
  return <section className="receipt-inboxes" aria-labelledby="receipt-inboxes-title">
    <header><h2 id="receipt-inboxes-title">Agent 投递箱</h2><button disabled={busy} onClick={()=>void act({op:'refresh'})}>检查投递</button></header>
    <p>让 Agent 在交付时把卡送到 O，不用逐张粘贴。这里只接收卡片，不读取聊天记录。</p>
    <div className="receipt-inbox-select"><label htmlFor="receipt-inbox-agent">投递工具</label>
      <select id="receipt-inbox-agent" value={box.provider} onChange={e=>setProvider(e.target.value)}>{data.inboxes.map(b=>
        <option key={b.provider} value={b.provider}>{boxName(b.provider)}{b.enabled?' · 已开启':''}</option>)}</select></div>
    <div className="receipt-inbox-detail" data-inbox={box.provider}>
      <div className="receipt-inbox-state"><strong>{!box.enabled?'收件箱未开启':box.received?'收件箱已开启':'已开启，等待首张卡'}</strong>
        <span className="receipt-inbox-count">已入账 {box.received} 版 · 已隔离 {box.rejected} 份</span></div>
      {box.lastError&&<p className="receipt-error">最近一次收件异常：{box.lastError}</p>}
      {!box.enabled?<><p>开启后会分配一个仅供 {name} 投卡的本机地址。还需在原工具接通投递方式。</p>
        <button className="receipt-primary" disabled={busy} onClick={toggle}>开启此收件箱</button></>:<>
        {claude?<div className="receipt-connect"><strong>{connector.state==='installed'?'Claude 投递工具已配置':'连接 Claude 桌面普通聊天'}</strong>
          <p>{connector.note}</p>
          {connector.state!=='installed'&&<button className="receipt-primary" disabled={busy||connector.state!=='available'} onClick={()=>void act({op:'claude-connector',enabled:true})}>配置 Claude 投递工具</button>}</div>:
          <p>{box.provider==='grokbot'?'Grok Bot 需要能调用本机工具或写入此本机目录。':'请确认这个 Agent 能调用本机工具或写入此本机目录。'}仅在云端运行的聊天不会自动送达。
            {box.provider==='other'&&'不同工具共用这个入口；会话代号需带工具名前缀，例如 my-bot:session-7。'}</p>}
        <div className="receipt-actions"><button disabled={busy} onClick={()=>void act({op:'copy-inbox',provider:box.provider,format:'rule'})}>复制投递说明</button>
          {box.received>0&&<button onClick={showCards}>查看交付记录</button>}</div>
        <details key={box.provider+':'+box.path} className="receipt-inbox-settings"><summary>本机地址与连接设置</summary>
          <code>{box.path}</code><p>支持本机 MCP 的工具可使用此配置。仅支持文件写入的 Agent 按说明写入这个目录。工具名称按收件地址标记，不验证发件账号；不要共享地址或授予整盘权限。</p>
          <div className="receipt-actions"><button disabled={busy} onClick={()=>void act({op:'copy-inbox',provider:box.provider,format:'mcp'})}>复制 MCP 配置</button>
            {claude&&connector.state==='installed'&&<>
              <button disabled={busy} onClick={()=>void act({op:'claude-connector',enabled:true})}>更新 Claude 投递地址</button>
              <button disabled={busy} onClick={()=>void act({op:'claude-connector',enabled:false})}>移除 Claude 投递工具</button></>}
            <button disabled={busy} onClick={toggle}>停用此收件箱</button></div>
          <small>重新开启会分配新地址，需更新原工具的投递配置。</small></details>
      </>}
      {!box.enabled&&claude&&connector.state==='installed'&&<button disabled={busy} onClick={()=>void act({op:'claude-connector',enabled:false})}>移除 Claude 投递工具</button>}
    </div>
    <p className="receipt-inbox-note">Agent 提示「已排队」只表示已投递；以这里的入账数为准。重复投递不重复计数。未单独评分时采用 Agent 自评，不算作你的评价。</p>
  </section>;
}

function Card({c,act,busy}:{c:CardView;act:Act;busy:boolean}){
  const [score,setScore]=useState(c.humanScore?.toString()??'');
  const [verdict,setVerdict]=useState<Exclude<CardState,'delivered'>|''>('');
  const isDefault=c.scoreSource==='self-default';
  return <article className="receipt" data-task={c.taskKey}>
    <header><div><small>{c.provider==='manual'?(tools[c.profile]??c.profile)+' · 手工导入':(tools[c.provider]??c.provider)+(c.profile==='agent-inbox:v1'?' · 专属收件箱投递':' · 自动回收')}</small>
      <h3>{c.taskKey}</h3></div><span className="receipt-tag">{states[c.status]} · 第 {c.revision} 版</span></header>
    <p className="receipt-result">{c.result}</p>
    <dl><dt>时间</dt><dd>{c.time}</dd><dt>消耗 token</dt><dd>{c.tokens}</dd>
      <dt>会话</dt><dd>{c.nativeId} · 返工 {c.reworks} 次</dd></dl>
    <div className="receipt-scores" data-score-source={c.scoreSource}><span>当前计分 <strong>{c.effectiveScore}/100</strong></span>
      <span className="receipt-score-source">{isDefault?'默认同自评（非人工评价）':c.ratingOrigin?
        '人工评分 · 来自 '+(c.ratingOrigin==='codex-chat'?'Codex':'Grok Bot')+' 原会话':'你已评分'}</span></div>
    <small>Agent 自评：{c.selfScore}/100{c.selfReason?' · '+c.selfReason:''}</small>
    <details className="receipt-rating"><summary>{isDefault?'单独评分':'修改我的评分'}</summary>
    {isDefault&&<div className="receipt-actions" aria-label="一键评分">
      {([[100,'直接可用','accepted'],[80,'验收有瑕疵','accepted'],[60,'需要返工','rework'],[30,'方向不对','rework']] as const).map(([n,label,status])=>
        <button type="button" key={n} disabled={busy} onClick={async()=>{if(await act({op:'rate',id:c.id,score:n,status,revision:c.revision})){setScore(String(n));setVerdict('');}}}>{n} · {label}</button>)}</div>}
    <form onSubmit={async e=>{e.preventDefault();if(score.trim()&&await act({op:'rate',id:c.id,score:Number(score),...(verdict?{status:verdict}:{}),revision:c.revision}))setVerdict('');}}>
      <label>你的评分<input aria-label={'为 '+c.taskKey+' 评分'} type="number" min="0" max="100" step="1" required value={score} placeholder="0–100" onChange={e=>setScore(e.target.value)}/></label>
      <label>验收结果<select value={verdict} onChange={e=>setVerdict(e.target.value as typeof verdict)}><option value="">不更改验收状态</option><option value="accepted">已验收</option><option value="rework">需返工</option><option value="aborted">已中止</option></select></label>
      <button disabled={busy||!score.trim()} type="submit">{c.humanScore===null?'保存评分':'更新评分'}</button>
    </form>
    {c.ratingOrigin&&<button type="button" disabled={busy}
      onClick={async()=>{if(await act({op:'native-rating-undo',id:c.id,revision:c.revision}))setScore('');}}>撤销原会话评分</button>}
    </details>
  </article>;
}

function CodexAutoRating({data,act,busy}:{data:SettlementPageState;act:Act;busy:boolean}){
  const [thread,setThread]=useState('');
  const s=data.codexAuto;if(!s)return null;
  const status=s.state==='scope-changed'?'原会话范围已变化，暂不入账。':s.state==='unsupported'?
    '无法核实当前日志（例如历史已回滚或超出试点窗口），没有新增评分。':
    s.state==='watching'?'只检查开启后的原会话评分。':'等待原会话写入新的日志。';
  return <details className="receipt-grok-auto" open={s.enabled||undefined}>
    <summary>Codex 原会话自动评分</summary>
    <p>只监听你指定的一条已接入 Codex 会话。需要可证明由本人发送的新消息；不回填历史、不发给模型。</p>
    {s.enabled?<><p role="status"><strong>{s.thread}</strong> · {status}
      {s.unmatched>0&&' 有 '+s.unmatched+' 条分数未能对应到唯一交付版，没有入账。'}</p>
      <button disabled={busy} onClick={()=>void act({op:'codex-rating-stop'})}>停止 Codex 自动评分</button></>:
      s.available?<form className="receipt-actions" onSubmit={async e=>{e.preventDefault();
        if(await act({op:'codex-rating-start',thread}))setThread('');}}>
        <label>原会话 ID<input value={thread} required maxLength={36} autoComplete="off" spellCheck={false} onChange={e=>setThread(e.target.value)}/></label>
        <button className="receipt-primary" disabled={busy||thread.trim().length!==36}>仅监听此会话的新卡和评分</button>
      </form>:<p>请先接入 Codex 本机会话来源。</p>}
  </details>;
}

function GrokAutoRating({data,act,busy}:{data:SettlementPageState;act:Act;busy:boolean}){
  const state=data.grokAuto;
  const [options,setOptions]=useState<GrokAutoStatus['bots']>([]);
  const [expanded,setExpanded]=useState(false);
  const [bot,setBot]=useState('');
  useEffect(()=>{
    if(state?.bots.length)setOptions(state.bots);
    else if(state?.state==='no-roster')setOptions([]);
  },[state?.bots,state?.state]);
  if(!state)return null;
  const message=state.state==='waiting'?'等待 Grok Bot 把此会话同步到本机。':
    state.state==='unsupported'?'目前无法核验此会话的本机记录，没有猜测或改分。':
    state.state==='scope-changed'?'账号、会话或可见范围变了，已停止入账。':
    state.state==='watching'?'正在检查此会话的新卡与本人明确评分。':
    state.state==='no-roster'?'暂未读到可核验的 Bot 清单。请在 Grok Bot 打开私人测试会话，再重查。':'未开启';
  return <div className="receipt-grok-auto">
    <h3>Grok Bot 原会话自动评分</h3>
    <p>试点只选一个本人拥有的私人单人 Bot。只提取开启后的结算卡和可唯一对应的本人评分，不回填、不保存其他对话，不需要给 Bot 本机执行权限。</p>
    {state.enabled?<><p role="status"><strong>{state.selected??'原会话暂不可核验'}</strong> · {message}
      {state.unmatched>0&&' 有 '+state.unmatched+' 条评分没有唯一对应的卡，未入账。'}</p>
      <button type="button" disabled={busy} onClick={()=>void act({op:'grok-rating-stop'})}>停止自动收集</button></>:
      <><p role="status">{!state.available?'请先接入 Grok Bot 本机会话来源。':message}</p>
        <div className="receipt-actions">
          <button type="button" disabled={busy||!state.available} onClick={()=>{
            setExpanded(true);setBot('');setOptions([]);void act({op:'grok-rating-options'});
          }}>{expanded?'重新检查私人 Bot':'选择私人 Bot'}</button>
          {expanded&&options.length>0&&<label>要监听的单人会话 <select value={bot} onChange={e=>setBot(e.target.value)} disabled={busy}>
            <option value="">请选择</option>{options.map(p=><option key={p.id} value={p.id}>{p.label} · {p.id.slice(-5)}</option>)}
          </select></label>}
          {expanded&&options.length>0&&<button type="button" className="receipt-primary" disabled={busy||!bot}
            onClick={async()=>{const chosen=options.find(p=>p.id===bot);
              if(chosen&&await act({op:'grok-rating-start',botId:bot,scope:chosen.scope})){setExpanded(false);setBot('');setOptions([]);}}}>
            只采集之后的新消息</button>}
        </div></>}
  </div>;
}

export function SettlementsPage(){
  const [data,setData]=useState<SettlementPageState|null>(null),[err,setErr]=useState(''),[busy,setBusy]=useState(false);
  const [tab,setTab]=useState<'rules'|'cards'>('rules'),[notice,setNotice]=useState('');
  const [source,setSource]=useState('grokbot'),[session,setSession]=useState(''),[raw,setRaw]=useState('');
  const [coverageOpen,setCoverageOpen]=useState(true);
  const listenForCards=tab==='cards'||data?.inboxes.some(b=>b.enabled)||data?.grokAuto?.enabled;
  const listHeading=useRef<HTMLHeadingElement>(null);
  const lock=useRef(false),mounted=useRef(true),seq=useRef(0);
  async function act(c:SettlementCommand){
    if(lock.current)return false;
    lock.current=true;const request=++seq.current;setBusy(true);setErr('');setNotice('');
    try{const v=await window.allDesktop!.settlements(c);if(mounted.current&&request===seq.current){setData(v);setNotice(v.notice??'');}return true;}
    catch(e){if(mounted.current){const msg=e instanceof Error?e.message:'';setErr(msg.replace(/^Error invoking remote method [\s\S]*?: Error: /,'')||'未完成，请重试。');}return false;}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  }
  useEffect(()=>{mounted.current=true;void act({op:'status'});return()=>{mounted.current=false;};},[]);
  // Update counts on either tab, without replacing a draft or a newer command result.
  useEffect(()=>{if(!listenForCards)return;const timer=setInterval(()=>{if(document.hidden||lock.current)return;
    const request=++seq.current;void window.allDesktop!.settlements({op:'status'}).then(v=>{if(mounted.current&&request===seq.current)setData(v);},()=>{});
  },8000);return()=>clearInterval(timer);},[listenForCards]);
  async function list(offset:number,pendingOnly:boolean){
    if(await act({op:'list',offset,pendingOnly}))listHeading.current?.focus({preventScroll:false});
  }
  function pager(position:string){
    if(!data||data.page.total<=100)return null;
    const {offset,total,pendingOnly}=data.page;
    return <nav className="receipt-pager" aria-label={'交付记录翻页 · '+position}>
      <button disabled={busy||offset===0} onClick={()=>void list(Math.max(offset-100,0),pendingOnly)}>上一页</button>
      <span>第 {Math.floor(offset/100)+1} / {Math.ceil(total/100)} 页</span>
      <button disabled={busy||offset+data.cards.length>=total} onClick={()=>void list(offset+100,pendingOnly)}>下一页</button>
    </nav>;
  }
  return <section className="receipt-page"><header className="receipt-title"><small>O · 全局规则</small><h1>任务结算卡</h1>
    <p>每次交付按该版 Agent 自评计分。你单独评分后，以你的分数为准；默认计分不代表已验收。</p></header>
    {!data&&<p>{err?'暂时无法打开任务结算卡。':'正在读取本机规则…'} {err&&<button onClick={()=>void act({op:'status'})}>重试</button>}</p>}
    <div className="receipt-notice" role="status" aria-atomic="true">{notice}</div>{err&&<p role="alert" className="receipt-error">{err}</p>}
    {data&&<><nav className="receipt-tabs" aria-label="结算卡功能"><button aria-pressed={tab==='rules'} onClick={()=>setTab('rules')}>规则覆盖</button><button aria-pressed={tab==='cards'} onClick={()=>setTab('cards')}>交付记录 · {data.total}</button></nav>
    {data.fixture&&<p>隔离工作区：此处不会写入真实 Agent 配置。</p>}
    {tab==='rules'?<>
      <div className="receipt-section"><h2>哪些 Agent 会出卡？</h2><p>“已写入”表示规则文件已核对，不表示每次交付都遵守。请用新会话验证；工具内的更高优先级指令仍然有效。</p>
        <div className="receipt-actions">
        {data.policies.some(p=>p.updateAvailable)&&<button className="receipt-primary" disabled={busy} onClick={()=>void act({op:'upgrade-policies'})}>仅更新已启用规则</button>}
        <button className={data.policies.some(p=>p.updateAvailable)?'':'receipt-primary'} disabled={busy||!data.policies.some(p=>p.status==='available'&&!p.updateAvailable)} onClick={()=>void act({op:'install-available'})}>为可配置的工具启用</button>
        <button disabled={busy} onClick={()=>void act({op:'copy-rule'})}>复制统一规则</button></div>
      </div>
      <Inboxes data={data} act={act} busy={busy} showCards={()=>{setTab('cards');void list(0,false);}}/>
      <details className="receipt-coverage" open={coverageOpen} onToggle={e=>setCoverageOpen(e.currentTarget.open)}><summary>工具清单 · {data.policies.filter(p=>p.status==='installed'||p.updateAvailable).length} 项已配置 / {data.policies.filter(p=>p.status==='manual').length} 项需在原工具设置</summary>
      <ul className="receipt-policies">{data.policies.map(p=><li key={p.id}><div><strong>{p.name}</strong><span className="receipt-tag">{p.updateAvailable?'已启用 · 有规则更新':policyLabels[p.status]}</span></div>
        <p>{p.note}</p>{data.received[p.id]>0&&<small className="receipt-path">本机已收到 {data.received[p.id]} 个独立任务的原生结算卡（不含手工导入）。</small>}{p.path&&<small className="receipt-path">{p.path}</small>}
        {p.status==='manual'&&<button disabled={busy} onClick={()=>void act({op:'copy-rule'})}>复制统一规则</button>}
        {(p.status==='installed'||p.status==='available')&&<button disabled={busy} onClick={()=>void act({op:'policy',id:p.id,enabled:p.status!=='installed'||!!p.updateAvailable})}>{p.updateAvailable?'更新此规则':p.status==='installed'?'撤下此规则':'启用此工具'}</button>}</li>)}</ul></details>
      <details className="receipt-section"><summary>查看结算卡规则原文</summary><pre>{data.rule}</pre></details>
    </>:<>
      <div className="receipt-section"><h2>从本机会话日志回收</h2>
        <p>与写入规则分开授权。允许后，会在本机解析已接入来源的会话日志，只保存授权后助手最终交付中的卡片；不留其他正文、不发给模型。关闭不删除已存卡片。</p>
        <GrokAutoRating data={data} act={act} busy={busy}/>
        <CodexAutoRating data={data} act={act} busy={busy}/>
        {data.sources.map(s=><div className="receipt-source" key={s.provider}><strong>{tools[s.provider]}</strong><span>{s.enabled?'已允许回收':s.available?'未授权':'请先接入会话来源'}</span>
          <button disabled={busy||(!s.available&&!s.enabled)} onClick={()=>void act({op:'collect',provider:s.provider,enabled:!s.enabled})}>{s.enabled?'停止回收':s.provider==='codex'?'仅允许无账号标记的日志':'允许回收'}</button>
          {s.provider==='codex'&&<div className="receipt-scope"><small>{s.enabled&&s.includeAccountScoped?'当前授权包含此目录所有账号的后续结算卡。':'新版 Codex 桌面会话通常带账号标记，默认不读取。O 不查看登录凭据，不能用目录区分当前账号。'}</small>
            {s.available&&(!s.enabled||!s.includeAccountScoped)&&<details><summary>包含新版 Codex 桌面会话…</summary><p>这会允许筛选这个已接入目录中<strong>所有账号</strong>从现在起的新交付；不读取其他目录。如果这是共享目录且你不希望包含其他账号，请勿开启，可改用单张导入。</p>
              <button disabled={busy} onClick={()=>void act({op:'collect',provider:'codex',enabled:true,includeAccountScoped:true})}>允许此目录所有账号的新卡</button></details>}</div>}
          </div>)}
        <div className="receipt-actions"><button disabled={busy} onClick={()=>void act({op:'refresh'})}>检查新结算卡</button>
          <button onClick={()=>setTab('rules')}>配置其他 Agent 投递</button></div>
      </div>
      <details className="receipt-section"><summary>从其他工具导入一张卡</summary>
        <p>仅粘贴卡片，不用粘贴整段聊天。相同来源和会话代号下，同一任务可接续返工。</p>
        <form className="receipt-import" onSubmit={async e=>{e.preventDefault();if(await act({op:'import',source,session,text:raw}))setRaw('');}}>
          <label>来源<select value={source} onChange={e=>setSource(e.target.value)}>{Object.entries(tools).map(([id,name])=><option value={id} key={id}>{name}</option>)}</select></label>
          <label>会话名称或代号<input value={session} maxLength={100} required onChange={e=>setSession(e.target.value)}/></label>
          <label>结算卡原文<textarea value={raw} maxLength={16000} required rows={6} onChange={e=>setRaw(e.target.value)} placeholder="从【ALL 任务结算卡 v1 · …】开始粘贴"/></label>
          <button type="submit" disabled={busy||!session.trim()||!raw.trim()}>导入卡片</button></form></details>
      <div className="receipt-list-head"><h2 ref={listHeading} tabIndex={-1}>交付记录</h2>
        <div className="receipt-filter" role="group" aria-label="交付范围">
          <button aria-pressed={!data.page.pendingOnly} disabled={busy} onClick={()=>void list(0,false)}>全部交付</button>
          <button aria-pressed={data.page.pendingOnly} disabled={busy} onClick={()=>void list(0,true)}>只看默认评分</button></div></div>
      <p className="receipt-score-stats" aria-label="所有任务最新一版的评分统计">最新交付：默认计分 {data.scoring.defaultedCount} 张 · 你已评分 {data.scoring.humanCount} 张
        {data.scoring.effectiveAverage!==null&&<>　计分均值 {Number(data.scoring.effectiveAverage.toFixed(1))}/100</>}
        {data.scoring.humanAverage!==null&&<>　人工均值 {Number(data.scoring.humanAverage.toFixed(1))}/100</>}</p>
      <small>{data.page.pendingOnly?'默认评分':'全部交付'} · {data.page.total} 张
        {data.page.total>100&&'（显示第 '+(data.page.offset+1)+'–'+(data.page.offset+data.cards.length)+' 张）'}</small>
      {pager('列表前')}
      {!data.cards.length?<p>{data.page.pendingOnly?'没有使用默认评分的交付。选择「全部交付」可以查看其他记录。':'还没有收到卡片。没有记录不代表没有完成任务。'}</p>:
        data.cards.map(c=><Card key={c.id+':'+c.revision} c={c} act={act} busy={busy}/>)}
      {pager('列表后')}
    </>}</>}
  </section>;
}
