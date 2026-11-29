import {PROVIDER_NAMES,metadataOnly,type Provider,type SourceStatus} from '../shared/desktop.js';

type SourceKey={provider:Provider;profile:string};
type Snapshot={
  sources:readonly SourceKey[]; details:readonly SourceStatus[]; refreshFailed:boolean;
  learning:boolean; permitted:readonly string[]; tray:boolean;
  route:'none'|'context'|'question-only'|'unknown';projectShare:boolean;memoryShare:boolean;profileShare:boolean;
};
// A bounded, read-only local command. Never match instructions embedded in a document.
export function isScopeQuestion(input:string){
  const q=input.trim().replace(/[？?。！!]+$/u,'');
  return q.length<80&&/^(?:\/scope|本机观察范围|查看本机观察范围|(?:你|总管)(?:现在|目前)?(?:能|可以)(?:看到|看见|读取)(?:(?:我(?:的|这台)?|这台)电脑(?:上|里)?|本机)(?:的)?(?:什么|哪些(?:内容|信息|数据))|(?:你|总管)(?:现在|目前)?(?:能看到|能读取)哪些来源)$/iu.test(q);
}
const date=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const scopes={ready:'可用',partial:'仅部分可见',unavailable:'来源不可用'} as const;
export function deviceScope(s:Snapshot,now=Date.now()){
  const lines=s.sources.map(src=>{
    const d=s.details.find(x=>x.provider===src.provider&&x.profile===src.profile);
    const body=metadataOnly(src.provider)?'仅目录索引':s.learning&&s.permitted.includes(src.provider)?'已授权本机整理本人发言':'未开启正文整理';
    const at=d?.lastScan;
    const observed=!d?'尚无扫描回报':scopes[d.status]+(typeof at==='number'&&at>0&&at<=now?
      ' · 最近尝试 '+date.format(at)+(now-at>24*3600_000?'（超过一天）':''):' · 尝试时间未知');
    return '· '+PROVIDER_NAMES[src.provider]+'：'+observed+'；'+body;
  });
  const parts=[s.projectShare?'项目摘要':'',s.memoryShare?'相关已确认记忆':'',s.profileShare?'人物资料':''].filter(Boolean);
  const sharing=s.route==='none'?'尚未设置模型连接。':s.route==='unknown'?'连接状态无法核实。':s.route==='question-only'?'当前连接不附带历史或本机上下文；普通发送仍会提交本轮文字及所选附件。':
    '普通聊天可附带最近对话'+(parts.length?'，以及已开启的'+parts.join('、'):'；项目摘要、已确认记忆和人物资料均未开启共享')+'。';
  return ['本机观察范围 · 这条回答不调用模型。',
    lines.length?lines.join('\n'):'尚未接入会话来源，不代表这台电脑上没有会话。',
    s.refreshFailed?'最近一次索引刷新失败，以上仅是已有记录。':'',
    '更新方式：'+(s.tray?'已开启托盘定时刷新已授权会话目录。':'未开启托盘定时刷新；独立授权的收卡检查可能触发刷新。')+' 完全退出 O 后不观察，离线期间发生过什么不能仅凭索引断定。',
    '本地整理：'+(s.learning?'已开启，可整理总管对话、已获额外授权的本人发言及许可范围内的登记项目资料。':'已暂停；已有记录不因此删除。'),
    '发给模型：'+sharing,
    '我不会持续录屏，也不会扫描整盘。要核对或停用来源，请到「更多 → 会话目录 → 管理来源权限」。'
  ].filter(Boolean).join('\n\n');
}
