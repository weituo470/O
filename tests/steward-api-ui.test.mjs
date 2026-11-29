import assert from 'node:assert/strict';
import {writeFileSync,readFileSync,mkdirSync,mkdtempSync} from 'node:fs';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const self=fileURLToPath(import.meta.url);
const keys={deepseek:'fixture-deep-key-900',custom:'fixture-custom-key-901',claude:'fixture-claude-key-902'};
const privateMarker='SYNTHETIC-USER-PROFILE-SECRET';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
if(!process.versions.electron){
  const {default:bin}=await import('electron');
  test('Windows Electron: clean offline profile, real UI and OS secret storage; three contract routes survive restart', {timeout:85000,skip:process.platform!=='win32'},async()=>{
    const calls=[];
    const http=createServer(async(req,res)=>{
      try{
        const chunks=[];for await(const c of req)chunks.push(c);
        const body=JSON.parse(Buffer.concat(chunks));
        const mode=req.url.startsWith('/deep/')?'deepseek':req.url.startsWith('/claude/')?'claude':'custom';
        const sample=body.messages[0].content;
        calls.push({mode,path:req.url,headers:req.headers,body,sample});
        const expected=mode==='claude'?keys.claude:'Bearer '+keys[mode];
        if((mode==='claude'?req.headers['x-api-key']:req.headers.authorization)!==expected){
          res.writeHead(401,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:keys[mode]}}));return;
        }
        const text=typeof sample==='string'&&sample.startsWith('Connectivity check')?'OK':JSON.stringify({reply:'已连通 '+mode,sessionKey:null});
        res.writeHead(200,{'content-type':'application/json'});
        res.end(JSON.stringify(mode==='claude'?{model:'claude-fixture-actual',content:[{type:'text',text}],stop_reason:'end_turn'}:
          {model:body.model,choices:[{message:{content:text},finish_reason:'stop'}]}));
      }catch{res.writeHead(500).end();}
    });
    http.listen(0,'127.0.0.1');await once(http,'listening');
    try{
      const dir=fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(dir,{recursive:true});
      const root=mkdtempSync(join(dir,'steward-api-')),home=join(root,'EmptyHome'),roam=join(home,'Roaming'),local=join(home,'Local');
      for(const p of [roam,local])mkdirSync(p,{recursive:true});
      for(const phase of ['setup','restart']){
        const child=spawn(bin,[self],{windowsHide:true,env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,
          HOME:home,USERPROFILE:home,APPDATA:roam,LOCALAPPDATA:local,TEMP:root,TMP:root,O_API_QA_ROOT:root,O_API_QA_PHASE:phase,O_API_QA_PORT:String(http.address().port)},
          stdio:['ignore','pipe','pipe']});
        let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',v=>{output+=v.toString();});
        const deadline=setTimeout(()=>child.kill(),38000);
        try{const [code]=await once(child,'close');assert.equal(code,0,output);}finally{clearTimeout(deadline);}
      }
      const ok=(mode,path)=>calls.some(c=>c.mode===mode&&c.path===path);
      assert.ok(ok('deepseek','/deep/chat/completions'));assert.ok(ok('custom','/openai/v1/chat/completions'));assert.ok(ok('claude','/claude/v1/messages'));
      assert.equal(calls.filter(c=>typeof c.sample==='string'&&c.sample.startsWith('Connectivity check')).length,4);
      assert.ok(calls.filter(c=>typeof c.sample==='string'&&c.sample.startsWith('Connectivity check')).every(c=>!JSON.stringify(c.body).includes(privateMarker)));
      assert.equal(calls.filter(c=>c.body.model==='claude-fixture-vision'&&Array.isArray(c.sample)).length,1);
      const imageCall=calls.find(c=>Array.isArray(c.sample));
      assert.equal(imageCall.sample[1].source.media_type,'image/png');
      assert.equal(Buffer.from(imageCall.sample[1].source.data,'base64').readUInt32BE(0),0x89504e47);
      assert.doesNotMatch(JSON.stringify(imageCall.body),new RegExp(privateMarker));
      assert.ok(calls.some(c=>c.mode==='claude'&&JSON.stringify(c.body).includes(privateMarker)),'sharing must be explicit per connection');
      const config=readFileSync(join(root,'work','steward-api.local.json'),'utf8');
      for(const k of Object.values(keys))assert.ok(!config.includes(k),'no plaintext on disk');
      assert.equal(JSON.parse(config).entries.length,2);
      assert.equal(readFileSync(join(root,'model-settings.png')).readUInt32BE(0),0x89504e47);
      console.log('Isolated Electron QA:',root);
    }finally{http.close();}
  });
}else{
  const {app}=await import('electron');
  async function verify(){
    const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs');
    const {defaultLaunchPorts}=await import('../dist/desktop/main/launch/codex.mjs');
    const root=process.env.O_API_QA_ROOT,host='http://127.0.0.1:'+process.env.O_API_QA_PORT;
    configureDesktop(join(root,'work'));
    app.on('browser-window-created',(_,w)=>{w.show=()=>{};w.focus=()=>{};w.webContents.setBackgroundThrottling(false);});
    let legacyDiscover=0;
    const shortcut={register:()=>false,unregister(){}};
    const {win}=await startDesktop({show:false,sources:[],shortcutPort:shortcut,stewardShortcutPort:shortcut,
      launchPorts:{...defaultLaunchPorts(),discover:async()=>{legacyDiscover++;throw Error('No Codex in test profile');}},
      stewardApiFetch:async(url,init)=>{
        if(url==='https://api.deepseek.com/chat/completions')return fetch(host+'/deep/chat/completions',init);
        if(url==='https://api.anthropic.com/v1/messages')return fetch(host+'/claude/v1/messages',init);
        assert.equal(url,host+'/openai/v1/chat/completions');
        return fetch(url,init);
      }});
    const js=async(fn,...args)=>{
      const r=await win.webContents.executeJavaScript('(async()=>{try{return {value:await ('+fn+')(...'+JSON.stringify(args)+')}}catch(e){return {error:e.message}}})()');
      if(r.error)throw Error(r.error);
      return r.value;
    };
    const command=op=>js(op=>window.allDesktop.steward(op),op);
    const state=()=>command({op:'state'});
    const elements=()=>js(()=>document.body.innerText.slice(-1800));
    const poll=async(fn,err)=>{for(let i=0;i<160;i++){if(await fn())return;await pause(45);}throw Error(err+'\n'+await elements());};
    const find=s=>js(s=>!!document.querySelector(s),s);
    const value=(s,value)=>js((s,value)=>{
      const el=document.querySelector(s);if(!el)throw Error('missing '+s);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
      el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
    },s,value);
    const click=s=>js(s=>{const b=document.querySelector(s);if(!b||b.disabled)throw Error('missing/disabled '+s);b.click();},s);
    const named=name=>poll(()=>js(name=>{
      const b=[...document.querySelectorAll('#steward-api-settings button')].find(x=>(x.getAttribute('aria-label')||x.textContent).trim()===name);
      if(!b||b.matches(':disabled'))return false;
      b.click();return true;
    },name),'missing/disabled '+name);
    const uiOpen=async()=>{await click('.steward-model-trigger');await poll(()=>find('#steward-api-settings'),'API editor opens');};
    const add=async(type,label,model,key,base)=>{
      await named('添加连接');await poll(()=>find('#steward-api-provider'),'create editor');
      await value('#steward-api-provider',type);await value('#steward-api-label',label);
      if(base)await value('#steward-api-base',base);
      await value('#steward-api-model',model);await value('#steward-api-key',key);
    };
    const sent=async(text,provider)=>{
      await value('.steward-footer textarea',text);
      const button='.steward-footer form:has(textarea) button[type=submit]';
      await poll(()=>js(s=>document.querySelector(s)?.disabled===false,button),'chat submit enabled');
      await click(button);
      await poll(async()=>{const m=(await state()).messages.at(-1);return m?.role==='assistant'&&m.origin?.provider===provider;},'API answer: '+provider);
    };
    await poll(()=>js(()=>document.querySelector('.steward-model-trigger')?.disabled===false),'model entry enabled');
    if(process.env.O_API_QA_PHASE==='setup'){
      assert.equal((await state()).api.active,null);
      assert.equal((await command({op:'send',text:'/model'})).messages.at(-1).origin.kind,'local');
      await assert.rejects(command({op:'send',text:'发送一条纯测试文本'}),/添加 API/);
      await command({op:'profile',profile:{address:'QA',about:privateMarker,share:true}});
      await uiOpen();
      assert.equal(await js(()=>document.querySelector('#steward-api-key').type),'password');
      await value('#steward-api-model','deepseek-flash');await value('#steward-api-effort','low');
      await value('#steward-api-key',keys.deepseek);
      await named('测试连接');await poll(async()=>/测试通过/.test(await elements()),'DeepSeek test');
      assert.equal((await state()).api.connections.length,0,'test does not save');
      await named('保存并设为默认');
      await poll(async()=>!!(await state()).api.active,'DeepSeek default');
      await named('完成');await sent('请回一条 DeepSeek 测试消息','deepseek');
      const deep=(await state()).api.connections[0];
      await uiOpen();
      await add('openai-compatible','自定义测试','vendor/gateway-text:free','fixture-wrong-key',host+'/openai/v1');
      await named('测试连接');await poll(async()=>/拒绝了 API Key/.test(await elements()),'incorrect URL key shows actionable error');
      assert.ok(!(await elements()).includes(keys.custom));
      await value('#steward-api-key',keys.custom);
      await named('测试连接');await poll(async()=>/测试通过/.test(await elements()),'custom test');
      await named('仅保存');
      await poll(async()=>await find('[aria-label="设为默认：自定义测试"]'),'saved but not default');
      assert.equal((await state()).api.active,deep.id);
      await named('设为默认：自定义测试');await named('完成');
      await assert.rejects(command({op:'send',text:'旧窗口不能误发的句子',destination:{route:deep.id,revision:deep.revision}}),/默认模型已更改/);
      await sent('请回一条网关测试消息','openai-compatible');
      await uiOpen();
      await add('anthropic','Claude 测试','claude-fixture-vision',keys.claude);
      await js(()=>document.querySelector('.steward-api-checks input').click());
      await named('测试连接');await poll(async()=>/测试通过/.test(await elements()),'Claude test');
      await named('保存并设为默认');
      await poll(async()=>{const s=await state();return s.api.connections.at(-1)?.id===s.api.active;},'Claude default');
      await poll(()=>find('[aria-label="编辑：Claude 测试"]'),'all connections in list');
      win.setIgnoreMouseEvents(true);win.setSkipTaskbar(true);win.setOpacity(0);win.showInactive();
      await pause(220);
      const image=await win.webContents.capturePage();
      writeFileSync(join(root,'model-settings.png'),image.toPNG());
      await named('完成');
      await js(async()=>{
        const canvas=document.createElement('canvas');canvas.width=160;canvas.height=100;
        const ctx=canvas.getContext('2d');ctx.fillStyle='#4162bf';ctx.fillRect(0,0,160,100);ctx.fillStyle='white';ctx.fillText('BLUE FIXTURE',15,47);
        const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));
        const dt=new DataTransfer();dt.items.add(new File([blob],'fixture.png',{type:'image/png'}));
        document.querySelector('.steward-footer textarea').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
      });
      await poll(()=>find('.steward-footer .steward-media-thumb img'),'Claude image attached');
      await sent('请查看这张合成图并回答','anthropic');
      assert.match(await js(()=>document.querySelector('.steward-message.assistant:last-child .steward-message-source').textContent),/Claude API.*claude-fixture-actual/);
    }else{
      const s=await state();assert.equal(s.api.connections.length,3);assert.equal(s.api.active,s.api.connections[2].id);
      assert.ok(s.messages.some(m=>m.origin?.provider==='anthropic'));
      assert.doesNotMatch(JSON.stringify(s),/fixture-(?:deep|custom|claude)-key/);
      await uiOpen();await named('编辑：Claude 测试');await poll(()=>find('#steward-api-key'),'edit restores meta only');
      assert.equal(await js(()=>document.querySelector('#steward-api-key').value),'');
      await js(()=>document.querySelectorAll('.steward-api-checks input')[1].click());
      await named('保存修改');await poll(async()=> (await state()).api.connections.at(-1).shareContext,'context explicitly enabled');
      await named('完成');await sent('请回一条同意附带上下文的测试消息','anthropic');
      await uiOpen();await named('编辑：Claude 测试');
      await poll(()=>find('.steward-api-quiet'),'delete available');await named('删除这条连接');await named('确认删除');
      await poll(async()=> (await state()).api.active===null,'remove active without fallback');
    }
    assert.equal(legacyDiscover,0,'no Codex discovery via any API route');
    app.quit();
  }
  verify().catch(e=>{console.error(e.stack);app.exit(1);});
}
