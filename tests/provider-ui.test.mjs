// Real Electron renderer/preload/worker and provider adapters. Windows app
// discovery, dispatch and clipboard ports are fakes: no source app is started.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const script=fileURLToPath(import.meta.url), root=dirname(dirname(script));
function put(path, body) { mkdirSync(dirname(path),{recursive:true});writeFileSync(path,body); }
function base32(s) {
  const bits=[...Buffer.from(s)].map(v=>v.toString(2).padStart(8,'0')).join('');
  return bits.match(/.{1,5}/g).map(chunk=>'abcdefghijklmnopqrstuvwxyz234567'[parseInt(chunk.padEnd(5,'0'),2)]).join('')+'.blob';
}
function createSources(base) {
  const cwd=join(base,'项目'), grok=join(base,'grok'),dsh=join(base,'dsh');
  const ids={d1:randomUUID(),d2:randomUUID(),g1:randomUUID(),g2:randomUUID()};
  mkdirSync(cwd,{recursive:true});
  const at=Date.UTC(2026,10,24,1), slot='synthetic-test';
  function sessionDsh(id,title,offset) {
    const lines=[{type:'session',version:4,id:'session-'+id,cwd,createdAt:at+offset}];
    if(title)lines.push({type:'session/title',seq:0,time:at+offset,data:{title}});
    put(join(dsh,'sessions','synthetic','session-'+id,'session.v4.jsonl'),lines.map(r=>JSON.stringify(r)).join('\n')+'\n');
  }
  sessionDsh(ids.d1,'开发地点索引接口',1);sessionDsh(ids.d2,'调试同步接口',2);
  const blob=(key,value)=>put(join(grok,'sand-client-persistence',base32(key)),JSON.stringify({schemaVersion:1,value}));
  blob('sand.client.slice.client-meta.account-slot',slot);
  for (const [id,offset] of [[ids.g1,3],[ids.g2,4]]) {
    blob('sand.client.slice.account.'+slot+'.transcript.replicas.'+id,{
      ...(offset===4 ? {precedingTimestampMs:at-80}:{}),
      entries:[{kind:'message',role:'user',timestampMs:at+offset,content:'fixture body, not a locator'}],
    });
  }
  return {ids,configs:[{provider:'dsh',profile:'dsh-fixture',root:dsh},{provider:'grokbot',profile:'grok-fixture',root:grok}]};
}
async function probe() {
  const {app}=await import('electron');
  const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
  const {grokBotContinuation}=await import('../dist/desktop/main/launch/grokbot.mjs');
  const {dshContinuation}=await import('../dist/desktop/main/launch/dsh.mjs');
  const base=process.env.ALL_PROVIDER_UI, preview=process.env.ALL_PROVIDER_PREVIEW==='1';
  const withBridge=process.env.ALL_PROVIDER_BRIDGE==='1';
  assert.ok(base&&resolve(base)===base);
  const {ids,configs}=createSources(base), opens=[],copies=[],logs=[];
  const grokHome=configs.find(x=>x.provider==='grokbot').root, exe=join(base,'never-launched.exe');
  const dshHome=configs.find(x=>x.provider==='dsh').root;
  const grokPorts={
    inspect:async()=>({desktopRoot:grokHome,executable:exe}),
    rootMatches:(a,b)=>a===grokHome && b===grokHome,
    launch:async(path,uri)=>{
      assert.equal(path,exe);const id=[ids.g1,ids.g2].find(x=>uri==='grokbot://app/v1/agent?id='+x);
      assert.ok(id,'exact, supported Bot URI');opens.push({provider:'grokbot',id});return id===ids.g1;
    },
  };
  const select=async(path,current)=>{
    assert.ok(current());const id=[ids.d1,ids.d2].find(x=>path===join(dshHome,'sessions','synthetic','session-'+x,'session.v4.jsonl'));
    assert.ok(id,'only selected original synthetic file');logs.push(id);return id===ids.d1;
  };
  configureDesktop(join(base,'workspace'));
  const {win,refresher}=await startDesktop({show:false,[preview?'fixtureSources':'sources']:configs,
    io:{writeClipboard:text=>copies.push(text)},shortcutPort:{register:()=>true,unregister:()=>{}},
    launchPorts:{roots:{programFiles:'C:\\dummy',windows:'C:\\dummy'},directoryExists:()=>true,
      discover:()=>{throw Error('unexpected Codex discovery');},openTerminal:()=>{throw Error('unexpected Codex launch');},
      grokBot:(s,t,a,c)=>grokBotContinuation(s,t,a,c,grokPorts),dsh:(s,t,a,c)=>dshContinuation(s,t,a,c,select,
        withBridge?{eligible:r=>r===dshHome,installed:async()=>true,open:async(r,raw,ok)=>{
          const id=[ids.d1,ids.d2].find(k=>raw==='session-'+k);assert.ok(id && ok());opens.push({provider:'dsh',id});
          return id===ids.d1?'selected':'unconfirmed';}}:undefined)},
  });
  assert.equal(await refresher.refresh(),true);
  const call=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')');
  const wait=async (fn,label)=>{
    for(let i=0;i<120;i++){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,45));}
    throw Error('UI missing: '+label+'; page: '+await call(()=>document.body.innerText.slice(0,1800)));
  };
  await wait(()=>call(()=>{const b=[...document.querySelectorAll('.app-nav button')].find(e=>e.textContent==='手边');if(b)b.click();return !!b;}),'hand nav');
  await wait(()=>call(()=>document.querySelectorAll('.hand-page .item-entry').length===4),'four genuine indexed source rows');
  let tested=0;
  for(const [provider,id,match] of [['dsh',ids.d1,'开发地点索引接口'],['grokbot',ids.g1,ids.g1.slice(-8)],
    ['grokbot',ids.g2,ids.g2.slice(-8)],['dsh',ids.d2,'调试同步接口']]) {
    const wasOpens=opens.length, wasCopies=copies.length, wasLogs=logs.length;
    const trigger=await call(m=>{
      const el=[...document.querySelectorAll('.hand-page .item-entry')].find(e=>e.textContent.includes(m));
      if(!el)throw Error('missing locator row: '+m);
      const label=el.innerText;el.click();return label;
    },match);
    assert.ok(!trigger.includes('复制'), 'primary is not just a clipboard command');
    assert.ok(trigger.includes(preview?'预览会话定位':provider==='grokbot'?'定位这个 Bot':'在 DSH 打开原会话'),'honest primary label');
    const card=await wait(()=>call(id=>{const el=[...document.querySelectorAll('[data-testid=session-locator]')].find(e=>e.querySelector('code')?.textContent===id);
      return el?.closest('li')?.innerText;},id),'provider locator');
    assert.ok(card.includes(provider==='dsh'?'DeepSeek Harness':'Grok Bot'));
    assert.match(card, /最近活动/); assert.match(card,/2026/); assert.match(card,/记录范围/);
    assert.ok(!card.includes('fixture body'), 'no transcript');
    assert.equal(copies.length,wasCopies,'initial action did not touch clipboard');
    assert.equal(logs.length,wasLogs,'primary open never dispatches Explorer');
    if(preview) { assert.equal(opens.length,0);assert.match(card,/示例/); }
    else {
      assert.deepEqual(opens.slice(wasOpens),provider!=='dsh'||withBridge?[{provider,id}]:[]);
      if(id===ids.g1){assert.match(card,/仅定位 Bot/);assert.ok(!card.includes('已进入原会话'));}
      if(id===ids.g2){assert.match(card,/本机缓存片段/);assert.ok(!card.includes('已请求定位到这个 Grok Bot'));}
      if(provider==='dsh' && !withBridge){assert.match(card,/未打开原会话/);assert.ok(!card.includes('已请求资源管理器'));}
      if(withBridge && id===ids.d1)assert.match(card,/DSH 已选中原会话/);
      if(withBridge && id===ids.d2){assert.match(card,/没有收到目标会话的确认/);assert.ok(!card.includes('DSH 已选中原会话'));}
      if(provider==='dsh'){
        const text=await call(id=>{
          const el=[...document.querySelectorAll('[data-testid=session-locator]')].find(e=>e.querySelector('code')?.textContent===id);
          const details=el.querySelector('details');details.querySelector('summary').click();
          return details.open ? details.innerText : '';
        },id);
        assert.ok(text.includes(join(dshHome,'sessions','synthetic','session-'+id,'session.v4.jsonl')));
        assert.ok(text.includes('原生 ID：session-'+id),'access exact native metadata without having to copy it');
        await call(id=>{const card=[...document.querySelectorAll('[data-testid=session-locator]')].find(e=>e.querySelector('code').textContent===id);
          const button=card.closest('li').querySelector('[data-testid=hand-reveal-log]');
          if(button?.innerText!=='在资源管理器中查看日志')throw Error('expected explicit log action');button.click();},id);
        await wait(()=>call(({id,ok})=>{
          const card=[...document.querySelectorAll('[data-testid=session-locator]')].find(e=>e.querySelector('code').textContent===id);
          return card.closest('li').innerText.includes(ok?'已请求资源管理器选中日志文件':'未收到资源管理器的选中回执');},{id,ok:id===ids.d1}),'separate log receipt');
        assert.deepEqual(logs.slice(wasLogs),[id]);
        if(withBridge && id===ids.d1)assert.match(await call(()=>document.querySelector('[data-testid=dsh-native-receipt]').innerText),/上次打开回执.*DSH 已选中/);
      }
    }
    await call(id=>{const card=[...document.querySelectorAll('[data-testid=session-locator]')].find(e=>e.querySelector('code').textContent===id);
      card.closest('li').querySelector('[data-testid=hand-copy]').click();},id);
    await wait(()=>copies.length===wasCopies+1,'explicit fallback reached FAKE clipboard');
    assert.ok(copies.at(-1).includes(id));assert.equal(opens.length,wasOpens+(!preview && (withBridge||provider!=='dsh')?1:0));
    assert.equal(logs.length,wasLogs+(!preview && provider==='dsh'?1:0));
    if(!preview && provider==='dsh')assert.ok(copies.at(-1).includes(join(dshHome,'sessions','synthetic','session-'+id,'session.v4.jsonl')));
    tested++;
  }
  writeFileSync(join(base,'receipt.json'),JSON.stringify({tested,opened:opens.length,copied:copies.length,logs:logs.length}));
  app.quit();
}
if(process.versions.electron){
  const {app}=await import('electron');
  void probe().catch(e=>{console.error(e);app.exit(1);});
}else{
  const {default:test}=await import('node:test');const {default:bin}=await import('electron');
  for(const mode of ['files','demo','bridge'])test('DSH + Grok Bot: locator versus dispatch and explicit copy ('+mode+')',t=>{
    const preview=mode==='demo';
    const folder=realpathSync(tmpdir()),base=mkdtempSync(join(folder,'all-provider-ui-'));
    t.after(()=>{
      assert.ok(dirname(realpathSync(base))===folder && /^all-provider-ui-[A-Za-z0-9]+$/.test(basename(base)));
      try{rmSync(base,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
      catch(e){if(!['EPERM','EBUSY','ENOTEMPTY'].includes(e.code))throw e;t.diagnostic('Isolated TEMP retained: OS locked profile files');}
    });
    const home=join(base,'home'),roaming=join(home,'AppData','Roaming'),local=join(home,'AppData','Local'),temp=join(base,'temp');
    for(const dir of [roaming,local,temp])mkdirSync(dir,{recursive:true});
    const res=spawnSync(bin,[script],{cwd:root,encoding:'utf8',timeout:40000,windowsHide:true,env:{
      SYSTEMROOT:process.env.SYSTEMROOT,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
      HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TMP:temp,TEMP:temp,
      ALL_PROVIDER_UI:base,ALL_PROVIDER_PREVIEW:preview?'1':'0',
      ALL_PROVIDER_BRIDGE:mode==='bridge'?'1':'0',
    }});
    assert.ifError(res.error);assert.equal(res.status,0,res.stderr||res.stdout);
    assert.deepEqual(JSON.parse(readFileSync(join(base,'receipt.json'),'utf8')),{tested:4,opened:preview?0:mode==='bridge'?4:2,copied:4,logs:preview?0:2});
  });
}
