import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {dirname,join} from 'node:path';
import type {SourceConfig} from './sources/contracts.mjs';
import {record} from './sources/contracts.mjs';
import {sessionFingerprinter} from './items/tombstones.mjs';
import {TaskSettlementStore,SETTLEMENT_RULE} from './task-settlement.mjs';
import {SettlementCollector} from './settlement-collector.mjs';
import {SettlementInbox,SETTLEMENT_INBOX_PROFILE} from './settlement-inbox.mjs';
import {ClaudeSettlementConnector,connectorConfig,deliveryRule} from './settlement-connector.mjs';
import {listTaskPolicies,setTaskPolicy} from './task-policy.mjs';
import type {SettlementPageState} from '../shared/settlements.js';

// The renderer never supplies a path, executable, raw SQL, a native author identity or a clock value.
// Card text/ratings are local to this DB, not the existing all.sqlite cloud backup or model context.
export class SettlementService {
  private local:DatabaseSync;
  private store:TaskSettlementStore;
  private collector:SettlementCollector;
  private inbox:SettlementInbox;
  private connector:ClaudeSettlementConnector;
  private closed=false;
  private offset=0;
  private pendingOnly=false;
  private lastScan=0;
  constructor(private workspace:DatabaseSync,path:string,getSources:()=>readonly SourceConfig[],
    private policyHome:string|undefined,private fixture:boolean,private copy:(s:string)=>void){
    this.local=new DatabaseSync(path);
    this.local.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=2000');
    this.store=new TaskSettlementStore(this.local);
    this.inbox=new SettlementInbox(this.local,this.store,join(dirname(path),'settlement-inboxes'));
    this.connector=new ClaudeSettlementConnector(this.local,policyHome);
    this.collector=new SettlementCollector(workspace,this.store,getSources,undefined,this.local);
    // Repair the small cross-DB window after an interrupted approved forget. If a
    // refreshed backup still contains a tombstone, never resurrect its native cards.
    const tombstones=new Set(workspace.prepare('SELECT fingerprint FROM forgotten_session').all().map(x=>x.fingerprint));
    if(tombstones.size){
      const fp=sessionFingerprinter(workspace);
      const candidates=this.local.prepare("SELECT DISTINCT provider,profile,native_id FROM all_task_ticket WHERE provider IN ('codex','dsh')").all();
      for(const row of candidates){const [p,a,n]=[row.provider,row.profile,row.native_id].map(String);if(tombstones.has(fp(p,a,n)))this.forget(p,a,n);}
    }
  }
  background(refreshIndex?:()=>Promise<boolean>){
    if(this.closed||Date.now()-this.lastScan<12_000)return;
    this.lastScan=Date.now();
    // Push delivery must not depend on successful index discovery or permission to read chat logs.
    void this.inbox.drain().catch(()=>{});
    if(!this.collector.status().some(x=>x.enabled))return;
    void (async()=>{
      if(refreshIndex&&Date.now()-Number(this.workspace.prepare('SELECT committed_at FROM index_scan WHERE singleton=1').get()?.committed_at??0)>65000)
        await refreshIndex();
      if(!this.closed)await this.collector.refresh();
    })().catch(()=>{});
  }
  changedSources(){this.collector.status();}
  pendingRatings(){return Number(this.local.prepare('SELECT count(*) n FROM all_task_ticket t JOIN all_task_delivery d ON t.id=d.ticket AND t.latest=d.reworks WHERE d.human_score IS NULL').get()?.n??0);}
  captureSteward(text:string,id:number){
    return this.store.capture({provider:'steward',profile:'local',nativeId:'all-steward',role:'assistant',final:true,text,eventId:String(id),at:Date.now()});
  }
  private stewardEnabled(){return this.workspace.prepare("SELECT value FROM workspace_meta WHERE key='steward-settlement-rule'").get()?.value==='1';}
  private setSteward(enabled:boolean){this.workspace.prepare('INSERT OR REPLACE INTO workspace_meta VALUES(?,?)').run('steward-settlement-rule',enabled?'1':'0');}
  forget(provider:string,profile:string,nativeId:string){this.store.forgetSession(provider,profile,nativeId);}
  close(){this.closed=true;this.inbox.close();this.collector.stop();this.local.close();}
  private async snapshot(notice?:string):Promise<SettlementPageState>{
    const policies: SettlementPageState['policies']=[{id:'steward',name:'ALL 总管',status:this.stewardEnabled()?'installed':'available',path:null,
      note:'启用后，模型完成独立交付时在对话末尾出卡，并保存这张卡；本机导航、问答和补问不强制出卡。',docs:''},...await listTaskPolicies(this.policyHome)];
    const received=Object.fromEntries(this.local.prepare("SELECT provider,count(*) n FROM all_task_ticket WHERE provider!='manual' AND profile!=? GROUP BY provider").all(SETTLEMENT_INBOX_PROFILE).map(r=>[String(r.provider),Number(r.n)]));
    const inboxes=this.inbox.status(),claude=inboxes.find(b=>b.provider==='claude'&&b.enabled);
    const total=this.store.count(),rows=this.pendingOnly?this.pendingRatings():total;
    this.offset=Math.min(this.offset,Math.max(0,Math.floor((rows-1)/100)*100));
    return {policies,received,sources:this.collector.status(),inboxes,claudeConnector:this.connector.status(claude?.path),rule:SETTLEMENT_RULE,
      page:{total:rows,offset:this.offset,pendingOnly:this.pendingOnly},total,cards:this.store.list(100,this.offset,this.pendingOnly),fixture:this.fixture,notice};
  }
  async execute(input:unknown):Promise<SettlementPageState>{
    const r=record(input); if(!r)throw Error('无效的结算操作。');
    switch(r.op){
      case 'status':return this.snapshot();
      case 'list':{
        if(typeof r.offset!=='number'||!Number.isSafeInteger(r.offset)||r.offset<0||r.offset%100!==0||typeof r.pendingOnly!=='boolean')break;
        this.offset=r.offset;this.pendingOnly=r.pendingOnly;return this.snapshot();
      }
      case 'copy-rule':this.copy(SETTLEMENT_RULE);return this.snapshot('已复制任务结算卡规则。');
      case 'inbox':{
        if(typeof r.provider!=='string'||typeof r.enabled!=='boolean')break;
        this.inbox.setEnabled(r.provider,r.enabled);
        return this.snapshot(r.enabled?'专属收件箱已开启。首次需在原工具中配置投递；目前未验证真实任务。':'已停收，原有评分保留。旧地址不再处理，新授权将分配新地址。');
      }
      case 'claude-connector':{
        if(typeof r.enabled!=='boolean')break;
        const box=this.inbox.status().find(b=>b.provider==='claude')!;
        if(r.enabled&&!box.enabled)throw Error('请先开启 Claude 专属收件箱。');
        this.connector.set(r.enabled,box.path);
        return this.snapshot(r.enabled?'投递工具已写入 Claude 本机配置；请正常重开 Claude 并确认本聊天启用工具。':'已移除 ALL 管理的投递工具；其他 Claude 设置保留。');
      }
      case 'copy-inbox':{
        if(typeof r.provider!=='string'||(r.format!=='rule'&&r.format!=='mcp'))break;
        const box=this.inbox.status().find(b=>b.provider===r.provider&&b.enabled);
        if(!box)throw Error('请先开启该工具的专属收件箱。');
        this.copy(r.format==='rule'?deliveryRule(box.provider,box.path):JSON.stringify(connectorConfig(box.path),null,2));
        return this.snapshot(r.format==='rule'?'已复制该来源的投递说明；不会代发消息。':'已复制本机 MCP 配置片段，应合并而非覆盖原设置。');
      }
      case 'refresh':{
        const before=this.inbox.status().reduce((s,b)=>s+b.received,0);
        await this.inbox.drain();
        const added=this.inbox.status().reduce((s,b)=>s+b.received,0)-before;
        const n=await this.collector.refresh();return this.snapshot('本轮新增或更新 '+(n.captured+added)+' 张（专属收件箱 '+added+' 张）。'+(n.skipped?'另有 '+n.skipped+' 个日志本轮无法核对，可手工导入。':'')+'未获授权的来源不会读取。');
      }
      case 'install-available':{
        const rows=(await listTaskPolicies(this.policyHome)).filter(x=>x.status==='available');
        let done=0;const failed:string[]=[];
        if(!this.stewardEnabled()){this.setSteward(true);done++;}
        for(const row of rows){try{const res=await setTaskPolicy(row.id,true,this.policyHome);
          if(res.status==='installed')done++;else failed.push(row.name);}catch{failed.push(row.name);}}
        return this.snapshot('已写入 '+done+' 项规则。'+(failed.length?'未完成：'+failed.join('、')+'，请检查下方状态。':'')+'不会自动重启 Agent 或启用正文读取。');
      }
      case 'policy':{
        if(typeof r.id!=='string'||typeof r.enabled!=='boolean')break;
        if(r.id==='steward'){this.setSteward(r.enabled);return this.snapshot(r.enabled?'总管会在接下来的独立交付中附卡。':'已撤下总管的结算卡规则。');}
        await setTaskPolicy(r.id,r.enabled,this.policyHome);
        return this.snapshot(r.enabled?'规则已写入。请在对应 Agent 的新会话中完成一次任务以验证。':'已撤下 ALL 管理的规则。');
      }
      case 'collect':{
        if((r.provider!=='codex'&&r.provider!=='dsh')||typeof r.enabled!=='boolean')break;
        if(r.includeAccountScoped!==undefined&&(typeof r.includeAccountScoped!=='boolean'||r.provider!=='codex'||!r.enabled))break;
        this.collector.setEnabled(r.provider,r.enabled,{includeAccountScoped:r.includeAccountScoped===true});
        return this.snapshot(r.enabled?'已允许在所选范围内回收从现在起的新结算卡。':'已停止读取该来源；之前保存的结算卡保留。');
      }
      case 'rate':{
        if(typeof r.id!=='string'||!Number.isInteger(r.score)||typeof r.score!=='number'||!Number.isInteger(r.revision)||typeof r.revision!=='number'||
          (r.status!=='accepted'&&r.status!=='rework'&&r.status!=='aborted'))break;
        this.store.rate(r.id,r.score,r.status,r.revision);return this.snapshot('已保存你对这一版交付的评分。');
      }
      case 'import':{
        if(typeof r.source!=='string'||!['codex','dsh','grokbot','antigravity','claude','claude-code','steward','opencode','openclaw','hermes','cursor','trae-cn','cline','other'].includes(r.source)||
          typeof r.session!=='string'||!r.session.trim()||r.session.length>100||/[\p{Cc}\p{Cf}]/u.test(r.session)||
          typeof r.text!=='string'||!r.text.trim()||r.text.length>16000)throw Error('请填写来源、会话名称或代号，并仅粘贴结算卡（不超过 16000 字）。');
        const text=r.text.trim().replace(/\r\n/g,'\n');
        const res=this.store.capture({provider:'manual',profile:r.source,nativeId:r.session.trim(),eventId:createHash('sha256').update(text).digest('hex'),
          at:Date.now(),role:'assistant',final:true,text});
        if(!res)throw Error('没有识别到有效的六项结算卡。请从卡片标题一直复制到第 6 项。');
        return this.snapshot(res.inserted?'已保存，来源标记为手工导入。':'这份结算卡已在记录中，没有重复保存。');
      }
    }
    throw Error('不支持的任务结算操作。');
  }
}
