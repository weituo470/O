import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {decodeChatMedia,materializeChatImages} from '../dist/desktop/main/chat-media.mjs';
import {buildPrompt,officialStewardArgs,StewardStore} from '../dist/desktop/main/steward.mjs';
const here=fileURLToPath(import.meta.url);
const example='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
const opts={recent:[],projects:[],question:'look'};
if(!process.versions.electron){
 test('validated media are bounded, only original image bytes go into --image, and history never becomes implicit image input',async()=>{
   const base=new StewardStore(':memory:');
   try{
     for(const bad of ['abc',example.replace(/^./,'Z'),example.slice(0,24),null]){
       assert.throws(()=>decodeChatMedia([{kind:'image',name:'pic.png',png:bad}]));
     }
     assert.throws(()=>decodeChatMedia([{kind:'text',name:'C:\\bad.txt',text:'test'}]));
     assert.throws(()=>decodeChatMedia(Array.from({length:5},()=>({kind:'text',name:'notes.txt',text:'hello'}))));
     const media=decodeChatMedia([{kind:'image',name:'screenshot.png',png:example,preview:example},{kind:'text',name:'notes.txt',text:'AA-QA'}]);
     const root=fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(root,{recursive:true});
     const d=mkdtempSync(join(root,'media-files-'));const input=await materializeChatImages(d,media);
     assert.deepEqual(input,['attachment-1.png']);assert.deepEqual(readFileSync(join(d,input[0])),Buffer.from(example,'base64'));
     const args=officialStewardArgs('reply.json',null,{options:[],defaultModel:null},undefined,input);
     assert.equal(args[args.indexOf('--image')+1],'attachment-1.png');
     assert.doesNotMatch(buildPrompt({...opts,media}),/iVBORw0/u);
     assert.match(buildPrompt({...opts,media}),/AA-QA/u);
     const id=base.queue('test',null,media.map(m=>m.view));base.stopQueued(id);
     assert.deepEqual(base.messages()[0].attachments.map(m=>m.name),['screenshot.png','notes.txt']);
     assert.equal(base.messages()[0].delivery,'interrupted');assert.equal(base.messages(0).length,0);
   }finally{base.db.close();}
 });
 const {default:bin}=await import('electron');
 test('Electron: paste/upload preview, mixed media reaches steward, rich response/copy, stop reply', {skip:process.platform!=='win32',timeout:55000},()=>{
   const parent=fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(parent,{recursive:true});
   const base=mkdtempSync(join(parent,'steward-media-')),home=join(base,'home'),local=join(home,'Local'),roam=join(home,'Roaming');
   for(const p of [local,roam])mkdirSync(p,{recursive:true});
   const r=spawnSync(bin,[here],{windowsHide:true,timeout:47000,encoding:'utf8',env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,HOME:home,USERPROFILE:home,APPDATA:roam,LOCALAPPDATA:local,TEMP:base,TMP:base,ALL_MEDIA_QA:base}});
   assert.ifError(r.error);assert.equal(r.status,0,[r.stdout,r.stderr].join('\n'));
   for(const i of ['draft','answer'])assert.equal(readFileSync(join(base,i+'.png')).readUInt32BE(0),0x89504e47);
   console.log('Media screenshots:',base);
 });
}else{
 const {app}=await import('electron');
 async function probe(){
 const {configureDesktop,startDesktop}=await import('../dist/desktop/main/desktop.mjs'),base=process.env.ALL_MEDIA_QA;
 configureDesktop(join(base,'data'));const seen=[],clipboard=[];let finish;
 const {win}=await startDesktop({show:false,sources:[],policyHome:process.env.USERPROFILE,
  shortcutPort:{register:()=>false,unregister(){}},io:{writeClipboard:text=>clipboard.push(text)},
  stewardModels:{options:[],defaultModel:null,catalogNote:''},stewardEngine:async brief=>{
   seen.push(brief);if(seen.length===2)return new Promise(r=>{finish=r;});
   return {reply:'## 截图检查\n- 可见 **三条路径**\n\n```txt\nTRACE-OK\n```',sessionKey:null};
  }});
 win.webContents.setBackgroundThrottling(false);win.setOpacity(0);win.setIgnoreMouseEvents(true);win.setSkipTaskbar(true);win.showInactive();
 const js=(f,...a)=>win.webContents.executeJavaScript('('+f+')(...'+JSON.stringify(a)+')');
 const poll=async(f,label)=>{for(let i=0;i<175;i++){if(await f())return;await new Promise(r=>setTimeout(r,45));}throw Error('Wait failed for '+label+'\n'+await js(()=>document.body.innerText.slice(-2200)));};
 const clicked=(x,s='button')=>js((x,s)=>{const el=[...document.querySelectorAll(s)].find(b=>!b.disabled&&b.textContent.trim()===x);if(!el)return false;el.click();return true;},x,s);
 const shot=async(name)=>{await new Promise(r=>setTimeout(r,170));const img=await win.webContents.capturePage();writeFileSync(join(base,name+'.png'),img.toPNG());};
 await poll(()=>js(()=>!document.querySelector('.steward-media-tools button')?.disabled&&!!document.querySelector('.steward-media-tools button')),'ready');
 await js(async()=>{
  const canvas=document.createElement('canvas');canvas.width=640;canvas.height=350;
  const g=canvas.getContext('2d');g.fillStyle='#783cc8';g.fillRect(0,0,640,350);g.fillStyle='#fff';g.font='38px sans-serif';g.fillText('VISION QA / 42',28,180);
  const image=await new Promise(r=>canvas.toBlob(r,'image/png'));
  const dt=new DataTransfer();dt.items.add(new File([image],'qa-screenshot.png',{type:'image/png'}));
  document.querySelector('.steward-footer textarea').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
 });
 await poll(()=>js(()=>document.querySelector('.steward-footer .steward-media-thumb img')?.naturalWidth>0),'local image preview');
 await js(()=>{
  const dt=new DataTransfer();dt.items.add(new File(['QA text snippet'],'trace.txt',{type:'text/plain'}));
  document.querySelector('.steward-compose-surface').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
 });
 await poll(()=>js(()=>document.querySelectorAll('.steward-footer .steward-media-list li').length===2),'explicit text drop');
 async function paste(name,delay=false){
  await js(async(name,delay)=>{
    const c=document.createElement('canvas');c.width=64;c.height=36;
    c.getContext('2d').fillRect(0,0,64,36);
    const blob=await new Promise(r=>c.toBlob(r,'image/png'));
    if(delay){const original=window.createImageBitmap;window.createImageBitmap=(...args)=>new Promise((resolve,reject)=>{
      window.finishDecoding=()=>{window.createImageBitmap=original;original.apply(window,args).then(resolve,reject);};
    });}
    const dt=new DataTransfer();dt.items.add(new File([blob],name,{type:'image/png'}));
    document.querySelector('.steward-footer textarea').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
  },name,delay);
 }
 const draftNames=()=>js(()=>[...document.querySelectorAll('.steward-footer .steward-media-label')].map(e=>e.textContent));
 await paste('remove-me.png');await poll(async()=>(await draftNames()).includes('remove-me.png'),'third attachment');
 await paste('keep-preparing.png',true);await poll(()=>js(()=>typeof window.finishDecoding==='function'),'delayed image decode');
 assert.ok(await js(()=>!!document.querySelector('.steward-footer [aria-label="移除 remove-me.png"]:not(:disabled)')),
   'an already selected attachment must remain removable while importing another file');
 win.webContents.debugger.attach('1.3');
 async function physicalRemove(name){
   const point=await js(name=>{const b=document.querySelector('.steward-footer [aria-label="移除 '+name+'"]');
     const r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
     return b.contains(document.elementFromPoint(x,y))?{x,y}:null;
   },name);
   assert.ok(point,'remove has a real clickable target');
   for(const type of ['mousePressed','mouseReleased'])await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
 }
 await physicalRemove('remove-me.png');await poll(async()=>!(await draftNames()).includes('remove-me.png'),'removed during import');
 await js(()=>{window.finishDecoding();delete window.finishDecoding;});
 await poll(async()=>(await draftNames()).includes('keep-preparing.png'),'new image saved after previous removal');
 assert.ok(!(await draftNames()).includes('remove-me.png'),'delayed decode must not restore removed images');
 await js(()=>document.querySelector('.steward-footer [aria-label="查看图片 keep-preparing.png"]').click());
 await poll(()=>clicked('移除此图','.steward-lightbox button'),'remove from preview');
 await poll(async()=>(await draftNames()).length===2,'remove preview leaves only intended files');
 win.webContents.debugger.detach();
 await shot('draft');
 await js(()=>document.querySelector('.steward-footer .steward-media-thumb').click());
 await poll(()=>js(()=>document.querySelector('.steward-lightbox[open] img')?.naturalWidth===640),'full size preview');
 await poll(()=>clicked('关闭','.steward-lightbox button'),'close preview');
 await poll(()=>clicked('发送','.steward-footer button'),'send attachment-only');
 await poll(()=>js(()=>!!document.querySelector('.steward-code')&&!!document.querySelector('.steward-message.user .steward-media-thumb img')),'rich reply and sent preview');
 assert.equal(seen.length,1);assert.equal(seen[0].media.length,2);
 assert.deepEqual(seen[0].media.map(a=>a.view.name),['qa-screenshot.png','trace.txt']);
 assert.equal(seen[0].media[0].png.readUInt32BE(16),640);assert.equal(seen[0].media[1].text,'QA text snippet');
 await poll(()=>clicked('复制代码','.steward-code button'),'copy code');await poll(()=>clipboard[0]==='TRACE-OK','copied exact');
 await shot('answer');
 await paste('dont-restore.png',true);await poll(()=>js(()=>typeof window.finishDecoding==='function'),'new asynchronous paste');
 await poll(()=>clicked('清空附件','.steward-footer button'),'clear even while loading');
 await js(()=>{window.finishDecoding();delete window.finishDecoding;});
 await poll(()=>js(()=>!document.querySelector('.steward-media-tools button').disabled),'discarded image completes');
 assert.deepEqual(await draftNames(),[]);
 assert.equal(await js(()=>document.querySelector('.steward-footer button[type=submit]').disabled),true);
 await js(()=>{const b=document.querySelector('.steward-footer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(b,'等我取消这次回复');b.dispatchEvent(new Event('input',{bubbles:true}));});
 await poll(()=>clicked('发送','.steward-footer button'),'submit followup');
 await poll(()=>seen.length===2&&typeof finish==='function','continuation starts');
 await poll(()=>clicked('停止','.steward-footer button'),'stop is available');
 await poll(()=>js(()=>!![...document.querySelectorAll('.steward-footer button')].find(b=>b.textContent.includes('正在停止'))),'stop request acknowledged');
 finish({reply:'不应该显示',sessionKey:null});
 await poll(()=>js(()=>document.querySelector('.steward-delivery')?.textContent.includes('已中断')),'interrupted original preserved');
 assert.equal(await js(()=>document.body.innerText.includes('不应该显示')),false);
 }
 probe().then(()=>app.quit(),e=>{console.error(e?.stack??e);app.exit(1);});
}
