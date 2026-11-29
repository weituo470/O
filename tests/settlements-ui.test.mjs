// Real hidden Electron renderer, actual IPC/preload and real files/SQLite.
// Every Agent directory, source and appData path is synthetic and unique.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixtureRule='只使用测试资料。\r\n现有用户指令不能改变。\r\n';
const task='fixture-table-fix',session='synth-session',evidence='隔离样例中的表格打开测试已通过。',reason='只测了合成桌面样例。';
const card=['【ALL 任务结算卡 v1 · '+task+'】','1. 时间：开工未回报；首交 15:07；耗时未回报',
  '2. 自评分：91/100｜'+reason,'3. 消耗 token：主 130；子 0；合计 130（已去重）','4. 结果与证据：'+evidence,
  '5. 人类评分：待你评分','6. 状态与返工：已交付待验收｜0'].join('\n');
async function until(fn,label,limit=8000){
  const end=Date.now()+limit;do{const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,40));}while(Date.now()<end);
  throw Error('UI timeout: '+label);
}
const q=s=>'document.querySelector('+JSON.stringify(s)+')';
const file=fileURLToPath(import.meta.url);
if(!process.versions.electron){
  const {test}=await import('node:test'),{default:electron}=await import('electron');
  test('Electron: model-free rules, inbox delivery, sourced default score, optional human rating and separate acceptance',
    {skip:process.platform!=='win32'},()=>{
    const base=fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(base,{recursive:true});
    const dir=mkdtempSync(join(realpathSync(base),'settlement-fixture-')),home=join(dir,'home'),data=join(dir,'userData');
    const roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local'),codex=join(home,'.codex');
    for(const p of [roaming,local,codex,data,join(roaming,'Claude')])mkdirSync(p,{recursive:true});
    writeFileSync(join(roaming,'Claude','claude_desktop_config.json'),JSON.stringify({preferences:{theme:'dark'},mcpServers:{'keep-fixture':{command:'fixture-only'}}}));
    writeFileSync(join(codex,'AGENTS.md'),fixtureRule,'utf8');
    const r=spawnSync(electron,[file],{windowsHide:true,encoding:'utf8',timeout:65000,env:{
      SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
      HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TEMP:dir,TMP:dir,ALL_SETTLEMENT_QA_ROOT:dir,
    }});
    assert.equal(r.status,0,[r.error?.message,r.stdout,r.stderr].filter(Boolean).join('\n'));
    assert.equal(readFileSync(join(codex,'AGENTS.md'),'utf8'),fixtureRule);
    for(const name of ['settlement-rules-wide','settlement-card-narrow','settlement-inbox']){
      const bytes=readFileSync(join(dir,name+'.png'));assert.equal(bytes.readUInt32BE(0),0x89504e47);assert.ok(bytes.length>8000);
    }
    console.log('Synthetic task settlement test workspace: '+dir);
  });
}else{
  const {app}=await import('electron');
  async function run(){
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    const {grokCacheFileName}=await import('../dist/desktop/main/sources/grokbot.mjs');
    const dir=process.env.ALL_SETTLEMENT_QA_ROOT,home=join(dir,'home'),policyFile=join(home,'.codex','AGENTS.md');
    assert.equal(home,process.env.USERPROFILE);assert.equal(home,process.env.HOME);
    configureDesktop(join(dir,'userData'));
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
    const fixtureCalls=[],copies=[];
    const grokRoot=join(dir,'synthetic-grok'),grokCache=join(grokRoot,'sand-client-persistence');
    mkdirSync(grokCache,{recursive:true});
    const grokPut=(key,version,value)=>writeFileSync(join(grokCache,grokCacheFileName('sand.client.slice.'+key)),JSON.stringify({schemaVersion:version,value}));
    grokPut('client-meta.account-slot',1,'owner-fixture');
    const own='account.owner-fixture.',bot='synthetic-bot',thread='root-chat';
    const rosterRows=[{id:bot,name:'O 评分测试',origin:'user',visibility:'owner',viewerIsOwner:true,isGroup:false,memberIds:[],viewerSessionId:thread},
      {id:'group',name:'合成群聊',origin:'user',visibility:'owner',viewerIsOwner:true,isGroup:true,memberIds:[],viewerSessionId:'group-chat'}];
    grokPut(own+'roster.last-roster',4,{rows:rosterRows});
    const port={register(){return false;},unregister(){}};
    const {win}=await startDesktop({sources:[{provider:'grokbot',profile:'test',root:grokRoot}],policyHome:home,show:false,shortcutPort:port,stewardShortcutPort:port,io:{writeClipboard:s=>copies.push(s)},
      stewardModels:{options:[],defaultModel:null,catalogNote:'隔离目录。'},stewardEngine:async b=>{
        fixtureCalls.push([b.question,b.settlementRule]);return {reply:b.question.includes('纯测试的表格')?'合成产物完成。\n\n'+card.replace(task,b.question.includes('再次')?'fixture-disabled':'fixture-steward'):'普通问候，不出卡。',sessionKey:null};
      }});
    // Present a composited, fully transparent, noninteractive fixture to render
    // and run the ordinary visible-window poll. Never take focus or input.
    win.setSkipTaskbar(true);win.setFocusable(false);win.setIgnoreMouseEvents(true);win.setOpacity(0);win.setContentSize(1380,900);win.showInactive();
    const js=s=>win.webContents.executeJavaScript(s),rpc=c=>js('window.allDesktop.settlements('+JSON.stringify(c)+')');
    const getText=s=>js(q(s)+'?.innerText??""');
    const shot=async name=>{
      await js('Promise.race([new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))),new Promise(ok=>setTimeout(ok,400))])');
      win.webContents.invalidate();await new Promise(ok=>setTimeout(ok,180));
      const image=await win.webContents.capturePage();assert.ok(!image.isEmpty());
      const bytes=image.toPNG();assert.ok(bytes.length>8000,'composited image contains rendered page content');
      writeFileSync(join(dir,name+'.png'),bytes);
    };
    const has=s=>js('Boolean('+q(s)+'?.checkVisibility({contentVisibilityAuto:true,visibilityProperty:true}))');
    const click=s=>js('(()=>{const el='+q(s)+';if(!el?.getClientRects().length||el.disabled)throw Error("unavailable: "+'+JSON.stringify(s)+');el.click();})()');
    const clickText=(scope,label)=>until(()=>js('(()=>{const el=Array.from(document.querySelectorAll('+JSON.stringify(scope)+')).find(e=>e.textContent.trim()==='+JSON.stringify(label)+'&&e.getClientRects().length); if(!el||el.disabled)return false;el.click();return true;})()'),'enabled action: '+label);
    const change=(sel,value)=>js('(()=>{const el='+q(sel)+';const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:el instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,"value").set.call(el,'+JSON.stringify(value)+');el.dispatchEvent(new Event(el instanceof HTMLSelectElement?"change":"input",{bubbles:true}));})()');
    const policies='.receipt-policies',article='.receipt[data-task="'+task+'"]';
    await until(()=>has('.more-nav > summary'),'navigation ready');await click('.more-nav > summary');
    await clickText('.more-menu button','任务结算卡');await until(()=>has(policies),'rule coverage UI');
    const initial=await rpc({op:'status'});
    assert.equal(initial.total,0);
    assert.equal(initial.policies.find(p=>p.id==='codex').path,policyFile);
    for(const p of initial.policies.filter(p=>p.path)){const rel=relative(home,p.path);assert.ok(rel&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel));}
    assert.equal(initial.policies.find(p=>p.id==='codex').status,'available');
    assert.equal(initial.policies.find(p=>p.id==='claude').status,'manual');assert.equal(initial.policies.find(p=>p.id==='grokbot').status,'manual');
    assert.ok(initial.sources.every(s=>!s.enabled));
    assert.ok(initial.inboxes.some(b=>b.provider==='grokbot')&&initial.inboxes.some(b=>b.provider==='claude'));
    assert.ok(initial.inboxes.every(b=>!b.enabled&&b.received===0));
    const coverage='details.receipt-coverage';
    assert.ok(await js(q(coverage)+'.open'));await click(coverage+' > summary');
    assert.ok(!(await js(q(coverage)+'.open')));assert.ok(!(await has(policies+' button')),'policy buttons hidden while collapsed');
    await click(coverage+' > summary');await until(()=>has(policies+' button'),'expanded controls');
    await click('.receipt-actions .receipt-primary');
    await until(()=>js(q(policies)+'.innerText.includes("已写入规则")'),'policy written');
    assert.match(readFileSync(policyFile,'utf8'),/ALL:TASK-SETTLEMENT:BEGIN/);assert.ok(readFileSync(policyFile,'utf8').startsWith(fixtureRule));
    await js(q('#workspace-pane')+'.scrollTo(0,0)');await shot('settlement-rules-wide');
    const row=name=>'Array.from(document.querySelectorAll(".receipt-policies li")).find(e=>e.querySelector("strong").textContent==='+JSON.stringify(name)+')';
    await js(row('Codex')+'.querySelector("button").click()');
    await until(()=>js(row('Codex')+'.innerText.includes("可自动配置")'),'Codex rule removed');
    assert.equal(readFileSync(policyFile,'utf8'),fixtureRule);
    assert.ok((await rpc({op:'status'})).sources.every(s=>!s.enabled),'writing rule does not authorize reading transcripts');
    await click('.receipt-tabs button:nth-child(2)');
    const importSummary='details:has(.receipt-import) > summary';
    await until(()=>has(importSummary),'manual import view');
    await click(importSummary);
    await until(()=>has('.receipt-import textarea'),'paste control shown');
    await change('.receipt-import select','grokbot');await change('.receipt-import input',session);await change('.receipt-import textarea',card);
    await click('.receipt-import button');await until(()=>has(article),'received card');
    const before=await getText(article);assert.match(before,/Grok Bot.*手工导入/);assert.ok(before.includes(evidence)&&before.includes('130'));
    assert.ok(before.includes(reason)&&before.includes('91/100')&&before.includes('默认同自评（非人工评价）'),'score and its default source are visible without a human action');
    const defaultCard=(await rpc({op:'status'})).cards[0];
    assert.equal(defaultCard.humanScore,null);assert.equal(defaultCard.effectiveScore,91);assert.equal(defaultCard.status,'delivered');
    const stats=()=>getText('.receipt-score-stats');
    assert.match(await stats(),/默认计分 1 张 · 你已评分 0 张/);assert.ok(!(await stats()).includes('人工均值'));
    await clickText('.app-nav button','主线');
    await until(()=>has('[data-testid="flow-page"]'),'go to main workspace');
    assert.ok(!(await has('.receipt-badge')),'a default score does not create a rating reminder');
    await click('.more-nav > summary');await clickText('.more-menu button','任务结算卡');
    await until(()=>has(policies),'settlement menu remains available');await click('.receipt-tabs button:nth-child(2)');
    await clickText('.receipt-filter button','只看默认评分');await until(()=>has(article),'filter reaches default scores');
    // Capture an actual compact card showing the fallback. Collapse the
    // steward using its normal control so the live workspace remains visible.
    if(await js(q('.steward-entry')+'.getAttribute("aria-expanded")==="true"'))await click('.steward-entry');
    win.setContentSize(580,810);
    await until(()=>js('innerWidth<=582'),'narrow responsive viewport');
    await js(q(article)+'.scrollIntoView({block:"center",behavior:"instant"})');
    assert.ok(await js('document.documentElement.scrollWidth<=innerWidth+2'),'no horizontal page overflow');
    await shot('settlement-card-narrow');
    await click(article+' .receipt-rating > summary');
    assert.equal(await js(q(article+' input')+'.value'),'','default is never prefilled as human feedback');
    assert.equal(await js(q(article+' select')+'.value'),'','do not silently change acceptance');
    await change(article+' input','0');await click(article+' button[type=submit]');
    await until(async()=>!(await has(article))&&(await getText('.receipt-page')).includes('没有使用默认评分的交付'),'manually rated task removed from default filter');
    win.setContentSize(1380,900);
    await clickText('.receipt-filter button','全部交付');await until(async()=>(await getText(article+' .receipt-scores')).includes('0/100'),'0/100 is human feedback');
    assert.match(await getText(article+' .receipt-scores'),/你已评分/);assert.match(await stats(),/人工均值 0\/100/);
    assert.equal((await rpc({op:'status'})).cards[0].status,'delivered','rating alone did not change status');
    await click(article+' .receipt-rating > summary');await change(article+' input','91');await change(article+' select','rework');await click(article+' button[type=submit]');
    await until(async()=>(await getText(article+' .receipt-scores')).includes('91/100')&&(await getText(article)).includes('需返工'),'human may explicitly set the same score and request rework');
    assert.ok((await getText(article+' .receipt-scores')).includes('你已评分'));assert.match(await stats(),/默认计分 0 张 · 你已评分 1 张/);
    await change(article+' input','0');await click(article+' button[type=submit]');
    await until(async()=>(await getText(article+' .receipt-scores')).includes('0/100'),'can revise human feedback to zero');
    const after=await getText(article);assert.ok(after.includes('91/100')&&after.includes(reason)&&after.includes('需返工'));
    if(!(await has('.receipt-import textarea')))await click(importSummary);
    await change('.receipt-import select','grokbot');await change('.receipt-import input',session);
    await change('.receipt-import textarea',card);await click('.receipt-import button');
    await until(async()=>(await getText('.receipt-notice')).includes('没有重复保存'),'duplicate import');
    const final=await rpc({op:'status'});assert.equal(final.total,1);assert.equal(final.cards[0].profile,'grokbot');assert.equal(final.cards[0].provider,'manual');
    assert.equal(final.cards[0].humanScore,0);assert.equal(final.cards[0].status,'rework');assert.ok(final.sources.every(s=>!s.enabled));
    assert.equal(fixtureCalls.length,0,'all UI action and rating paths are model-free');
    assert.equal(final.policies.find(p=>p.id==='steward').status,'installed');
    const send=t=>js('window.allDesktop.steward('+JSON.stringify({op:'send',text:t})+')');
    await send('写一句合成的晚安话。');
    assert.equal((await rpc({op:'status'})).total,1,'ordinary assistant response did not emit a receipt');
    await send('请完成这个纯测试的表格。');
    const auto=(await rpc({op:'status'})).cards.find(c=>c.provider==='steward');
    assert.ok(auto);assert.equal(auto.taskKey,'fixture-steward');assert.equal(auto.humanScore,null);
    await rpc({op:'policy',id:'steward',enabled:false});
    await send('请再次生成纯测试的表格。');
    assert.deepEqual(fixtureCalls.map(x=>x[1]),[true,true,false],'only a local test double ran, never a remote model');
    assert.equal((await rpc({op:'status'})).total,2);
    await click('.receipt-tabs button:first-child');
    const sel='#receipt-inbox-agent',box='.receipt-inbox-detail',btn=box+' button';
    const claudeCfg=join(home,'AppData','Roaming','Claude','claude_desktop_config.json'),getCfg=()=>JSON.parse(readFileSync(claudeCfg,'utf8'));
    const initialCfg=getCfg();
    await until(()=>has(sel),'enrollment tab');await change(sel,'grokbot');
    await until(()=>has('[data-inbox=grokbot]'),'Grok Bot selected');
    await clickText(btn,'开启此收件箱');
    await until(async()=>(await getText(box)).includes('等待首张卡'),'open is not a delivery');
    assert.ok(!(await getText(box)).includes('Claude 投递工具'));
    await clickText(btn,'复制投递说明');await until(()=>copies.length>0,'intercepted delivery setup text');
    const enabled=(await rpc({op:'status'})).inboxes.find(b=>b.provider==='grokbot');
    const rel=relative(dir,enabled.path);assert.ok(enabled.enabled&&rel&&!isAbsolute(rel)&&!rel.startsWith('..'));
    assert.ok(copies.at(-1).includes(enabled.path),'only fixture enrollment paths appear in the instructions');
    await click(box+' summary');await clickText(btn,'复制 MCP 配置');await until(()=>copies.length===2,'copied MCP snippet via injected clipboard only');
    const configSnippet=JSON.parse(copies[1]);assert.ok(configSnippet.mcpServers);
    const pushTask='fixture-push-e2e',ncard=card.replace(task,pushTask);
    const push=(contents)=>writeFileSync(join(enabled.path,randomUUID()+'.json'),contents,{encoding:'utf8',flag:'wx'});
    const payload=JSON.stringify({v:1,session_id:'fixture-remote-id',card:ncard});push(payload);push(payload);
    push(JSON.stringify({v:1,session_id:'fixture-remote-id',card:ncard.replace('待你评分','100/100')}));
    await clickText('.receipt-inboxes button','检查投递');
    await until(async()=>(await getText(box)).includes('已入账 1 版 · 已隔离 1 份'),'two duplicates and a forged human score result in one valid card');
    assert.ok((await rpc({op:'status'})).sources.every(s=>!s.enabled),'file or MCP delivery never enrolls chat-log readers');
    await js(q('.receipt-inboxes')+'.scrollIntoView({block:"start",behavior:"instant"})');await shot('settlement-inbox');
    await clickText(btn,'查看交付记录');const pushed='.receipt[data-task="'+pushTask+'"]';await until(()=>has(pushed),'direct inbox receipt');
    assert.match(await getText(pushed),/Grok Bot · 专属收件箱投递/);assert.ok((await getText(pushed)).includes('91/100')&&(await getText(pushed)).includes('默认同自评'));
    assert.equal((await rpc({op:'status'})).cards.find(c=>c.taskKey===pushTask).humanScore,null);
    await click('.receipt-tabs button:first-child');await until(()=>has(sel),'configure desktop connector');await change(sel,'claude');
    await until(()=>has('[data-inbox=claude]'),'Claude selected');await clickText(btn,'开启此收件箱');
    await until(()=>has('[data-inbox=claude] .receipt-connect button:not(:disabled)'),'only enabled inbox can install');
    await clickText(btn,'配置 Claude 投递工具');
    await until(async()=>(await getText(box)).includes('Claude 投递工具已配置'),'connector configuration is confirmed');
    assert.deepEqual(getCfg().mcpServers['keep-fixture'],initialCfg.mcpServers['keep-fixture']);assert.deepEqual(getCfg().preferences,initialCfg.preferences);
    assert.equal((await rpc({op:'status'})).inboxes.find(b=>b.provider==='claude').received,0,'configuration does not count as an observed card');
    await click(box+' summary');await clickText(btn,'移除 Claude 投递工具');
    await until(()=>has('[data-inbox=claude] .receipt-connect button:not(:disabled)'),'removed owned connector');
    assert.deepEqual(getCfg(),initialCfg);
    await clickText(btn,'停用此收件箱');await until(async()=>(await getText(box)).includes('收件箱未开启'),'stopped accepting delivery');
    // Seed 101 distinctly dated synthetic deliveries. The oldest pending card is
    // behind the first 100 in full history. No remote Agent or account is used.
    const {DatabaseSync}=await import('node:sqlite');
    const {TaskSettlementStore}=await import('../dist/desktop/main/task-settlement.mjs');
    const local=new DatabaseSync(join(dir,'userData','settlement.sqlite')),store=new TaskSettlementStore(local),start=Date.now()+1000;
    for(let i=0;i<101;i++){
      const taskKey='fixture-page-'+String(i).padStart(3,'0');
      const d=store.capture({provider:'manual',profile:'other',nativeId:'fixture-pages',eventId:'fixture-'+i,role:'assistant',final:true,at:start+i,text:card.replace(task,taskKey)});
      assert.ok(d?.inserted);
      if(i)store.rate(d.id,80,'accepted',1);
    }
    local.close();await click('.receipt-tabs button:nth-child(2)');await clickText('.receipt-filter button','全部交付');
    const first='.receipt[data-task="fixture-page-100"]',old='.receipt[data-task="fixture-page-000"]';
    await until(()=>has(first),'latest card in first 100');assert.ok(!(await has(old)));
    await clickText('.receipt-pager button','下一页');await until(()=>has(old),'older than newest 100 is still accessible');
    assert.ok(!(await has(first)));await clickText('.receipt-pager button','上一页');await until(()=>has(first),'previous page reopens');
    await clickText('.receipt-filter button','只看默认评分');await until(()=>has(old),'old default-scored task visible without paging');
    assert.ok(!(await has(first)));
    await click(old+' .receipt-rating > summary');await clickText(old+' [aria-label="一键评分"] button','100 · 直接可用');await until(async()=>!(await has(old)),'manually rated task leaves the default filter');
    const latest=await rpc({op:'status'});assert.ok(latest.page.pendingOnly);assert.equal(latest.page.total,2);assert.equal(latest.total,104);
    assert.equal(fixtureCalls.length,3,'connector checks, pushes and scoring do not ask models');
    await clickText('.receipt-filter button','全部交付');
    assert.equal((await rpc({op:'status'})).grokAuto.enabled,false,'title source and push inbox do not enable original-chat ratings');
    const grokBox='.receipt-grok-auto';
    await clickText(grokBox+' button','选择私人 Bot');
    await until(()=>has(grokBox+' select'),'only opted-in roster exposed');
    assert.deepEqual(await js('[...document.querySelector(".receipt-grok-auto select").options].map(x=>x.value)'),['',bot]);
    await change(grokBox+' select',bot);await clickText(grokBox+' button','只采集之后的新消息');
    await until(async()=>(await rpc({op:'status'})).grokAuto.enabled,'future-only permission stored');
    const grant=(await rpc({op:'status'})).grokAuto;
    // Keep the pilot card ahead of the predictive timestamps used by the pagination fixtures.
    const ratingId='fixture-grok-live',at=Math.max(grant.since+1,start+150);
    const testCard=card.replace(task,ratingId).replace('91/100','88/100');
    grokPut(own+'transcript.replicas.'+bot,1,{sessionId:thread,persistedAt:at+5,acceptedSequenceHint:4,entries:[
      {kind:'send-message',id:'old',seq:1,timestampMs:at-8000,message:{type:'text',content:testCard.replace(ratingId,'fixture-grok-before-grant')}},
      {kind:'message',role:'user',id:'request',seq:2,timestampMs:at,content:'合成测试'},
      {kind:'send-message',id:'delivery',seq:3,timestampMs:at+2,message:{type:'text',content:testCard}},
      {kind:'message',role:'user',id:'rating',seq:4,timestampMs:at+4,content:'我给你90分，按你的方案执行'},
    ]});
    await clickText('.receipt-actions button','检查新结算卡');
    const gcard='.receipt[data-task="'+ratingId+'"]';
    await until(async()=> (await getText(gcard)).includes('人工评分 · 来自 Grok Bot 原会话'),'real renderer shows original-chat score');
    const g=(await rpc({op:'status'})).cards.find(c=>c.taskKey===ratingId);
    assert.deepEqual([g.selfScore,g.humanScore,g.effectiveScore,g.status,g.revision],[88,90,90,'delivered',1]);
    assert.ok(!(await rpc({op:'status'})).cards.some(c=>c.taskKey==='fixture-grok-before-grant'));
    await js(q(gcard)+'.scrollIntoView({block:"center",behavior:"instant"})');await shot('settlement-grok-rating');
    await click(gcard+' .receipt-rating summary');await clickText(gcard+' button','撤销原会话评分');
    await until(async()=> (await getText(gcard)).includes('默认同自评'),'undo restores only default');
    await clickText(grokBox+' button','停止自动收集');
    await until(async()=>!(await rpc({op:'status'})).grokAuto.enabled,'stop retains existing card');
    app.quit();
  }
  void run().catch(e=>{console.error(e);app.exit(1);});
}
