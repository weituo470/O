// Only the target application and its local account roster are synthetic.
// The Electron chat, intent router, desktop task service, validation, bindings
// and background action loop are the same implementations shipped in O.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {backgroundDesk} from '../../dist/desktop/main/background-desktop.mjs';
import {createDesktopTasks} from '../../dist/desktop/main/desktop-task.mjs';

export function makeStewardDesktopFixture(){
  let screen='menu',draft='',present=false,snapshot=0;
  const id={pid:770,hwnd:771,foreground_process:false};
  const elements=()=>screen==='menu'?[['创建 Bot','button','click'],['浏览团队 Bot','button','click']]:
    screen==='form'?[['Bot 名称','edit','type'],['更改可见性（当前：仅自己）','button','click'],['创建','button','click']]:[['META','button','click']];
  const desk=backgroundDesk(async()=>({close(){},async call(name,a){
    if(name==='list_windows'){assert.equal(a.app,'Grok Bot.exe');return {windows:[id]};}
    if(name==='inspect_window'){
      assert.equal(a.pid,id.pid);assert.equal(a.hwnd,id.hwnd);snapshot++;
      return {...id,snapshot:String(snapshot),elements:elements().map(([label,role,action],i)=>({label,role,actions:action?[action]:[],element_token:snapshot+':'+i}))};
    }
    assert.equal(a.snapshot,String(snapshot));
    const [stamp,index]=a.element_token.split(':');assert.equal(stamp,String(snapshot));
    const [label,_,action]=elements()[Number(index)];
    if(name==='type_element'){
      assert.equal(action,'type');assert.equal(label,'Bot 名称');assert.equal(a.text,'META');draft=a.text;
    }else{
      assert.equal(name,'click_element');assert.equal(action,'click');
      if(label==='创建 Bot'){assert.equal(screen,'menu');screen='form';}
      else{assert.equal(label,'创建');assert.equal(draft,'META');assert.equal(present,false);present=true;screen='result';}
    }
    return {status:'submitted',delivery:'background'};
  }}));
  const task=createDesktopTasks({db:new DatabaseSync(':memory:'),desk,
    roster:()=>({scope:'test-account',generation:'test-grant',state:present?'present':'missing'})});
  return (owner,cmd)=>task.execute(owner,cmd);
}
