import {createHash,randomUUID} from 'node:crypto';
import {record,type SourceConfig} from './sources/contracts.mjs';
import {nativeGrokMainEntry,readGrokStable,privateGrokBroadcastRoster,grokSourceScope} from './grok-task-ratings.mjs';
import {validBroadcastBody,metaRelayPrompt} from '../shared/broadcast.js';

type Ports={sources:()=>readonly SourceConfig[];allowed:(activeProfile:string,botId:string)=>boolean;generation:()=>string|null;now?:()=>number};
export type GrokBroadcastTicket={meta?:boolean;id:string;scope:string;generation:string;nonce:string;since:number;target:string;session:string;label:string;digest:string};
export type GrokBroadcastCheck={state:'matched'|'waiting'|'invalid';note:string;sessionId?:string;reply?:string};
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const labelKey=(s:string)=>s.normalize('NFKC').trim().toLowerCase();
// Native nicknames need not be unique. Show the shortest native ID suffix
// that also stays distinct from all naturally occurring labels. Never ask for
// consent on two indistinguishable rows, even when only the ID case differs.
function distinctLabels<T extends {id:string;label:string}>(raw:T[]):T[]{
  const groups=new Map<string,T[]>();for(const bot of raw){const key=labelKey(bot.label);groups.set(key,[...(groups.get(key)??[]),bot]);}
  const decorated=(b:T,n:number)=>b.label+' · ID '+(b.id.length>n?'…':'')+b.id.slice(-n);
  const labels=raw.flatMap(b=>{
    const family=groups.get(labelKey(b.label))!;if(family.length===1)return [b];
    for(let n=1;n<=b.id.length;n++){
      const label=decorated(b,n),key=labelKey(label);
      if(!groups.has(key)&&family.filter(x=>labelKey(decorated(x,n))===key).length===1)return [{...b,label}];
    }
    return []; // no reliably distinguishable display identity
  });
  return labels.filter(b=>labels.filter(x=>labelKey(x.label)===labelKey(b.label)).length===1);
}
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i, hex=/^[a-f0-9]{64}$/;
const eventId=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,149}$/.test(x)&&!x.startsWith('optimistic:');
const clean=(s:unknown):s is string=>typeof s==='string'&&!!s.trim()&&s.length<=4000&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(s);
const norm=(s:string)=>s.replace(/\r\n/g,'\n');
const positive=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
const invalid=(note:string):GrokBroadcastCheck=>({state:'invalid',note});
const waiting=(note:string):GrokBroadcastCheck=>({state:'waiting',note});
const expired=7*24*60*60*1000;
function relayText(t:GrokBroadcastTicket,body:string){
  if(!uuid.test(t.id)||!uuid.test(t.nonce)||!validBroadcastBody(body)||hash(body)!==t.digest)throw Error('本次广播原文或凭证已变化。');
  if(t.meta)return metaRelayPrompt(t.id,body,t.nonce);return 'O 全员广播 · '+t.id+'\n\n'+body+'\n\n只请用自己的话回应你对这条标准的理解，不执行其他操作，不代替其他工具答复，不声称已更新全局规则。为让 O 核实这是本次回复，请将下一行原样作为回复第一行，再另起一行写你的回应：\nO_ACK:'+t.nonce;
}
const noBranch=(x:Record<string,unknown>)=>x.replyTo==null&&x.replyQuote==null&&x.parentThreadId==null&&x.threadRootId==null&&x.parentMessageId==null&&x.deletedAt==null&&x.isEdited!==true&&x.editedAt==null&&x.isPending!==true&&x.pending!==true&&x.optimistic!==true;
function project(raw:unknown,t:GrokBroadcastTicket,body:string,now:number):GrokBroadcastCheck{
  const outer=record(raw),v=record(outer?.value);
  if(outer?.schemaVersion!==1||v?.sessionId!==t.session||!Array.isArray(v.entries)||v.entries.length>240||
     !positive(v.persistedAt)||v.persistedAt>now+60000||!Number.isSafeInteger(v.acceptedSequenceHint)||Number(v.acceptedSequenceHint)<0||
     v.cloudAgentPeerIds!=null&&(!Array.isArray(v.cloudAgentPeerIds)||v.cloudAgentPeerIds.length!==0)||
     v.branched===true||v.isGroup===true||v.threadRootId!=null)
    return invalid('本机缓存身份、分支或格式无法核实。');
  if(v.precedingTimestampMs!=null&&(!Number.isSafeInteger(v.precedingTimestampMs)||Number(v.precedingTimestampMs)<0||Number(v.precedingTimestampMs)>=t.since))
    return invalid('本轮消息可能被截断，无法唯一核对。');
  if(v.persistedAt<t.since)return waiting('还没有晚于本次转达授权的新缓存。');
  const expected=norm(relayText(t,body)),marker='O_ACK:'+t.nonce+'\n',seen=new Set<string>();
  let ownerSeq=0,ownerCount=0,lastAt=0,lastSeq=0,nextHandled=false,answer='';
  for(const rawEntry of v.entries){
    const x=record(rawEntry);
    if(!x)return invalid('本机缓存包含无法辨认的记录。');
    if(x.kind==='event'&&/rollback|rolled-back|reset|branch|fork/i.test(String(record(x.event)?.type??'')))
      return invalid('存在回滚、分支或重置记录，不认领回复。');
    const visible=x.kind==='message'||x.kind==='send-message'||x.kind==='user-attachment';
    if(!visible)continue; // validated consecutive native seq below; hidden gaps cannot join a pair
    if(!positive(x.timestampMs)||!positive(x.seq)||x.seq>Number(v.acceptedSequenceHint)||x.timestampMs>now+60000||x.timestampMs>v.persistedAt||
       !eventId(x.id)||seen.has(x.id)||x.timestampMs<lastAt||x.seq<=lastSeq)return invalid('存在未提交、重复或乱序记录，不能认作已回应。');
    seen.add(x.id);lastAt=x.timestampMs;lastSeq=x.seq;
    if(x.timestampMs<t.since)continue; // do not inspect prior conversation content
    const direct=nativeGrokMainEntry(x)&&noBranch(x);
    const isExactOwner=direct&&x.kind==='message'&&x.role==='user'&&typeof x.content==='string'&&norm(x.content)===expected;
    if(isExactOwner){ownerCount++;ownerSeq=x.seq;continue;}
    if(!ownerSeq||nextHandled)continue;
    nextHandled=true;
    if(!direct||x.seq!==ownerSeq+1)continue;
    const m=record(x.message);
    const content=x.kind==='message'&&x.role==='assistant'?x.content:
      x.kind==='send-message'&&(x.role==null||x.role==='assistant')&&m?.type==='text'&&nativeGrokMainEntry(m)&&noBranch(m)&&(m.role==null||m.role==='assistant')&&
      (m.attachments==null||Array.isArray(m.attachments)&&m.attachments.length===0)&&(m.images==null||Array.isArray(m.images)&&m.images.length===0)?m.content:null;
    if(typeof content!=='string'||content.length>4500)continue;
    const normalized=norm(content).trim();
    if(normalized.startsWith(marker)){const rest=normalized.slice(marker.length).trim();if(clean(rest))answer=rest;}
  }
  if(!ownerCount)return waiting('尚未发现本人在所选私人会话完整发出本次带编号的转达。');
  if(ownerCount!==1)return invalid('同一转达出现多次，不能唯一关联原生回复。');
  if(!nextHandled)return waiting('已找到本人转达；还没有紧接其后的完整回复。');
  if(!answer)return invalid('未找到紧接本人转达、带本轮编号的原生助手回复，不认领其他消息。');
  return {state:'matched',note:'已核对所选私人 Bot 原会话中的本人完整转达和本轮原生回复；不是自动代发，也不是全局规则回执。',sessionId:t.session,reply:answer};
}
export function createGrokBroadcastRelay(p:Ports){
  const now=p.now??Date.now;
  const roster=()=>{
    const gen=p.generation(),sources=p.sources().filter(s=>s.provider==='grokbot');
    if(typeof gen!=='string'||!gen.length||gen.length>512||sources.length!==1)throw Error('未接入唯一有效的 Grok Bot 本机来源。');
    const source=sources[0],r=privateGrokBroadcastRoster(source),scope=grokSourceScope(source);
    const bots=distinctLabels(r.bots.filter(x=>p.allowed(r.profile,x.id))).map(x=>({...x,token:hash(JSON.stringify([gen,scope,r.profile,x.id,x.session,x.label]))}));
    return {r,bots,gen,scope};
  };
  const lookup=(token:string)=>{
    const store=roster(),bot=store.bots.find(b=>b.token===token);if(!bot)throw Error('账户、来源、授权或所选私人 Bot 已变化。');return {...store,bot};
  };
  return {
    setupRoster(){const {r,bots,scope,gen}=roster(),b=bots.find(x=>x.id===r.metaIds[0]&&x.label==='META');
      return {scope:hash(JSON.stringify([scope,r.profile])),generation:gen,possible:r.metaNames,address:r.metaNames===1&&r.metaIds.length===1&&b?hash(JSON.stringify([b.id,b.session])):null};},
    meta(){const {r,bots,scope}=roster();const b=bots.find(x=>x.id===r.metaIds[0]&&x.label==='META');
      if(r.metaIds.length!==1||!b)throw Error('未找到唯一可核对的本人私人 META Bot。不会改用其他 Bot。');
      return {scope:hash(JSON.stringify([scope,r.profile])),address:hash(JSON.stringify([b.id,b.session])),token:b.token,label:'META'};},
    choices():{token:string;label:string}[]{try{return roster().bots.map(({token,label})=>({token,label}));}catch{return [];}},
    prepare({id,body,token,meta}:{id:string;body:string;token:string;meta?:boolean}):GrokBroadcastTicket{
      if(!uuid.test(id)||!hex.test(token)||!validBroadcastBody(body))throw Error('无效的广播或私人 Bot 选择。');
      const {bot,gen}=lookup(token);
      return {id,...(meta?{meta:true}:{}),scope:token,generation:gen,nonce:randomUUID(),since:now(),target:bot.id,session:bot.session,label:bot.label,digest:hash(body)};
    },
    plainText:relayText,
    check(t:GrokBroadcastTicket,body:string):GrokBroadcastCheck{
      try{
        const at=now();
        if(!t||!hex.test(t.scope)||!positive(t.since)||t.since>at||at-t.since>expired||!t.generation||t.generation!==p.generation())return invalid('单次核对已过期或授权已变化，请重新选择。');
        relayText(t,body);
        const {r,bot,gen}=lookup(t.scope);
        if(bot.id!==t.target||bot.session!==t.session||gen!==t.generation)return invalid('所选账户或会话已变化。');
        const file=r.file(bot.id);let snap;
        try{snap=readGrokStable(r.d,file,1024*1024);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return waiting('该私人 Bot 的本机缓存尚未同步。');throw e;}
        const checked=project(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(snap.bytes)),t,body,at);
        // Do not release even an already projected reply if the native slice,
        // active account, per-source grant, selection or forgotten status changed.
        const after=lookup(t.scope);
        if(after.gen!==gen||after.bot.id!==bot.id||after.bot.session!==bot.session||after.r.d.checkFile(file).fingerprint!==snap.mark||p.generation()!==gen||
          !p.allowed(after.r.profile,bot.id))return invalid('核对期间身份、权限或缓存已变化；未记录。');
        return checked;
      }catch{return invalid('无法安全核对所选私人 Bot 的本机缓存；未读取其他会话，也未记录回复。');}
    }
  };
}
