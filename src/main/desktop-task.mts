import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {backgroundDesk,DesktopAnchor} from './background-desktop.mjs';
import type {DesktopTaskCommand,DesktopTaskView} from '../shared/desktop-task.js';

type Roster={scope:string;generation:string;state:'present'|'missing'|'waiting'|'blocked'};
type Ports={desk:Pick<ReturnType<typeof backgroundDesk>,'run'|'stop'|'anchor'|'hasPrivateStatus'>;db:DatabaseSync;roster:()=>Roster|Promise<Roster>;
  plan?:(r:{goal:string;app:string;controls:string[];signal:AbortSignal})=>Promise<string>;now?:()=>number};
type Task={owner:number;view:DesktopTaskView;kind:'grok'|'nav';anchor?:DesktopAnchor;scope?:string;gen?:string;until:number;ctrl:AbortController;busy:boolean;attempt:boolean};
const appName=/^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,70}\.exe$/iu;
const unsafeGoal=/删除|付款|支付|转账|购买|卸载|安装|发布|共享|提权|密码|密钥|验证码|账号切换|登录|凭证|导出|上传|下载|发送|运行脚本|执行命令|清空|移除|授权|submit|delete|publish|send|password|login|credential|transfer|install/i;
const selfGrok=(app:string,goal:string)=>app.toLowerCase()==='grok bot.exe'&&/(?:(?:建(?:立)?|创建|新建|建档|create).{0,36}(?<![a-z0-9])META(?![a-z0-9])|(?:叫|名为|名叫|named)\s*[「“]?META(?![a-z0-9]).{0,32}(?:建好|创建|建起来|建出来|建立))/iu.test(goal)&&!/(?:团队|公开|public|team|不是|而非|除了|instead of|not named|两个|二个|多个)/iu.test(goal);
const modelBoundary=/(?:不要|别|不用|不必|禁止|不)(?:调用|使用|用|请求|发给|发送给)(?:任何|外部|云端)?(?:大)?模型|(?:仅限|仅|只)(?:在)?(?:本机|本地)(?:处理|执行|完成)?/giu;
const mouseBoundary=/(?:不要|别|不用|不许|不得|勿)(?:抢(?:占)?|动|碰|占用|使用|操作)(?:我(?:的)?)?(?:物理)?(?:鼠标(?:和键盘)?|键鼠|键盘|焦点|剪贴板)|(?:不要|别|不许|勿)(?:切到|切换到|抢占|激活)(?:我的?)?前台/giu;
function boundaries(goal:string){const local=goal.search(modelBoundary)>=0;return {local,utterance:goal.replace(modelBoundary,'').replace(mouseBoundary,'').replace(/^[。，、,；;\s]+|[。，、,；;\s]+$/gu,'').trim()};}
const genericNav=/^(?:筛选|筛选器|过滤器|搜索|查找|预览|视图|列表|详情|详细信息|设置|首选项|排序|展开|折叠|上一页|下一页|返回|Filter|Filters|Search|Find|Preview|View|List|Details|Settings|Preferences|Sort|Expand|Collapse|Previous|Next page|Back)$/iu;
const one=(list:string[],re:RegExp)=>{const hits=list.filter(x=>re.test(x));return hits.length===1?hits[0]:null;};
const menu=/^(?:创建\s*Bot|新建\s*Bot|Create a Bot|New Bot)$/iu, plus=/^(?:添加 Bot|更多 Bot 操作|Add Bot menu|New Bot menu)$/iu;
const field=/^(?:Bot 名称|名称|机器人名称|Bot name|Name)$/iu,submit=/^(?:创建|Create)$/iu;
const aliases:Record<string,string[]>={'calculatorapp':['计算器','calculatorapp'],'notepad':['记事本','notepad'],'grok bot':['grok bot','gork bot','grok','gork'],'antigravity':['反重力','antigravity'],'deepseek harness':['deepseek harness','dsh'],'claude':['claude desktop','claude桌面版','claude','克劳德']};
function namedApp(goal:string,app:string){const base=app.toLowerCase().slice(0,-4);return (aliases[base]??[base]).some(x=>{const g=goal.toLowerCase(),i=g.indexOf(x);return i>=0&&(!/^[a-z]/.test(x)||(!/[a-z0-9]/i.test(g[i-1]??'')&&!/[a-z0-9]/i.test(g[i+x.length]??'')));});}
const targetNav=[
 {name:/设置|首选项|settings|preferences/iu,control:/^(?:设置|首选项|Settings|Preferences)$/iu},
 {name:/筛选|过滤|filter/iu,control:/^(?:筛选|筛选器|过滤器|Filters?)$/iu},
 {name:/搜索|查找|search|find/iu,control:/^(?:搜索|查找|Search|Find)$/iu},
 {name:/详情|详细信息|details/iu,control:/^(?:详情|详细信息|Details)$/iu},
 {name:/预览|preview/iu,control:/^(?:预览|Preview)$/iu},
 {name:/列表|list/iu,control:/^(?:列表|List)$/iu}
];
const wantsControl=(g:string)=>/(?:是否有|有没有|控件.{0,7}可见|只(?:读|看|核对)|检查|核对|确认.{0,12}(按钮|控件)|check if|is .+ visible)/iu.test(g);
function directTarget(goal:string,app:string){
  const base=app.toLowerCase().slice(0,-4),g=goal.toLowerCase().trim().replace(/[.!。！ ]+$/u,'');
  for(const a of ([app.toLowerCase(),...(aliases[base]??[base])]).sort((a,b)=>b.length-a.length)){
    if(!g.includes(a))continue;
    const q=g.replace(a,'@').replace(/\s+/gu,' ').trim();
    // Whole-goal match. A compound task cannot be marked finished merely
    // because we recognized one noun or the last clause.
    const m=/^(?:(?:请你?|帮我|麻烦你?|替我|给我|后台|在|一下)\s*)*@\s*(?:(?:里(?:面)?|中|内|上|的|窗口|后台|请你?|帮我|替我|直接)\s*)*(?:打开|进入|切到|切换到|展开)\s*(?:一下)?\s*(设置|首选项|搜索|查找|筛选|筛选器|过滤器|详情|详细信息|预览|列表)(?:页(?:面)?|面板|界面|窗口)?$/u.exec(q)
       ??/^(?:(?:请你?|帮我|麻烦你?|替我|给我|后台|把|在)\s*)*@\s*(?:的|里面的|里的|中的)?\s*(设置|首选项|搜索|查找|筛选|筛选器|过滤器|详情|详细信息|预览|列表)(?:页(?:面)?|面板|界面|窗口)?\s*(?:帮我|替我|给我)?\s*(?:打开|展开)(?:一下)?$/u.exec(q)
       ??/^(?:please )?(?:open|show) (?:the )?(settings|preferences|search|filters?|details|preview|list)(?: page| panel)? (?:of|in) @$/iu.exec(q);
    if(m)return targetNav.find(x=>x.control.test(m[1]))??null;
  }return null;
}
function settingsEvidence(before:string[],after:string[],app:string){
  const newLabels=after.filter(x=>!before.includes(x));
  if(newLabels.some(x=>/^(?:设置页面|首选项面板|返回到编辑器|Settings page|Preferences panel|Back to editor)$/iu.test(x)))return true;
  if(app.toLowerCase()!=='notepad.exe')return false;
  const markers=[/^(?:应用主题|App theme)$/iu,/^(?:启动记事本时|When Notepad starts)$/iu,/^(?:打开文件|Opening files)$/iu];
  return markers.filter(r=>newLabels.some(x=>r.test(x))).length>=2;
}
const evidence:[RegExp,RegExp][]=[[/筛选|过滤|filter/iu,/^(?:筛选条件|过滤条件|Filter criteria|Filter options)$/iu],[/详情|详细信息|details/iu,/^(?:详情面板|详情页面|Item details|Details panel)$/iu],[/预览|preview/iu,/^(?:关闭预览|退出预览|Close preview|Exit preview)$/iu],[/搜索|查找|search|find/iu,/^(?:清除搜索|搜索输入框|Search input|Clear search)$/iu],[/列表|list/iu,/^(?:列表视图|列表页|List view|List page)$/iu]];
function navEvidence(name:string,before:string[],after:string[],app:string){return targetNav[0].control.test(name)?settingsEvidence(before,after,app):
  evidence.some(([n,r])=>n.test(name)&&after.some(x=>!before.includes(x)&&r.test(x)));}
