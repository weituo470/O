export type PolicyRow = {
  id:string; name:string; status:'available'|'installed'|'manual'|'blocked'|'absent'; path:string|null; note:string; docs:string;
};
export type CardState = 'delivered'|'accepted'|'rework'|'aborted';
export type CardView = {
  id:string; provider:string; profile:string; nativeId:string; taskKey:string; at:number; time:string;
  selfScore:number; selfReason:string; tokens:string; result:string; humanScore:number|null; status:CardState; reworks:number; revision:number;
};
export type ReceiptSource = 'codex'|'dsh';
export type ReceiptPermission = {provider:ReceiptSource;available:boolean;enabled:boolean;includeAccountScoped?:boolean};
export type InboxStatus = {provider:string;enabled:boolean;path:string;received:number;rejected:number;lastError:string|null};
export type ConnectorStatus = {state:'absent'|'available'|'installed'|'blocked';note:string};
export type SettlementPageState = {
  inboxes:InboxStatus[]; claudeConnector:ConnectorStatus;
  page:{offset:number;total:number;pendingOnly:boolean};
  policies:PolicyRow[]; sources:ReceiptPermission[]; cards:CardView[]; total:number; rule:string; fixture:boolean; notice?:string;
  received:Record<string,number>; // manual imports do not confirm native collection
};
export type SettlementCommand =
  | {op:'list';offset:number;pendingOnly:boolean}
  | {op:'inbox';provider:string;enabled:boolean}
  | {op:'copy-inbox';provider:string;format:'rule'|'mcp'}
  | {op:'claude-connector';enabled:boolean}
  | {op:'status'|'refresh'|'copy-rule'|'install-available'}
  | {op:'policy';id:string;enabled:boolean}
  | {op:'collect';provider:ReceiptSource;enabled:boolean;includeAccountScoped?:boolean}
  | {op:'rate';id:string;score:number;status:Exclude<CardState,'delivered'>;revision:number}
  | {op:'import';source:string;session:string;text:string};
