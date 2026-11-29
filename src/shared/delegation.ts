import type {ContinuationResult,Provider} from './desktop.js';
export type DispatchTarget=Provider;
export type DispatchPhase='starting'|'running'|'finished'|'failed'|'interrupted';
export type DispatchReceipt={id:string;title:string;project:string;at:number;phase:DispatchPhase;threadId:string|null;note:string|null};
export type DispatchState={receipts:DispatchReceipt[];demo:boolean;notice?:string;continuation?:ContinuationResult};
export type DispatchCommand={op:'list'|'choose-folder'}|{op:'start';folderToken:string;text:string}
  |{op:'copy-draft';target:DispatchTarget;text:string}|{op:'open'|'copy-id';id:string};
export type FolderChoice={token:string;directory:string}|null;

/** An explicit local draft request, not a command for the Agent to execute. */
export function dispatchIntent(raw:string):{target:DispatchTarget;text:string}|null{
  const m=/^(?:[\/／]派单\s*|(?:请)?(?:帮我)?(?:给|让|交给|派给)\s*)(codex|dsh|grok\s*bot|claude(?:\s*桌面版)?|antigravity|反重力)\s*(?:[：:]\s*|\s+|(?:开(?:一个|个)?新会话[，,：:]?\s*))([\s\S]*)$/iu.exec(raw.trim());
  if(!m)return null;
  const label=m[1].toLowerCase().replace(/\s+/g,'');
  return {target:label==='反重力'?'antigravity':label.startsWith('claude')?'claude':label as DispatchTarget,text:m[2].trim()};
}
