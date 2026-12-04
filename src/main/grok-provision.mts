import type {DatabaseSync} from 'node:sqlite';
import type {GrokSetupOp,GrokSetupView} from '../shared/grok-provision.js';

const prompt='请检查当前账户（包括隐藏的 Bot）是否已有名为 META 的 Bot。如果恰有一个属于我且仅我可见，请复用，不要再建；如果有重名、无权确认或不能保证私有，请停下说明。仅在确认不存在时，创建一个名为 META 的私人 Bot，作为 Grok Bot 与 O 总管的固定联络人，汇报已核实的进展、阻碍和待确认事项。不要创建团队 Bot，不分享、不改主 Bot、不创建例行任务或授予新权限。请说明实际结果。';
export const grokSetupDraftUrl=()=>'grokbot://app/v1/prompt?text='+encodeURIComponent(prompt);
type Snapshot={scope:string;generation:string;possible:number;address:string|null};
type Ports={roster:()=>Snapshot;confirm:(retry:boolean)=>Promise<boolean>;open:(url:string)=>Promise<void>};
export function grokProvision(db:DatabaseSync,p:Ports){
  let busy=false;
  const fail=(note:string):GrokSetupView=>({state:'blocked',note});
  function inspect(){
    const s=p.roster();
    // A prior pinned contact remains authoritative, including when now missing.
    const pinned=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='o_meta_contact'").get()?
      db.prepare("SELECT address FROM o_meta_contact WHERE tool='grokbot' AND scope=?").get(s.scope):null;
    db.exec('CREATE TABLE IF NOT EXISTS o_grok_setup(scope TEXT PRIMARY KEY,generation TEXT NOT NULL) STRICT');
    const queued=db.prepare('SELECT generation FROM o_grok_setup WHERE scope=?').get(s.scope);
    const desktopAttempt=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='o_desktop_meta_submit'").get()&&
      db.prepare('SELECT 1 FROM o_desktop_meta_submit WHERE scope=?').get(s.scope);
    let v:GrokSetupView;
    if(pinned&&pinned.address!==s.address)v=fail('原来绑定的 META 不可核对，不能另建或换人。');
    else if(s.address)v={state:'present',note:'本机名册已核实：当前账户有唯一、本人拥有且仅本人可见的 META Bot。无需再建；这不等于已验证收发消息。'};
    else if(s.possible)v=fail('名册中已有相同或近似名称，但无法确认唯一的私人 META；不会再建。');
    else if(desktopAttempt)v=fail('已有后台创建记录，结果尚未核实；不会另发建档草稿。请在原任务中重新核对。');
    else if(queued)v={state:'waiting',note:'创建结果尚未核实。请在 Grok 主 Bot 确认发送预填指令；如果已有草稿，Grok 不会覆盖。若已经发送，只需重新核对。'};
    else v={state:'missing',note:'本机名册尚未发现 META。O 可以请你的 Grok 主 Bot 创建，无需自己填写新建 Bot 表单。'};
    return {s,v};
  }
  return async(op:GrokSetupOp):Promise<GrokSetupView>=>{
    if(!['status','draft','retry'].includes(op))throw Error('无效建档操作。');
    try{const {s,v}=inspect();if(op==='status'||v.state!==(op==='retry'?'waiting':'missing'))return v;
      if(busy)return fail('已有建档确认正在进行。');busy=true;
      try{if(!await p.confirm(op==='retry'))return v;
        const curr=inspect();if(curr.s.scope!==s.scope||curr.s.generation!==s.generation||curr.v.state!==v.state)return fail('确认期间账户、授权或名册已变化；未打开草稿。');
        if(op==='draft'&&!db.prepare('INSERT OR IGNORE INTO o_grok_setup VALUES(?,?)').run(s.scope,s.generation).changes)return inspect().v;
        await p.open(grokSetupDraftUrl());
        return inspect().v;
      }finally{busy=false;}
    }catch{return fail('无法核对已授权的 Grok 本机名册或打开官方草稿；未确认创建。请检查来源、Grok 登录与应用关联。');}
  };
}
