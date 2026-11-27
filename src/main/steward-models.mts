import {closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {STEWARD_EFFORTS,isStewardEffort,type StewardModelCatalog} from '../shared/desktop.js';

export type StewardCatalog=StewardModelCatalog;
const empty=():StewardCatalog=>({defaultModel:null,options:[],catalogNote:'本机目录未能确定最新可选型号。自动模式保留 CLI 默认，不能指定思考强度。'});
// Slugs are data, never a provider/route, a config expression or a command line.
export function validModelSlug(s:unknown):s is string{
  return typeof s==='string'&&/^[a-z0-9][a-z0-9_.-]{0,95}$/u.test(s);
}
const labelSafe=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=80&&/^[\p{L}\p{M}\p{N} ._()（）+-]+$/u.test(v);
// Compare major/minor numerically (e.g. 7.10 > 7.9). A prefixed alias, dated snapshot
// or non-versioned name has no reliable generation in the Codex cache. Don't guess.
function generation(id:string){
  if(/-(?:legacy|deprecated)(?:-|$)|-\d{4}-\d{2}-\d{2}(?:-|$)/u.test(id))return null;
  const m=/^gpt-(0|[1-9]\d{0,5})(?:\.(0|[1-9]\d{0,5}))?(?:-[a-z][a-z0-9-]*)?$/u.exec(id);
  return m?Number(m[1])*1_000_000+Number(m[2]??0):null;
}

export function projectStewardCatalog(raw:unknown,now=Date.now()):StewardCatalog{
  if(!raw||typeof raw!=='object'||!('models'in raw)||!Array.isArray(raw.models)||raw.models.length>500)return empty();
  const seen=new Set<string>();
  const rows:(StewardCatalog['options'][number]&{generation:number;rank:number;declared:boolean})[]=[];
  for(const row of raw.models){
    if(!row||row.visibility!=='list'||!validModelSlug(row.slug)||seen.has(row.slug))continue;
    const gen=generation(row.slug),replacement=typeof row.upgrade==='string'?row.upgrade:row.upgrade?.model;
    if(gen===null||(typeof replacement==='string'&&replacement&&replacement!==row.slug)||row.deprecated===true||
      row.is_deprecated===true||row.isDeprecated===true||['deprecated','retired','legacy'].includes(row.status))continue;
    const levels=Array.isArray(row.supported_reasoning_levels)?row.supported_reasoning_levels:[];
    const available=new Set(levels.map((item:unknown)=>typeof item==='object'&&item&&'effort'in item?item.effort:item).filter(isStewardEffort));
    const efforts=STEWARD_EFFORTS.filter(level=>available.has(level));
    const defaultEffort=isStewardEffort(row.default_reasoning_level)&&efforts.includes(row.default_reasoning_level)?row.default_reasoning_level:null;
    seen.add(row.slug);rows.push({id:row.slug,label:labelSafe(row.display_name)?row.display_name.trim()||row.slug:row.slug,efforts,defaultEffort,generation:gen,
      rank:typeof row.priority==='number'&&Number.isSafeInteger(row.priority)?row.priority:Number.MAX_SAFE_INTEGER,
      declared:row.is_default===true||row.isDefault===true});
  }
  if(!rows.length)return empty();
  const newest=Math.max(...rows.map(r=>r.generation));
  const current=rows.filter(r=>r.generation===newest).sort((a,b)=>a.rank-b.rank);
  const stamp='fetched_at'in raw&&typeof raw.fetched_at==='string'?Date.parse(raw.fetched_at):NaN;
  const old=!Number.isFinite(stamp)||now-stamp>7*86400000||stamp-now>86400000;
  return {defaultModel:(current.find(r=>r.declared)??current[0]).id,options:current.map(({id,label,efforts,defaultEffort})=>({id,label,efforts,defaultEffort})),
    catalogNote:'仅列本机 Codex 可见目录中的最新 GPT 系列，不是实时订阅授权。思考强度按型号提供。'+(old?'目录日期较早或无法核对。':'')};
}

const max=4*1024*1024,fold=(p:string)=>process.platform==='win32'?p.toLowerCase():p;
let memo:{path:string;sig:string;bucket:number;value:StewardCatalog}|undefined;
const signature=(s:{dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint})=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
export function readStewardCatalog(home=homedir()):StewardCatalog{
  const path=resolve(join(home,'.codex','models_cache.json'));
  try{
    if(fold(realpathSync.native(path))!==fold(path))return empty();
    const s=lstatSync(path,{bigint:true});
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.size<=0n||s.size>BigInt(max))return empty();
    const sig=signature(s),bucket=Math.floor(Date.now()/86400000);
    if(memo?.path===path&&memo.sig===sig&&memo.bucket===bucket)return memo.value;
    const fd=openSync(path,'r');let raw:Buffer;
    try{
      const f=fstatSync(fd,{bigint:true});
      if(!f.isFile()||f.nlink!==1n||signature(f)!==sig)return empty();
      raw=Buffer.alloc(Number(f.size));let n=0;
      while(n<raw.length){const k=readSync(fd,raw,n,raw.length-n,n);if(!k)return empty();n+=k;}
      if(signature(fstatSync(fd,{bigint:true}))!==sig)return empty();
    }finally{closeSync(fd);}
    const value=projectStewardCatalog(JSON.parse(raw.toString('utf8').replace(/^\uFEFF/u,'')));
    memo={path,sig,bucket,value};return value;
  }catch{return empty();}
}

// Desktop already resolves automatic mode to an explicit slug, or null if the
// catalog is unavailable. If the catalog changes mid-send, never change the choice.
export function stewardModelArgs(id:unknown,catalog:StewardCatalog,effort?:unknown):string[]{
  if(id===undefined||id===null){
    if(effort!=null)throw new Error('没有可核对的型号，不能指定思考强度，未发送。');
    return [];
  }
  if(!validModelSlug(id)||!catalog.options.some(m=>m.id===id))throw new Error('选定型号不在当前可用的本机目录中，未发送。请重新选择模型。');
  const args=['--model',id];
  if(effort!=null){
    if(!isStewardEffort(effort)||!catalog.options.find(m=>m.id===id)?.efforts?.includes(effort))
      throw new Error('所选型号不支持这个思考强度，未发送。请重新选择。');
    args.push('-c','model_reasoning_effort='+JSON.stringify(effort));
  }
  return args;
}
