import {spawn} from 'node:child_process';
import {readFile,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {parseBgPlan,type BgReport} from '../shared/background-desktop.js';
type Tool='list_windows'|'inspect_window'|'click_element'|'type_element';
type Port={call:(name:Tool,args:Record<string,unknown>)=>Promise<any>;close:()=>void};
const appOk=(x:unknown):x is string=>typeof x==='string'&&/^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,70}\.exe$/iu.test(x);
const systemButton=/^(?:最小化|最大化|还原|关闭|Minimize|Maximize|Restore|Close)$/i;
const safeLabel=(s:unknown):s is string=>typeof s==='string'&&!!s.trim()&&s.length<=100&&!/\p{C}/u.test(s);
export async function openBackgroundMcp():Promise<Port>{
  if(process.platform!=='win32')throw Error('仅支持已安装后台驱动的 Windows。');
  const home=homedir(),root=join(home,'.codex','background-windows');
  const py=join(home,'AppData','Local','Programs','Python','Python311','python.exe');
  const script=join(root,'bridge.py'),driver=join(root,'portable','cua-driver.exe'),policy=join(root,'apps.json');
  for(const file of [script,join(root,'driver_runtime.py'),driver,policy,py]){
    if((await realpath(file)).toLowerCase()!==resolve(file).toLowerCase())throw Error('后台驱动路径未通过验证。');
  }
  for(const [name,hash] of [['bridge.py','7d0896110b6799e65a863691e27d44447b4b4ed990ca1af05a0e1de0f8e86ee7'],['driver_runtime.py','c593bf28c2bb8bc3d07b80da2949bd0d0ec519c5fd2df2c7fcf0531a776854e5']]){
    if(createHash('sha256').update(await readFile(join(root,name))).digest('hex')!==hash)throw Error('后台驱动版本未通过核对。');
  }
  const cp=spawn(py,['-I','-B',script,'--driver',driver,'--allowlist',policy],{cwd:root,windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']});
  let id=0,buf='',ended=false,pending:{id:number;yes:(v:any)=>void;no:(e:Error)=>void}|null=null;
  function stop(){if(ended)return;ended=true;const p=pending;pending=null;p?.no(Error('后台连接已停止'));cp.stdin.end();const timer=setTimeout(()=>{if(cp.exitCode===null)cp.kill();},1200);timer.unref();}
  cp.on('error',stop);cp.on('exit',stop);cp.stdin.on('error',stop);
  cp.stdout.setEncoding('utf8').on('data',(s:string)=>{buf+=s;if(buf.length>1048576){stop();return;}
    let n;while((n=buf.indexOf('\n'))>=0){const line=buf.slice(0,n);buf=buf.slice(n+1);try{const v=JSON.parse(line);if(v.id!==pending?.id||!pending||v.error){stop();return;}const p=pending;pending=null;p.yes(v.result);}catch{stop();return;}}});
  function rpc(method:string,params:unknown){return new Promise<any>((yes,no)=>{if(ended||pending)return no(Error('后台连接不可用'));
    const t=setTimeout(stop,45000);pending={id:++id,yes:v=>{clearTimeout(t);yes(v);},no:e=>{clearTimeout(t);no(e);}};
    cp.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});}
  try{const hello=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'O',version:'1'}});
    if(hello?.serverInfo?.name!=='background-windows')throw Error('驱动身份不符');
    cp.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    return {close:stop,call:async(name,args)=>{const r=await rpc('tools/call',{name,arguments:args});const data=JSON.parse(r.content[0].text);if(r.isError||data.error)throw Error('驱动拒绝：'+String(data.error??'未核实').replace(/[^a-zA-Z0-9_; -]/g,'').slice(0,128));return data;}};
  }catch(e){stop();throw e;}
}
type Bound={app:string;pid:number;hwnd:number;labels?:string[];shape?:string;privateStatus?:boolean};
export type DesktopAnchor={pid:number;hwnd:number;shape:string};
export function backgroundDesk(connect= openBackgroundMcp){
  let busy=false,active:Port|null=null,epoch=0,activeOwner:number|null=null;
  const bindings=new Map<number,Bound>();
  function stop(owner?:number){if(owner!==undefined)bindings.delete(owner);else bindings.clear();
    if(owner===undefined||owner===activeOwner){epoch++;active?.close();}}
  async function run(owner:number,op:'inspect'|'run',app:string,plan:string,anchor?:Partial<DesktopAnchor>):Promise<BgReport>{
    let completed=0,attempted=false,port:Port|null=null;
    const report=(note:string,controls:string[]=[]):BgReport=>({note,controls,completed});
    if(busy)return report('已有后台任务，未操作。');
    if(!appOk(app)||typeof plan!=='string'||op!=='inspect'&&op!=='run')return report('请指定一个已打开的应用，例如 Grok Bot.exe。');
    if(op==='inspect')bindings.delete(owner);
    const previous=bindings.get(owner),stamp=epoch;busy=true;activeOwner=owner;
    try{const steps=op==='run'?parseBgPlan(plan):[];if(op==='run'&&previous?.app!==app)return report('请先检查这个后台窗口。');
      bindings.delete(owner);port=await connect();active=port;
      const call=async(name:Tool,args:Record<string,unknown>)=>{if(stamp!==epoch)throw Error('已停止');const result=await port!.call(name,args);if(stamp!==epoch)throw Error('已停止');return result;};
      const list=await call('list_windows',{app}),w=list?.windows?.length===1?list.windows[0]:null;
      if(!w||w.foreground_process!==false||!Number.isSafeInteger(w.pid)||!Number.isSafeInteger(w.hwnd)||w.pid<=0||w.hwnd<=0)return report('没有唯一可操作的后台窗口；不会启动应用或切换前台。');
      if(previous&&op==='run'&&(previous.hwnd!==w.hwnd||previous.pid!==w.pid))return report('窗口已变化，请重新检查。');
      if(anchor&&(anchor.pid!==w.pid||anchor.hwnd!==w.hwnd))return report('目标窗口已更换；没有继续操作。');
      const target={app,pid:w.pid,hwnd:w.hwnd};const inspect=async()=>{const r=await call('inspect_window',target);
        if(r.pid!==w.pid||r.hwnd!==w.hwnd||!Array.isArray(r.elements)||typeof r.snapshot!=='string')throw Error('窗口状态不可核实');return r;};
      let tree=await inspect();const labels=()=>[...new Set<string>(tree.elements.map((e:any)=>e.label).filter((s:unknown)=>safeLabel(s)&&!systemButton.test(s)))].slice(0,80);
      const shape=createHash('sha256').update(JSON.stringify(tree.elements.map((e:any)=>[e.label,e.role,e.actions]))).digest('hex');
      if(anchor?.shape&&anchor.shape!==shape)return report('窗口控件已变化；没有继续操作。');
      if(op==='inspect'){const c=labels();
        const privateStatus=tree.elements.some((e:any)=>safeLabel(e.label)&&Array.isArray(e.actions)&&(
          (/^(?:text|static\s?text|status|label)$/iu.test(e.role)&&!e.actions.length&&/^(?:当前)?可见(?:性|范围)\s*[:：]\s*(?:仅自己|仅我可见|仅本人|仅限本人)$|^(?:Current )?visibility: (?:Only me|Private to me)$/iu.test(e.label))||
          (/^(?:button|combobox|combo box|dropdown)$/iu.test(e.role)&&e.actions.length===1&&e.actions[0]==='click'&&/^(?:更改|修改)可见性[（(]当前[:：]\s*(?:仅自己|仅我可见|仅本人)[）)]$|^Change visibility \(current: Only me\)$/iu.test(e.label))
        ));
        if(c.length)bindings.set(owner,{...target,labels:c,shape,privateStatus});return report(c.length?'已检查指定后台窗口；未点击或输入。':'应用没有暴露有名称的业务控件；已停止，不按坐标盲点。',c);}
      for(const step of steps){const matches=tree.elements.filter((e:any)=>e.label===step.label&&!systemButton.test(e.label));
        if(matches.length!==1)throw Error('目标控件缺失或重名');const e=matches[0];
        if(step.op!=='see'){if(!e.actions?.includes(step.op)||typeof e.element_token!=='string')throw Error('控件不支持该后台操作');
          attempted=true;const result=await call(step.op==='click'?'click_element':'type_element',{snapshot:tree.snapshot,element_token:e.element_token,...(step.op==='type'?{text:step.text}:{})});
          if(result.status!=='submitted'||result.delivery!=='background')throw Error('投递状态不明');completed++;tree=await inspect();
        }else{completed++;}
      }
      return report(steps.at(-1)?.op==='see'?'已核对最后指定的控件可见；这不代表业务结果已验收。':'后台步骤已提交并重新检查窗口；业务结果未核实。',labels());
    }catch(e){const msg=e instanceof Error?e.message:'';return report('已停止：'+(/^(驱动拒绝|目标控件|控件不支持|已停止|格式：|请输入|最多|后台驱动)/u.test(msg)?msg:'后台接口不可用或状态未能核实。')+(attempted?' 已尝试的动作可能已生效，不会自动重试。':''));}
    finally{port?.close();active=null;activeOwner=null;busy=false;}
  }
  return {run,stop,hasPrivateStatus:(owner:number,app:string)=>bindings.get(owner)?.app===app&&bindings.get(owner)?.privateStatus===true,anchor:(owner:number,app:string):DesktopAnchor|null=>{
    const b=bindings.get(owner);return b?.app===app&&b.shape?{pid:b.pid,hwnd:b.hwnd,shape:b.shape}:null;
  },validLabels:(owner:number,app:string,labels:unknown):labels is string[]=>{
    const b=bindings.get(owner);return b?.app===app&&Array.isArray(labels)&&labels.length>0&&labels.length<=8&&new Set(labels).size===labels.length&&labels.every(v=>typeof v==='string'&&v.length<=80&&b.labels?.includes(v)&&!/[「」]/u.test(v));}};
}
