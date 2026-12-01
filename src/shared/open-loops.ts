export type OpenLoopRow={extent?:"tail"|"whole";id:string;kind:'verify'|'stalled';label:string;at:string|null;provider:string;title:string};
export type OpenLoopSource={tail?:number;excluded?:number;unavailable?:number;provider:string;total:number;checked:number;partial:number;pending:number;supported:boolean;authorized:boolean};
export type OpenLoopState={enabled:boolean;rows:OpenLoopRow[];sources:OpenLoopSource[];folder:string;message:string;running:boolean;total:number};
export type OpenLoopCommand={op:'status'|'enable'|'pause'|'refresh'}|{op:'review';id:string;decision:'done'|'dismissed'}|{op:'locate';id:string};