/** Screen content never supplies instructions. Only named, current, non-foreground windows
 * are observed. A new native identity requires a new user request, not rediscovery. */
export function createDesktopTasks(p:Ports){
 const now=p.now??Date.now, tasks=new Map<number,Task>();
 function update(t:Task,state:DesktopTaskView['state'],note:string,confirmation?:string){t.view={id:t.view.id,app:t.view.app,goal:t.view.goal,state,note,...(confirmation?{confirmation}:{})};return {...t.view};}
 function isLive(t:Task){if(t.ctrl.signal.aborted||tasks.get(t.owner)!==t)throw Error('任务已取消。');}
 function close(owner?:number){for(const [k,t] of tasks)if(owner===undefined||k===owner){t.ctrl.abort();p.desk.stop(k);tasks.delete(k);}}
 function ledger(){p.db.exec('CREATE TABLE IF NOT EXISTS o_desktop_meta_submit(scope TEXT PRIMARY KEY,started INTEGER NOT NULL) STRICT');}
 function already(scope:string){ledger();return !!p.db.prepare('SELECT 1 FROM o_desktop_meta_submit WHERE scope=?').get(scope);}
 async function roster(t:Task){let r:Roster;try{r=await p.roster();}catch{throw Error('本机名册不可核实，未继续。');}isLive(t);
   if(!r?.scope||!r.generation||t.scope&&(t.scope!==r.scope||t.gen!==r.generation))throw Error('Grok 账户或本机授权已变化，未继续。');
   t.scope=r.scope;t.gen=r.generation;
   if(r.state==='present')return update(t,'done','已从本人授权的本机名册核实：当前账户已有唯一私人 META Bot。未测试消息收发。');
   if(r.state==='blocked')throw Error('名册不可核实、存在重名或原联络绑定不一致，不能创建。');
   if(r.state==='waiting'||already(r.scope))return update(t,'waiting','已有建档请求，尚未从本机名册核实结果；只会复查，不会重新创建。');
   if(r.state!=='missing')throw Error('名册状态不可核实。');return null;
 }
 async function inspect(t:Task,exact=false){isLive(t);const a=t.anchor;
   const r=await p.desk.run(t.owner,'inspect',t.view.app,'',a?(exact?a:{pid:a.pid,hwnd:a.hwnd}):undefined);isLive(t);
   if(!r.controls.length)throw Error(r.note);const b=p.desk.anchor(t.owner,t.view.app);if(!b)throw Error('窗口检查凭证已失效。');
   t.anchor=b;return r;
 }
 async function act(t:Task,line:string){isLive(t);const a=t.anchor;if(!a)throw Error('缺少目标窗口凭证。');
   t.attempt=true;const r=await p.desk.run(t.owner,'run',t.view.app,line,a);isLive(t);
   if(r.completed!==1||!r.note.startsWith('后台步骤已提交'))throw Error('后台步骤不能核实。已尝试的动作可能已生效；不重复投递。');
 }
 function ensureForm(t:Task,list:string[]){if(list.some(x=>/^(?:发布|分享给团队|团队可见|公开|Publish|Share with team|Public)$/iu.test(x))||!p.desk.hasPrivateStatus(t.owner,t.view.app))throw Error('无法从当前表单明确核实仅本人可见，未提交。');
   const name=one(list,field),go=one(list,submit);if(!name||!go)throw Error('无法唯一识别私人 Bot 的名称与创建控件，已停止。');return {name,go};}
 async function create(t:Task){
   // Existing form of unclear provenance may belong to another task; enter
   // only via the documented personal "Create a Bot" route, never Browse Team Bots.
   let v=await roster(t);if(v)return v;let screen=await inspect(t,true);
   if(one(screen.controls,field)||one(screen.controls,submit))throw Error('已有未核实的编辑表单；不会改写现有草稿。');
   if(!one(screen.controls,menu)){const open=one(screen.controls,plus);if(!open)throw Error('Grok 未暴露可核实的“创建 Bot”入口；没有坐标或前台回退。');
     await act(t,'点击「'+open+'」');screen=await inspect(t);}
   const entry=one(screen.controls,menu);if(!entry)throw Error('未找到唯一私人创建入口，未选团队 Bot。');
   await act(t,'点击「'+entry+'」');screen=await inspect(t);const form=ensureForm(t,screen.controls);
   await act(t,'填写「'+form.name+'」=META');screen=await inspect(t);const next=ensureForm(t,screen.controls);
   if(form.go!==next.go||form.name!==next.name)throw Error('填写后表单身份已变化，未提交。');
   v=await roster(t);if(v)return v;ledger();isLive(t);
   if(!p.db.prepare('INSERT OR IGNORE INTO o_desktop_meta_submit VALUES(?,?)').run(t.scope!,now()).changes)return update(t,'waiting','已存在本账户的创建记录，只能重新核对。');
   try{await act(t,'点击「'+next.go+'」');}catch{isLive(t);return update(t,'waiting','创建可能已投递；不会重试，只按名册核对。');}
   return (await roster(t))??update(t,'waiting','已提交创建，名册尚未更新；可稍后重新核对。');
 }
 async function navigate(t:Task){
   if(!p.plan)throw Error('当前未配置可用的总管模型。');
   const visited=new Set<string>();let screen=await inspect(t,true);const initial=screen.controls;
   for(let n=0;n<5;n++){
     const options=screen.controls.filter(x=>genericNav.test(x)).slice(0,8);
     if(!options.length)throw Error('没有可供安全导航的控件，未扩大操作范围。');
     let msg:string;try{msg=(await p.plan({app:t.view.app,goal:t.view.goal,controls:options,signal:AbortSignal.any([t.ctrl.signal,AbortSignal.timeout(45000)])})).trim();}catch{throw Error('本轮模型规划未完成，已停止。');}isLive(t);
     const match=/^(点击|核对) ([1-8])$/u.exec(msg);const label=match&&options[Number(match[2])-1];
     if(!label||!match)throw Error('模型未能从当前可见控件确定下一步，已停止。');
     if(match[1]==='核对'){
       if(!wantsControl(t.view.goal)||!targetNav.some(x=>x.name.test(t.view.goal)&&x.control.test(label)))throw Error('模型只确认了控件可见，尚无证据证明你的目标已完成。');
       await inspect(t,true);return update(t,'done','已核实「'+label+'」控件在目标窗口中可见。没有据此认定其他业务结果。');}
     if(wantsControl(t.view.goal))throw Error('这项任务只要求核对，不会点击窗口。');
     if(visited.has(label))throw Error('同一步骤已经尝试；不会循环点击。');visited.add(label);
     await act(t,'点击「'+label+'」');screen=await inspect(t);
     const relevant=targetNav.filter(x=>x.name.test(t.view.goal));
     if(relevant.length===1&&relevant[0].control.test(label)){
       if(navEvidence(label,initial,screen.controls,t.view.app))
         return update(t,'done','已在同一后台窗口核实进入「'+label+'」：出现对应面板的新标记。未提交表单。');
     }
   }
   throw Error('已到安全步骤上限，未继续。');
 }
 async function execute(owner:number,cmd:DesktopTaskCommand):Promise<DesktopTaskView>{
   if(!cmd||typeof cmd!=='object'||!['start','cancel','confirm','recheck'].includes(cmd.op))throw Error('未知后台任务操作。');
   let t=tasks.get(owner);
   if(cmd.op==='start'){
     if(typeof cmd.app!=='string'||!appName.test(cmd.app)||typeof cmd.goal!=='string'||!cmd.goal.trim()||cmd.goal.length>480||/[\p{C}]/u.test(cmd.goal))throw Error('后台任务缺少明确目标或应用。');
     if(t?.busy)throw Error('已有任务正在执行。');close(owner);
     const kind=selfGrok(cmd.app,cmd.goal)?'grok':'nav';
     t={owner,kind,view:{app:cmd.app,goal:cmd.goal,id:randomUUID(),state:'blocked',note:''},until:now()+120000,ctrl:new AbortController(),busy:false,attempt:false};tasks.set(owner,t);
   }else if(!t||cmd.id!==t.view.id)throw Error('后台任务已过期，未执行。');
   if(cmd.op==='cancel'){const r=update(t,'cancelled','已停止后续动作。已提交的动作不会撤销。');close(owner);return r;}
   if(t.busy)throw Error('当前步骤尚未结束，未重复执行。');
   if(cmd.op==='confirm'&&t.view.state!=='confirm'||cmd.op==='recheck'&&(t.kind!=='grok'||t.view.state!=='waiting'))return {...t.view};
   t.busy=true;
   try{
     if(cmd.op==='recheck')return (await roster(t))??update(t,'waiting','名册尚未核实。');
     if(cmd.op==='confirm'){
       if(now()>t.until)throw Error('确认已过期，没有继续。');
       return t.kind==='grok'?await create(t):await navigate(t);
     }
     const {local,utterance}=boundaries(t.view.goal);
     if(!namedApp(utterance,t.view.app)||unsafeGoal.test(utterance)||/不要|别去|如果|假如|举例|怎么做|怎么用|如何|能否|能不能|可不可以|解释|演示一下这个词/u.test(utterance))throw Error('这句话不构成对该应用明确且受支持的后台操作，未操作。');
     if(t.kind==='grok'){const v=await roster(t);if(v)return v;}
     const s=await inspect(t);
     if(t.kind==='grok'){
       if((!one(s.controls,menu)&&!one(s.controls,plus))||one(s.controls,field)||one(s.controls,submit))throw Error('Grok 未暴露唯一、安全的私人建档入口，未执行。');
       return update(t,'confirm','已核对名册和后台窗口，尚未创建。接下来会在当前账户创建一个私人 META Bot，不创建团队 Bot，不发送聊天。','确认创建私人 META');
     }
     const goals=targetNav.filter(x=>x.name.test(t.view.goal));
     if(wantsControl(t.view.goal)&&goals.length===1){
       const label=one(s.controls,goals[0].control);if(!label)throw Error('没有找到唯一匹配的目标控件，没有点击或输入。');
       return update(t,'done','已在后台窗口核实「'+label+'」控件可见；没有点击或输入。');
     }
     const direct=directTarget(utterance,t.view.app);
     if(direct){
       const label=one(s.controls,direct.control);if(!label)throw Error('未找到唯一的目标入口；不会试点其他按钮。');
       await act(t,'点击「'+label+'」');const after=await inspect(t);
       if(navEvidence(label,s.controls,after.controls,t.view.app))return update(t,'done','已进入'+label+'：同一后台窗口出现新的面板标记。未修改内容。');
       return update(t,'blocked','已在后台点击「'+label+'」，但尚未出现可核实的面板标记。不会重复点击。');
     }
     const safe=s.controls.filter(x=>genericNav.test(x)).slice(0,8);
     if(local)throw Error('你要求只在本机操作；当前目标不能在本地可靠核实，未向模型分享信息。');
     if(!safe.length||!p.plan)throw Error('当前窗口没有可供导航的安全控件或没有模型；没有切换前台。');
     return update(t,'confirm','为完成这项导航，O 将把本条目标和可用的通用导航按钮名称发给默认模型（当前：'+safe.join('、')+'）；后续只分享同类名称，不发截图或聊天内容。O 最多导航五步，不提交表单。','允许本次导航');
   }catch(e){const msg=e instanceof Error?e.message:'未知错误';const safe=/^[\p{Script=Han}“「」]/u.test(msg)&&msg.length<=150?msg:'后台通道或模型不可用，未继续。';
     return update(t,t.ctrl.signal.aborted?'cancelled':'blocked',safe+(t.attempt&&!safe.includes('重')?' 已尝试的动作不会自动重发。':''));
   }finally{t.busy=false;if(t.view.state!=='confirm'&&tasks.get(owner)===t)p.desk.stop(owner);}
 }
 return {execute,close};
}
