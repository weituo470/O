export type PolicyRow = {
  id:string; name:string; status:'available'|'installed'|'manual'|'blocked'|'absent'; path:string|null; note:string; docs:string; updateAvailable?:boolean;
};
export type CardState = 'delivered'|'accepted'|'rework'|'aborted';
// A default contributes to the effective score, never to independent human feedback.
export type ScoreSource = 'self-default'|'human';
export type SettlementScoring = {
  defaultedCount:number; humanCount:number; effectiveAverage:number|null; humanAverage:number|null;
};
export type CardView = {
  id:string; provider:string; profile:string; nativeId:string; taskKey:string; at:number; time:string;
  selfScore:number; selfReason:string; tokens:string; result:string; humanScore:number|null;
  effectiveScore:number; scoreSource:ScoreSource; status:CardState; reworks:number; revision:number; ratingOrigin?:'grok-chat'|'codex-chat';
};
export type ReceiptSource = 'codex'|'dsh';
export type ReceiptPermission = {provider:ReceiptSource;available:boolean;enabled:boolean;includeAccountScoped?:boolean};
export type InboxStatus = {provider:string;enabled:boolean;path:string;received:number;rejected:number;lastError:string|null};
export type ConnectorStatus = {state:'absent'|'available'|'installed'|'blocked';note:string};
export type GrokAutoStatus = {
  available:boolean;enabled:boolean; bots:{id:string;label:string;scope:string}[];selected:string|null;
  state:'off'|'no-roster'|'waiting'|'watching'|'scope-changed'|'unsupported';
  since:number|null;lastChecked:number|null;unmatched:number;
};
export type CodexAutoStatus = {
  available:boolean;enabled:boolean;thread:string|null;
  state:'off'|'waiting'|'watching'|'scope-changed'|'unsupported';
  since:number|null;lastChecked:number|null;unmatched:number;
};
export type SettlementPageState = {
  inboxes:InboxStatus[]; claudeConnector:ConnectorStatus;
  // Legacy pendingOnly wire flag: filter for default scores (no explicit override), not missing scores.
  page:{offset:number;total:number;pendingOnly:boolean}; scoring:SettlementScoring;
  policies:PolicyRow[]; sources:ReceiptPermission[]; cards:CardView[]; total:number; rule:string; fixture:boolean; notice?:string;
  received:Record<string,number>; // manual imports do not confirm native collection
  grokAuto?:GrokAutoStatus;codexAuto?:CodexAutoStatus;
};
export type SettlementCommand =
  | {op:'list';offset:number;pendingOnly:boolean}
  | {op:'inbox';provider:string;enabled:boolean}
  | {op:'copy-inbox';provider:string;format:'rule'|'mcp'}
  | {op:'claude-connector';enabled:boolean}
  | {op:'status'|'refresh'|'copy-rule'|'install-available'|'upgrade-policies'}
  | {op:'policy';id:string;enabled:boolean}
  | {op:'collect';provider:ReceiptSource;enabled:boolean;includeAccountScoped?:boolean}
  | {op:'rate';id:string;score:number;status?:Exclude<CardState,'delivered'>;revision:number}
  | {op:'grok-rating-options'|'grok-rating-stop'}
  | {op:'grok-rating-start';botId:string;scope:string}
  | {op:'grok-rating-undo';id:string;revision:number}
  | {op:'codex-rating-start';thread:string}
  | {op:'codex-rating-stop'}
  | {op:'native-rating-undo';id:string;revision:number}
  | {op:'import';source:string;session:string;text:string};
