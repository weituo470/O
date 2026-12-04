export type DesktopTaskCommand={op:'start';app:string;goal:string}|{op:'confirm'|'cancel'|'recheck';id:string};
export type DesktopTaskView={id:string;app:string;goal:string;state:'done'|'blocked'|'confirm'|'waiting'|'cancelled';note:string;confirmation?:string};
