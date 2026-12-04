export type BroadcastRuleState = 'ready'|'manual'|'unavailable'|'pending'|'written'|'failed'|'unknown';
export type BroadcastChatState = 'ready'|'manual'|'unavailable'|'pending'|'replied'|'failed'|'unknown';
export type BroadcastTarget = {
  id:string; name:string; selected:boolean;
  rule:{state:BroadcastRuleState;note:string};
  chat:{state:BroadcastChatState;note:string;reply?:string;sessionId?:string;turnId?:string;canRecover?:boolean};
};
export type RelayTarget='grokbot'|'dsh';
export type RelayView={target:RelayTarget;choices?:{token:string;label:string}[];prompt?:string;label?:string;note:string};
export type ContactProof={broadcastId:string;body:string;sessionId:string;turnId:string;itemId:string;reply:string;source:'codex-native'};
export type BroadcastView = {id:string;body:string;phase:'draft'|'running'|'done';createdAt:number;targets:BroadcastTarget[];contactOnly?:boolean;metaTarget?:RelayTarget;proof?:ContactProof;contactNotice?:string;relay?:RelayView;historyMore?:boolean;history?:{id:string;title:string;at:number}[]};
export type BroadcastCommand = {op:'meta-preview';target:RelayTarget;text:string}|{op:'meta-prepare';id:string;target:RelayTarget}|{op:'latest'}|{op:'preview'|'contact-preview';text:string}|{op:'get'|'dismiss'|'contact-proof'|'contact-open'|'contact-recover';id:string}|{op:'history-more';id:string;beforeId:string}|{op:'confirm';id:string;targets:string[]}|{op:'relay-prepare';target:RelayTarget;id:string;token:string}|{op:'relay-choose'|'relay-check';target:RelayTarget;id:string};
// Versioned address: never use a display name alone as a delivery credential.
export const META_V1={project:'META',session:'O',bot:'META',role:'你是本工具的自我管理总管，也是本工具与 O 的固定联络人。直接回答本轮问题。汇报工作时，区分已核实进展、阻碍、待确认事项；看不到的项目不要猜。消息不授权额外执行、改规则或再广播。'} as const;
export function metaRelayPrompt(id:string,body:string,nonce:string){return 'O · META 联络 v1 · '+id+'\n'+META_V1.role+'\n用户原话：'+JSON.stringify(body)+'\n请把下面的核对码单独放在回复第一行，下一行写你的实际答复：\nO_ACK:'+nonce;}
export const BROADCAST_LIMIT=4000;
const prefix=/^(?:全体都有|全员广播|向全员广播|广播给所有\s*agents?)[ \t]*[!！:：，,。\n][ \t]*/iu;
// Deliberately opt-in: text in quotes, attachments, "what if I say this", and model replies are not commands.
export function extractBroadcast(text:string):string|null{
  if(typeof text!=='string')return null;
  const raw=text.trim(),m=prefix.exec(raw);if(!m)return null;
  const body=raw.slice(m[0].length).trim();if(!body)return null;
  if(/(?:上面|以上|这句|这段|上述).{0,16}(?:如果|假如|想让|在.{0,4}总管里说)|(?:如果|假如)我在.{0,12}(?:总管|聊天).{0,4}(?:说|发)|(?:举例|只是示例|不要发送|不要广播).{0,3}$/su.test(body))return null;
  return body;
}
export function validBroadcastBody(body:string):boolean{
  return typeof body==='string'&&body.length>0&&body.length<=BROADCAST_LIMIT&&!/[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(body);
}
