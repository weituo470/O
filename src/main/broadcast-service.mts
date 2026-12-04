import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {extractBroadcast,validBroadcastBody,type BroadcastView,type BroadcastTarget,type RelayTarget,type ContactProof} from '../shared/broadcast.js';

type Rule = {id:string;name:string;status:'available'|'manual'|'blocked'|'absent';path:string|null;note:string;revision:string|null};
type RuleResult = {status:'written'|'already'|'manual'|'absent'|'blocked';note:string;path:string|null};
type DeliveryResult = {state:'replied'|'unavailable'|'failed'|'uncertain';detail:string;sessionId?:string;turnId?:string;reply?:string};
type MaybeAsync<T>=T|Promise<T>;
export type RelayCheck={state:'matched'|'waiting'|'invalid';note:string;reply?:string;sessionId?:string};
type BoundRelay={prompt:string;check:()=>MaybeAsync<RelayCheck>};
export type MetaAddress={scope:string;address:string;label:string;token:string};
export type ManualRelay={meta?:()=>MetaAddress;choices:()=>MaybeAsync<{token:string;label:string}[]>;prepare:(v:{id:string;body:string;token:string;meta?:boolean})=>MaybeAsync<BoundRelay>;consent:(label:string,owner:number)=>Promise<boolean>};
export type BroadcastPorts = {
  rules:()=>Rule[]; chat:(id:string)=>Promise<{state:'ready'|'manual'|'unavailable';note:string;stamp?:string|null;selected?:boolean}>;
  write:(id:string,key:string,body:string,rev:string)=>RuleResult;
  verify:(id:string,key:string,body:string)=>boolean;
  deliver:(r:{target:string;broadcastId:string;text:string;expectedStamp:string},signal:AbortSignal)=>Promise<DeliveryResult>;
  confirm:(body:string,selected:BroadcastTarget[],owner:number)=>Promise<boolean>;
  proof?:(broadcastId:string)=>Promise<ContactProof>;
  recover?:(broadcastId:string)=>Promise<ContactProof>;
  recoveryThread?:(broadcastId:string)=>string|null;
  openContact?:(threadId:string)=>Promise<void>;
  relays?:Partial<Record<RelayTarget,ManualRelay>>;
};
type Draft={view:BroadcastView;rev:Map<string,string|null>;stamps:Map<string,string>;owner:number;busy:boolean};
const UUID=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu;
const keys=(o:Record<string,unknown>,...k:string[])=>Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x));
export class BroadcastService {
  private drafts=new Map<string,Draft>();
  private live=new Map<string,AbortController>();
  private relay=new Map<string,{owner:number;target:RelayTarget;bound:BoundRelay;label:string;expires:number}>();
  private gettingConsent=false;
  private closed=false;
  constructor(private db:DatabaseSync,private p:BroadcastPorts,private now:()=>number=Date.now){
    db.exec('CREATE TABLE IF NOT EXISTS o_broadcast(id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, payload TEXT NOT NULL) STRICT');
  }
  private resolveMeta(tool:RelayTarget){const m=this.p.relays?.[tool]?.meta?.();if(!m)throw Error('当前工具尚未提供 META 联络通道。');
    this.db.exec('CREATE TABLE IF NOT EXISTS o_meta_contact(tool TEXT NOT NULL,scope TEXT NOT NULL,address TEXT NOT NULL,PRIMARY KEY(tool,scope)) STRICT; CREATE TABLE IF NOT EXISTS o_meta_route(id TEXT PRIMARY KEY,tool TEXT NOT NULL,scope TEXT NOT NULL,address TEXT NOT NULL,token TEXT NOT NULL) STRICT');
    const saved=this.db.prepare('SELECT address FROM o_meta_contact WHERE tool=? AND scope=?').get(tool,m.scope);
    if(saved&&saved.address!==m.address)throw Error('原 META 联络对象已变化，不会把同名对象当作原会话。');return m;}
  private read(id?:string):BroadcastView|null{
    const row=id?this.db.prepare('SELECT payload FROM o_broadcast WHERE id=?').get(id):this.db.prepare('SELECT payload FROM o_broadcast ORDER BY created_at DESC,rowid DESC LIMIT 1').get();
    if(!row)return null;
    const v=JSON.parse(String(row.payload)) as BroadcastView;
    if(v.phase==='running'&&!this.live.has(v.id)){
      // The writer may have stopped between an external effect and its receipt. Never replay it.
      for(const t of v.targets){
        if(t.rule.state==='pending'){
          let verified=false;try{verified=this.p.verify(t.id,v.id,v.body);}catch{}
          t.rule=verified?{state:'written',note:'已从原工具的规则文件重新核对。'}:{state:'unknown',note:'未取到写入回执；未重写。'};
        }
        if(t.chat.state==='pending')t.chat={state:'unknown',note:'未取到本轮会话回复；不自动重发。'};
      }
      v.phase='done'; // read projection only: do not modify another live instance's ledger
    }
    return v;
  }
  private decorate(v:BroadcastView|null,owner:number,dest?:RelayTarget,before?:string){
    if(!v)return null;
    const unresolved=v.targets.find(t=>t.id==='codex'&&t.selected&&t.chat.state==='unknown');
    if(unresolved&&this.p.recover){const sid=this.p.recoveryThread?.(v.id)??(v.contactOnly?unresolved.chat.sessionId:null);if(sid){unresolved.chat.sessionId=sid;unresolved.chat.canRecover=true;}}
    const query="SELECT id,created_at,substr(json_extract(payload,'$.body'),1,60) AS title FROM o_broadcast ";
    const rows=this.db.prepare(query+(before?'WHERE (created_at,rowid)<(SELECT created_at,rowid FROM o_broadcast WHERE id=?) ':'')+'ORDER BY created_at DESC,rowid DESC LIMIT 31').all(...(before?[before]:[]));
    v.historyMore=rows.length>30;v.history=rows.slice(0,30).map(r=>({id:String(r.id),at:Number(r.created_at),title:String(r.title)}));
    const key=dest?v.id+':'+dest:[...this.relay.keys()].reverse().find(k=>k.startsWith(v.id+':')&&this.relay.get(k)?.owner===owner);
    const ticket=key?this.relay.get(key):undefined;
    if(ticket&&ticket.expires<=this.now())this.relay.delete(key!);
    else if(ticket?.owner===owner)v.relay={target:ticket.target,label:ticket.label,prompt:ticket.bound.prompt,note:'只在选定的原会话手动发送。收到它的回复后，再回这里核对。'};
    return v;
  }
  private update(v:BroadcastView){if(!this.closed)this.db.prepare('UPDATE o_broadcast SET payload=? WHERE id=?').run(JSON.stringify(v),v.id);}
  async execute(raw:unknown,owner:number):Promise<BroadcastView|null>{
    if(this.closed||!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('无效的广播请求。');
    const c=raw as Record<string,unknown>;
    for(const [id,d] of this.relay)if(d.expires<=this.now())this.relay.delete(id);
    for(const [id,d] of this.drafts)if(!d.busy&&d.view.createdAt<this.now()-900000)this.drafts.delete(id);
    if(c.op==='latest'&&keys(c,'op'))return this.decorate(this.read(),owner);
    const mt=c.op==='meta-preview'&&keys(c,'op','text','target')&&(c.target==='dsh'||c.target==='grokbot')?c.target:undefined;
    if((mt||(c.op==='preview'||c.op==='contact-preview')&&keys(c,'op','text'))&&typeof c.text==='string'){
      const contactOnly=!!mt||c.op==='contact-preview',body=contactOnly?c.text.trim():extractBroadcast(c.text);if(!body||!validBroadcastBody(body)||/<!--\s*(?:O:BROADCAST|ALL:TASK-SETTLEMENT)/iu.test(body))throw Error('广播需要 1–4000 字原文，全员广播须带明确称呼，不能包含规则控制标记。');
      const rules:Rule[]=contactOnly?[{id:mt??'codex',name:mt==='grokbot'?'Grok Bot · META':mt==='dsh'?'DSH · META / O':'Codex',status:'absent',path:null,revision:null,note:'仅发送到固定联络会话，不写全局规则。'}]:this.p.rules();
      const stamps=new Map<string,string>();if(mt){const m=this.resolveMeta(mt);stamps.set(mt,m.token);}
      const targets:BroadcastTarget[]=await Promise.all(rules.map(async r=>{
        const chat=mt?{state:'manual' as const,selected:true,note:'原会话转达；核对到原生回复后才算收到。',stamp:null}:await this.p.chat(r.id).catch(()=>({state:'unavailable' as const,note:'无法核对本机投递能力。',stamp:null,selected:false}));
        if(chat.stamp)stamps.set(r.id,chat.stamp);
        return {id:r.id,name:r.name,selected:r.status==='available'||chat.state==='ready'||chat.selected===true,
          rule:{state:r.status==='available'?'ready':r.status==='manual'?'manual':'unavailable',note:[r.path,r.note].filter(Boolean).join(' · ')},chat:{state:chat.state,note:chat.note}};
      }));
      if(this.closed)throw Error('O 已关闭。');
      for(const [id,d] of this.drafts)if(d.owner===owner&&!d.busy)this.drafts.delete(id);
      const view:BroadcastView={id:randomUUID(),body,createdAt:this.now(),phase:'draft',targets,...(contactOnly?{contactOnly:true}:{}),...(mt?{metaTarget:mt}:{})};
      this.drafts.set(view.id,{view,rev:new Map(rules.map(r=>[r.id,r.revision])),stamps,owner,busy:false});
      return structuredClone(view);
    }
    if(typeof c.id!=='string'||!UUID.test(c.id))throw Error('无效的广播编号。');
    const key=c.id,d=this.drafts.get(key);
    if(c.op==='history-more'&&keys(c,'op','id','beforeId')&&typeof c.beforeId==='string'&&UUID.test(c.beforeId))return this.decorate(this.read(key),owner,undefined,c.beforeId);
    if(c.op==='get'&&keys(c,'op','id'))return d?.owner===owner?structuredClone(d.view):this.decorate(this.read(key),owner);
    if(c.op==='contact-recover'&&keys(c,'op','id')){
      const v=this.read(key),i=v?.targets.findIndex(t=>t.id==='codex'&&t.selected)??-1;
      if(!v||i<0||!this.p.recover||this.live.has(key))throw Error('没有可重新核对的联络会话。');
      const prev=v.targets[i].chat;
      if(prev.state!=='unknown'&&prev.state!=='replied')throw Error('这次投递没有待核对的原回复。');
      const proof=await this.p.recover(key);
      if(proof.broadcastId!==key||proof.body!==v.body||!UUID.test(proof.sessionId)||!proof.turnId||!proof.itemId||!proof.reply.trim()||prev.sessionId&&proof.sessionId!==prev.sessionId)throw Error('原回复与广播不一致，未登记。');
      const chat={state:'replied',note:'已从固定联络会话重新核对本轮原回复；未重发。',sessionId:proof.sessionId,turnId:proof.turnId,reply:proof.reply};
      // Modify this destination only, never another tool's result or the global-rule lane.
      this.db.prepare("UPDATE o_broadcast SET payload=json_set(payload,?,json(?)) WHERE id=?").run('$.targets['+i+'].chat',JSON.stringify(chat),key);
      return {...this.decorate(this.read(key),owner)!,proof};
    }
    if((c.op==='contact-proof'||c.op==='contact-open')&&keys(c,'op','id')){
      const v=this.read(key),t=v?.targets.find(x=>x.id==='codex'&&x.selected);
      if(!v||!this.p.proof||t?.chat.state!=='replied'||!t.chat.turnId)throw Error('这条广播没有可定位的 Codex 原回复。');
      const proof=await this.p.proof(key);
      if(proof.broadcastId!==key||proof.body!==v.body||!UUID.test(proof.sessionId)||proof.sessionId!==t.chat.sessionId||proof.turnId!==t.chat.turnId||!proof.itemId||!proof.reply.trim())throw Error('原会话与本条广播的凭据不一致，未展示其他回复。');
      if(c.op==='contact-open'){
        if(!this.p.openContact)throw Error('当前环境未启用打开 Codex 桌面的功能。');
        await this.p.openContact(proof.sessionId);v.contactNotice='已请求打开这条 Codex 原会话；桌面不保证滚动到本条回复。';
      }
      return {...this.decorate(v,owner)!,proof};
    }
    if(c.op==='meta-prepare'||c.op==='relay-choose'||c.op==='relay-prepare'||c.op==='relay-check'){
      if(c.target!=='grokbot'&&c.target!=='dsh')throw Error('不支持此工具的转达核对。');
      const dest=c.target,relayKey=key+':'+dest,p=this.p.relays?.[dest],v=this.read(key),t=v?.targets.find(t=>t.id===dest&&t.selected);
      if(!p||!v||v.phase!=='done'||!t||t.chat.state!=='manual')throw Error('仅可核对本人确认过、尚待转达的工具。');
      // A crashed/other-instance projection may DISPLAY unknown outcomes; never change the live writer's journal from it.
      if(!this.db.prepare("SELECT 1 FROM o_broadcast WHERE id=? AND json_extract(payload,'$.phase')='done'").get(key))throw Error('这条广播的原写入进程尚未确认结束，不能追加回执。');
      if(v.metaTarget&&dest!==v.metaTarget)throw Error('不是本条联络消息的收件人。');
      const metaRoute=()=>{const m=this.resolveMeta(dest),row=this.db.prepare('SELECT * FROM o_meta_route WHERE id=? AND tool=?').get(key,dest);
        if(!row||row.address!==m.address||row.scope!==m.scope||row.token!==m.token)throw Error('META 对象或授权已变化，未读取其他聊天。');return m;};
      if(v.metaTarget&&(c.op==='relay-choose'||c.op==='relay-prepare'))throw Error('META 联络不能更换收件人。');
      if(c.op==='meta-prepare'&&keys(c,'op','id','target')&&v.metaTarget){if(this.gettingConsent)throw Error('请先完成当前确认。');
        this.gettingConsent=true;try{const m=metaRoute();if(!await p.consent(m.label,owner)||this.closed)throw Error('未授权，没有读取正文。');
          const bound=await p.prepare({id:key,body:v.body,token:metaRoute().token,meta:true});this.relay.set(relayKey,{owner,target:dest,bound,label:m.label,expires:this.now()+1800000});return this.decorate(v,owner,dest);
        }finally{this.gettingConsent=false;}}
      if(c.op==='relay-choose'&&keys(c,'op','id','target')){
        if(this.relay.get(relayKey)?.owner===owner)return this.decorate(v,owner,dest);
        const choices=await p.choices();return {...v,relay:{target:dest,choices,note:choices.length?'选择本次转达的原会话。此时仅读名单，不读正文。':'没有可核对的原会话；请检查此工具是否已接入。'}};
      }
      if(c.op==='relay-prepare'&&keys(c,'op','id','token','target')&&typeof c.token==='string'&&c.token.length<=160){
        if(this.gettingConsent)throw Error('请先完成当前确认。');
        const target=(await p.choices()).find(x=>x.token===c.token);if(!target)throw Error('所选会话已变化。请重新选择。');
        this.gettingConsent=true;
        try{
          if(!await p.consent(target.label,owner)||this.closed)throw Error('未授权，没有读取会话正文。');
          const bound=await p.prepare({id:key,body:v.body,token:target.token});
          this.relay.set(relayKey,{owner,target:dest,bound,label:target.label,expires:this.now()+1800000});
          return this.decorate(v,owner,dest);
        }finally{this.gettingConsent=false;}
      }
      if(c.op==='relay-check'&&keys(c,'op','id','target')){
        const bound=this.relay.get(relayKey);if(!bound||bound.target!==dest||bound.owner!==owner||bound.expires<=this.now())throw Error('本次转达已过期或不在原窗口；请重新选择并授权。');
        if(v.metaTarget)metaRoute();const r=await bound.bound.check();if(v.metaTarget)metaRoute();
        if(this.closed||this.relay.get(relayKey)!==bound||bound.expires<=this.now())throw Error('核对范围已变化，未记录回执。');
        if(r.state==='matched'&&r.reply?.trim()&&r.sessionId?.trim()){
          const current=this.read(key),row=current?.targets.find(x=>x.id===dest&&x.selected);
          if(!current||!row||row.chat.state!=='manual')throw Error('原回执已变化，未覆盖。');
          row.chat={state:'replied',reply:r.reply,sessionId:r.sessionId,note:r.note};this.update(current);this.relay.delete(relayKey);return this.decorate(current,owner);
        }
        if(r.state==='invalid')this.relay.delete(relayKey);
        const result=this.decorate(v,owner,dest)!;result.relay={...result.relay,target:dest,note:r.note};return result;
      }
      throw Error('无效的转达请求。');
    }
    if(c.op==='dismiss'&&keys(c,'op','id')){
      if(d?.owner===owner&&!d.busy)this.drafts.delete(key);
      return null;
    }
    if(c.op!=='confirm'||!keys(c,'op','id','targets')||!Array.isArray(c.targets)||!c.targets.length||c.targets.length>32||!c.targets.every(x=>typeof x==='string')||new Set(c.targets).size!==c.targets.length)throw Error('无效的广播目标。');
    if(!d){const saved=this.read(key);if(saved)return this.decorate(saved,owner);throw Error('广播预览已失效，请重新预览。');}
    if(d.owner!==owner||d.busy||this.live.size>0||[...this.drafts.values()].some(x=>x.busy))throw Error('请等待当前广播，或在原窗口确认。');
    const ids=new Set<string>(c.targets as string[]),v=structuredClone(d.view),selected=v.targets.filter(t=>ids.has(t.id));
    if(selected.length!==ids.size)throw Error('广播目标不在本次预览内。');
    if(v.metaTarget&&(selected.length!==1||selected[0].id!==v.metaTarget))throw Error('META 目标不一致。');
    if(v.contactOnly&&!v.metaTarget&&(selected.length!==1||selected[0].id!=='codex'||selected[0].chat.state!=='ready'))throw Error('Codex 联络会话暂不可用，未投递。');
    d.busy=true;
    try{
      if(!await this.p.confirm(v.body,selected,owner))throw Error('已取消，没有写规则，也没有发送消息。');
      if(this.closed||this.now()-v.createdAt>900000)throw Error('确认已过期，请重新预览。');
      for(const t of v.targets){
        t.selected=ids.has(t.id);
        if(t.selected&&t.rule.state==='ready')t.rule={...t.rule,state:'pending'};
        if(t.selected&&t.chat.state==='ready')t.chat={...t.chat,state:'pending'};
      }
      if(v.metaTarget){const m=this.resolveMeta(v.metaTarget);if(m.token!==d.stamps.get(v.metaTarget))throw Error('目标已变化，未转达。');
        this.db.prepare('INSERT OR IGNORE INTO o_meta_contact VALUES(?,?,?)').run(v.metaTarget,m.scope,m.address);this.resolveMeta(v.metaTarget);
        this.db.prepare('INSERT INTO o_meta_route VALUES(?,?,?,?,?)').run(key,v.metaTarget,m.scope,m.address,m.token);}
      v.phase='running';
      // The persistent reservation precedes both file writes and delivery. No auto-retry.
      this.db.prepare('INSERT INTO o_broadcast(id,created_at,payload) VALUES(?,?,?)').run(key,v.createdAt,JSON.stringify(v));
      const controller=new AbortController();this.live.set(key,controller);this.drafts.delete(key);
      void this.run(v,d.rev,d.stamps,controller).catch(()=>{/* A journal failure must not trigger another dispatch. */}).finally(()=>this.live.delete(key));
      return this.decorate(structuredClone(v),owner);
    }finally{d.busy=false;}
  }
  private async run(v:BroadcastView,rev:Map<string,string|null>,stamps:Map<string,string>,ctrl:AbortController){
    // Isolate failures by destination: a missing manual channel does not cancel supported agents.
    await Promise.all(v.targets.filter(t=>t.selected).map(async t=>{
      if(t.rule.state==='pending'){
        try{
          const expected=rev.get(t.id);if(!expected)throw Error();
          const r=this.p.write(t.id,v.id,v.body,expected);
          t.rule={state:r.status==='written'||r.status==='already'?'written':r.status==='manual'?'manual':'failed',note:[r.path,r.note].filter(Boolean).join(' · ')};
        }catch{t.rule={state:'failed',note:'未能核实写入；未替换原规则。'};}
        this.update(v);
      }
      if(t.chat.state==='pending'&&!this.closed){
        let r:DeliveryResult;
        try{r=await this.p.deliver({target:t.id,broadcastId:v.id,text:v.body,expectedStamp:stamps.get(t.id)??''},ctrl.signal);}
        catch{r={state:'uncertain',detail:'没有可核实的本轮回执，不自动重发。'};}
        if(this.closed)return;
        if(r.state==='replied'&&r.reply?.trim()&&r.sessionId?.trim()){
          t.chat={state:'replied',note:r.detail,sessionId:r.sessionId,reply:r.reply,...(r.turnId?{turnId:r.turnId}:{})};
        }else t.chat={state:r.state==='failed'?'failed':r.state==='unavailable'?'unavailable':'unknown',note:r.detail,...(r.sessionId?{sessionId:r.sessionId}:{})};
        this.update(v);
      }
    }));
    v.phase='done';this.update(v);
  }
  close(){this.closed=true;for(const c of this.live.values())c.abort();this.drafts.clear();this.relay.clear();}
}
