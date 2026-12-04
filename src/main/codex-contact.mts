import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {BroadcastDeliveryPorts,BroadcastDeliveryRequest} from './broadcast-delivery.mjs';
import type {ContactProof} from '../shared/broadcast.js';
import {createCodexContactTransport} from './codex-contact-transport.mjs';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
type Transport=ReturnType<typeof createCodexContactTransport>;
type Outcome={state:'replied'|'unavailable'|'failed'|'uncertain';detail:string;sessionId?:string;turnId?:string;reply?:string};
// The binding belongs to this install + the actual subscription identity, not to the
// current project, most recent chat, executable version, selected row or window.
export function createCodexContact(db:DatabaseSync,ports:BroadcastDeliveryPorts,wire:Transport=createCodexContactTransport(ports)){
  db.exec(`
    CREATE TABLE IF NOT EXISTS o_codex_contact_slot(
      scope TEXT PRIMARY KEY, thread TEXT UNIQUE, holder TEXT, lease_until INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS o_codex_contact_turn(
      broadcast TEXT PRIMARY KEY, scope TEXT NOT NULL, body TEXT NOT NULL, thread TEXT,
      turn TEXT, item TEXT, reply_hash TEXT, UNIQUE(thread,turn), UNIQUE(thread,turn,item)
    ) STRICT;
  `);
  const tx=<T,>(f:()=>T):T=>{db.exec('BEGIN IMMEDIATE');try{const r=f();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}};
  const receipt=(id:string)=>db.prepare('SELECT * FROM o_codex_contact_turn WHERE broadcast=?').get(id);
  async function proof(broadcastId:string):Promise<ContactProof>{
    const row=receipt(broadcastId);
    if(!row?.thread||!row.turn||!row.item||!row.reply_hash)throw Error('这条广播没有完整的原回复凭据。');
    const addr={broadcastId,scopeKey:String(row.scope),threadId:String(row.thread),turnId:String(row.turn),itemId:String(row.item),body:String(row.body)};
    const r=await wire.readOriginal(addr);
    if(r.state!=='reply-received')throw Error(r.reason);
    if(r.sessionId!==addr.threadId||r.turnId!==addr.turnId||r.itemId!==addr.itemId||r.scopeKey!==addr.scopeKey||hash(r.reply)!==row.reply_hash)throw Error('原生回复与发送时的回执不一致，未用缓存代替。');
    return {broadcastId,body:String(row.body),sessionId:r.sessionId,turnId:r.turnId,itemId:r.itemId,reply:r.reply,source:'codex-native'};
  }
  const recoveryThread=(id:string)=>{const s=receipt(id)?.thread;return typeof s==='string'&&uuid.test(s)?s:null;};
  async function recover(id:string):Promise<ContactProof>{
    const row=receipt(id);
    if(!row?.thread||!uuid.test(String(row.thread)))throw Error('本条广播没有已登记的原生会话，不会从其他会话猜测。');
    if(row.turn)return proof(id);
    const addr={broadcastId:id,threadId:String(row.thread),scopeKey:String(row.scope),body:String(row.body)};
    const r=await wire.recoverOriginal(addr);
    if(r.state!=='reply-received')throw Error(r.reason);
    if(r.scopeKey!==addr.scopeKey||r.sessionId!==addr.threadId||!r.itemId||!r.turnId||!r.reply.trim())throw Error('不属于这条广播的原回复，未登记。');
    tx(()=>{
      const result=db.prepare('UPDATE o_codex_contact_turn SET turn=?,item=?,reply_hash=? WHERE broadcast=? AND thread=? AND scope=? AND turn IS NULL').run(r.turnId,r.itemId,hash(r.reply),id,r.sessionId,r.scopeKey);
      if(!result.changes){const current=receipt(id);if(current?.turn!==r.turnId||current.item!==r.itemId||current.reply_hash!==hash(r.reply))throw Error('原回执已变化，未覆盖。');}
    });
    return {broadcastId:id,body:addr.body,sessionId:r.sessionId,turnId:r.turnId,itemId:r.itemId,reply:r.reply,source:'codex-native'};
  }
  async function deliver(req:BroadcastDeliveryRequest,signal:AbortSignal):Promise<Outcome>{
    if(req.target!=='codex'||!uuid.test(req.broadcastId))return {state:'failed',detail:'不是有效的 Codex 投递。'};
    const id=req.broadcastId;
    if(receipt(id))return {state:'uncertain',detail:'此广播已经登记，不重复发送。'};
    let scope='',bound='',acquired=false;
    try{
      const r=await wire.send({broadcastId:id,text:req.text,expectedStamp:req.expectedStamp,
        resolveThread:async key=>tx(()=>{
          if(acquired||!key||key.length>256||signal.aborted)throw Error('联络身份未核实，未发送。');
          db.prepare('INSERT OR IGNORE INTO o_codex_contact_slot(scope) VALUES(?)').run(key);
          const row=db.prepare('SELECT thread,holder,lease_until FROM o_codex_contact_slot WHERE scope=?').get(key)!;
          if(row.holder&&(!row.thread||Number(row.lease_until)>Date.now()))throw Error(row.thread?'Codex 联络会话正在投递；没有插队或重发。':'首次会话正在建立或回执曾中断；不冒险另开一个会话。');
          db.prepare('INSERT INTO o_codex_contact_turn(broadcast,scope,body) VALUES(?,?,?)').run(id,key,req.text);
          db.prepare('UPDATE o_codex_contact_slot SET holder=?,lease_until=? WHERE scope=?').run(id,Date.now()+15*60000,key);
          scope=key;bound=String(row.thread??'');acquired=true;
          return bound||undefined;
        }),
        onBound:async(thread,key)=>tx(()=>{
          if(!acquired||signal.aborted||key!==scope||!uuid.test(thread)||(bound&&bound!==thread))throw Error('本次目标与固定联络身份不一致。');
          if(db.prepare('UPDATE o_codex_contact_slot SET thread=? WHERE scope=? AND holder=? AND (thread IS NULL OR thread=?)').run(thread,scope,id,thread).changes!==1)throw Error('未能保存唯一联络会话。');
          db.prepare('UPDATE o_codex_contact_turn SET thread=? WHERE broadcast=? AND scope=?').run(thread,id,scope);
          bound=thread;
        })
      },signal);
      if(r.state!=='reply-received'){
        if(acquired&&!bound&&r.unsent)db.prepare('DELETE FROM o_codex_contact_slot WHERE scope=? AND holder=? AND thread IS NULL').run(scope,id);
        return {state:r.state==='manual'?'unavailable':r.state==='failed'?'failed':'uncertain',detail:r.reason,...(bound?{sessionId:bound}:{})};
      }
      if(!acquired||!bound||r.sessionId!==bound||r.scopeKey!==scope||!r.turnId||!r.itemId||!r.reply.trim())throw Error('原回复无法归属到这次投递。');
      tx(()=>{
        const slot=db.prepare('SELECT thread,holder FROM o_codex_contact_slot WHERE scope=?').get(scope);
        if(slot?.holder!==id||slot.thread!==bound)throw Error('联络会话占用已变化，未记录回执。');
        db.prepare('UPDATE o_codex_contact_turn SET thread=?,turn=?,item=?,reply_hash=? WHERE broadcast=? AND scope=?').run(bound,r.turnId,r.itemId,hash(r.reply),id,scope);
      });
      return {state:'replied',detail:'已核实固定联络会话中的本轮原回复。',sessionId:bound,turnId:r.turnId,reply:r.reply};
    }catch(e){return {state:'uncertain',detail:e instanceof Error?e.message:'未核实投递结果，不自动重发。',...(bound?{sessionId:bound}:{})};}
    finally{
      // If first creation may have reached Codex but we lost its ID, keep the
      // reservation. A later launch must not create another chat by guessing.
      if(acquired&&bound)db.prepare('UPDATE o_codex_contact_slot SET holder=NULL,lease_until=0 WHERE scope=? AND holder=?').run(scope,id);
    }
  }
  return {deliver,proof,recover,recoveryThread};
}
