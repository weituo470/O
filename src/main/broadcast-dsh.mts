// User-mediated DSH relay. Never sends messages, launches DSH, or writes DSH's files.
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open,lstat,realpath} from 'node:fs/promises';
import {basename,isAbsolute,resolve} from 'node:path';
import {validBroadcastBody,metaRelayPrompt} from '../shared/broadcast.js';
import {locateDshArtifact} from './launch/dsh.mjs';
import type {TakeoverLocation} from './items/store.mjs';
import type {SourceConfig} from './sources/contracts.mjs';
import {decodeZstdFrames} from './sources/zstd.mjs';

type Ports={sources:()=>readonly SourceConfig[];generation:()=>string|null;sessions:()=>readonly TakeoverLocation[];metaSessions?:()=>readonly TakeoverLocation[];now?:()=>number};
export type DshBroadcastTicket={meta?:boolean;id:string;scope:string;generation:string;target:string;session:string;label:string;nonce:string;since:number;digest:string;offset:number;identity:string;tail:string};
export type DshBroadcastCheck={state:'matched'|'waiting'|'invalid';note:string;sessionId?:string;reply?:string};
const hash=(s:Buffer|string)=>createHash('sha256').update(s).digest('hex');
const id=/^[\w-]{1,160}$/,uuid=/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i,hex=/^[\da-f]{64}$/;
const limit=2*1024*1024,expires=7*86400000,lf=(s:string)=>s.replace(/\r\n/g,'\n');
const invalid=(note:string):DshBroadcastCheck=>({state:'invalid',note}),waiting=(note:string):DshBroadcastCheck=>({state:'waiting',note});
const compact=(s:string)=>s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,120);
const visuallySame=(s:string)=>s.normalize('NFKC').replace(/[\u200b-\u200f\ufeff\ufe0e\ufe0f]/gu,'').replace(/\s+/gu,' ').trim().toLowerCase();
const checkBody=(t:DshBroadcastTicket,body:string)=>{if(!t||!uuid.test(t.id)||!uuid.test(t.nonce)||!validBroadcastBody(body)||hash(body)!==t.digest)throw Error('广播正文或凭证已改变。');};
function prompt(t:DshBroadcastTicket,body:string){checkBody(t,body);if(t.meta)return metaRelayPrompt(t.id,body,t.nonce);return 'O 全员广播 · '+t.id+'\n\n'+body+'\n\n请只用自己的话简短回应这条标准，不运行工具，不代他人回答，不声称已经修改配置。请以这行凭证作为回复第一行，另起一行写你的回应：\nO_ACK:'+t.nonce;}
const samePath=(p:string,q:string)=>process.platform==='win32'?resolve(p).toLowerCase()===resolve(q).toLowerCase():resolve(p)===resolve(q);
function inode(path:string,s:{dev:bigint;ino:bigint;birthtimeNs:bigint}){return hash(JSON.stringify([resolve(path),String(s.dev),String(s.ino),String(s.birthtimeNs)]));}
async function safeFd(file:string){
  if(!samePath(file,await realpath(file)))throw Error('链接');const st=await lstat(file,{bigint:true});if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.ino===0n)throw Error('文件身份无法验证');
  const fd=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));try{const a=await fd.stat({bigint:true});if(!a.isFile()||a.nlink!==1n||inode(file,a)!==inode(file,st))throw Error('文件发生变化');return {fd,a};}catch(e){await fd.close();throw e;}
}
async function readPart(fd:Awaited<ReturnType<typeof open>>,start:number,n:number){const b=Buffer.alloc(n);let i=0;while(i<n){const {bytesRead}=await fd.read(b,i,n-i,start+i);if(!bytesRead)throw Error('文件未读完整');i+=bytesRead;}return b;}
// The generic locator resolves the filename, not the session's lineage. Reject forked/seeded
// histories too; inspecting a single header frame never requires decoding prior messages.
function firstZstdFrame(b:Buffer){
  if(b.length<6||b.readUInt32LE(0)!==0xfd2fb528)throw Error('无原生日志头');const d=b[4],one=(d>>5)&1,f=d>>6;
  let i=5+(one?0:1)+[0,1,2,4][d&3]+(f===0?one:[0,2,4,8][f]);
  while(i+3<=b.length){const v=b.readUIntLE(i,3),m=(v>>1)&3;if(m===3)break;i+=3+(m===1?1:v>>>3);if(v&1){i+=(d&4)?4:0;if(i<=b.length)return b.subarray(0,i);break;}}
  throw Error('原生日志头不完整');
}
async function ordinary(fd:Awaited<ReturnType<typeof open>>,file:string,size:number,session:string,cwd:string){
  if(!Number.isSafeInteger(size)||size<=0)throw Error('无原生日志头');const prefix=await readPart(fd,0,Math.min(size,128*1024));
  const raw=/\.zstd?$/iu.test(file)?decodeZstdFrames(firstZstdFrame(prefix),256*1024).bytes:prefix,n=raw.indexOf(10);if(n<0||n>65536)throw Error('不支持的日志头');
  const h=JSON.parse(raw.toString('utf8',0,n)),parent=h.origin;
  if(h.type!=='session'||h.id!==session||typeof h.cwd!=='string'||!samePath(h.cwd,cwd)||h.delegationDepth!=null&&h.delegationDepth!==0||
    h.parentSession!=null||h.parentSessionId!=null||h.isSeeded===true||h.seedLength!=null&&h.seedLength!==0||parent!=null&&parent!=='user'&&parent!=='root')throw Error('仅能核对已选普通会话，不支持派生或来源不明的记录。');
}
// The anchor is a digest, not an old message. Do not decompress or walk history at prepare time.
async function anchor(fd:Awaited<ReturnType<typeof open>>,offset:number){const n=Math.min(128,offset);return hash(await readPart(fd,offset-n,n));}
function project(bytes:Buffer,t:DshBroadcastTicket,body:string):DshBroadcastCheck{
  const expected=lf(prompt(t,body)),marker='O_ACK:'+t.nonce+'\n';
  let prev=-1,turn=-1,human=0,owns=false,seen=0,answer='',matches=0,matched='',lines=0;
  const malformed=()=>invalid('会话版本、轮次或回复归属无法唯一核实，未记录。');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  if(!text.endsWith('\n'))return waiting('等待原会话写完当前记录。');
  for(const line of text.split('\n')){
    if(!line)continue;if(++lines>12000||line.length>1500000)return malformed();
    const r=JSON.parse(line),d=r?.data;
    if(!r||typeof r.type!=='string'||!Number.isSafeInteger(r.seq)||r.seq<0||prev>=0&&r.seq!==prev+1)return malformed();prev=r.seq;
    if(r.sessionId!=null&&r.sessionId!==t.session||r.type==='session'||r.type==='subagent/descriptor'||/revert|rollback|rewind|compact|restore|seed|fork|truncat/i.test(r.type)||r.surfaceOp!=null&&r.surfaceOp!=='append'&&r.surfaceOp?.op!=='append')return malformed();
    if(r.type==='turn/start'){
      if(owns||!Number.isSafeInteger(d?.turn)||d.turn<0)return malformed();turn=d.turn;human=0;owns=false;answer='';
    }else if(r.type==='user/message'){
      // Only an exact appended USER message qualifies. A queued message, tool echo or note is not it.
      human++;if(owns)return malformed();
      const s=d?.content?.length===1&&d.content[0]?.type==='text'&&typeof d.content[0].text==='string'?lf(d.content[0].text):'';
      if(s!==expected)continue;
      if(++seen!==1||human!==1||turn<0||d.role!=='user'||d.source?.kind!=='user'||d.turn!=null&&d.turn!==turn)return malformed();owns=true;
    }else if(r.type==='assistant/message'&&owns){
      const m=d?.message;if(d?.turn!==turn||d.interrupted||m?.role!=='assistant'||m.source?.kind!=='model'||!Array.isArray(m.content)||answer)return malformed();
      if(m.content.some((b:any)=>!['reasoning','text','thinking'].includes(b?.type)))return malformed();
      const gloss=m.content.filter((b:any)=>b.type==='text');if(!gloss.length||gloss.some((b:any)=>typeof b.text!=='string'))return malformed();
      const s=lf(gloss.map((b:any)=>b.text).join('')).trim();if(!s.startsWith(marker)||s.indexOf('O_ACK:',marker.length)!==-1)return malformed();
      answer=s.slice(marker.length).trim();if(!answer||answer.length>4000||/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(answer))return malformed();
    }else if(r.type==='turn/end'){
      if(owns){if(d?.turn!==turn||d.reason?.kind!=='completed'||!answer)return malformed();matched=answer;matches++;}
      owns=false;human=0;turn=-1;answer='';
    }else if(owns&&/^(?:user\/|tool\/|subagent\/)/iu.test(r.type))return malformed();
  }
  if(seen===1&&matches===1)return {state:'matched',note:'已核对所选 DSH 原会话中本人转达、同轮模型正式回应和完成事件。',sessionId:t.session,reply:matched};
  return waiting(seen?'已找到本人转达，原会话还没有可核实的完整回复。':'所选 DSH 会话里尚未看到本次完整转达。');
}
export function createDshBroadcastRelay(p:Ports){
  const now=p.now??Date.now;
  function roster(metaOnly=false){const generation=p.generation();if(!generation)return [];
    const sources=p.sources().filter(x=>x.provider==='dsh'&&isAbsolute(x.root));
    const pool=metaOnly?(p.metaSessions?.()??p.sessions()).filter(x=>x.title==='O'&&!!x.cwd&&basename(x.cwd)==='META'):p.sessions().slice(0,100);
    if(metaOnly&&pool.length!==1)return [];
    const choices=pool.filter(x=>x.provider==='dsh'&&!x.stale&&!x.inactive&&id.test(x.nativeId)&&x.profile===x.configuredProfile&&!!x.cwd&&isAbsolute(x.cwd)).flatMap(target=>{
      const rows=sources.filter(s=>s.profile===target.profile);if(rows.length!==1)return [];
      const src=rows[0],token=hash(JSON.stringify(['dsh-broadcast-v1',generation,src.profile,resolve(src.root),target.nativeId,target.cwd]));
      const title=compact(target.title??'')||'未命名会话';return [{src,target,generation,token,title,label:title+' · '+target.nativeId.slice(-8)}];});
    const unique=choices.filter(x=>choices.filter(y=>y.target.nativeId===x.target.nativeId&&y.target.profile===x.target.profile).length===1);
    // Labels, not opaque keys, are all a person sees. A colliding suffix must never make selection a guess.
    for(const len of [12,20,36,80,160]){
      const counts=new Map<string,number>();for(const x of unique){const k=visuallySame(x.label);counts.set(k,(counts.get(k)??0)+1);}
      if(![...counts.values()].some(n=>n>1))break;
      for(const x of unique)if(counts.get(visuallySame(x.label))!>1)x.label=x.title+' · '+x.target.nativeId.slice(-len);
    }
    return unique.filter(x=>unique.filter(y=>visuallySame(y.label)===visuallySame(x.label)).length===1);
  }
  const chosen=(token:string)=>{const r=roster().find(x=>x.token===token)??roster(true).find(x=>x.token===token);if(!r)throw Error('会话已忘记、不再可见或来源权限已变化。');return r;};
  async function artifact(token:string){const r=chosen(token),a=await locateDshArtifact(r.src,r.target);if(!a||a.kind!=='session'||!chosen(token))throw Error('未能安全定位所选的 DSH 原会话；不读其他会话。');return a;}
  return {
    meta(){const pool=roster(true);
      if(pool.length!==1)throw Error('未找到唯一可核对的 DSH 工程 META 中的会话 O。');
      const b=pool[0];return {scope:hash(JSON.stringify([b.src.root,b.target.profile])),address:hash(JSON.stringify([b.target.nativeId,b.target.cwd])),token:b.token,label:'META / O'};},
    choices():{token:string;label:string}[]{try{return roster().map(({token,label})=>({token,label}));}catch{return []; }},
    async prepare({id:bid,body,token,meta}:{id:string;body:string;token:string;meta?:boolean}):Promise<DshBroadcastTicket>{
      if(!uuid.test(bid)||!hex.test(token)||!validBroadcastBody(body))throw Error('广播或会话选择无效。');
      const r=chosen(token),a=await artifact(token),{fd,a:st}=await safeFd(a.file);
      try{const offset=Number(st.size);if(!Number.isSafeInteger(offset)||offset<=0)throw Error('会话文件基线无效。');await ordinary(fd,a.file,offset,a.id,a.cwd);
        const tail=await anchor(fd,offset),after=await fd.stat({bigint:true});if(!chosen(token)||st.size!==after.size||st.ctimeNs!==after.ctimeNs||after.nlink!==1n)throw Error('会话核对期间正在更新，请重试。');
        return {id:bid,...(meta?{meta:true}:{}),scope:token,generation:r.generation,target:r.target.nativeId,session:a.id,label:r.label,nonce:randomUUID(),since:now(),digest:hash(body),offset,identity:inode(a.file,st),tail};
      }finally{await fd.close();}
    },plainText:prompt,
    async check(t:DshBroadcastTicket,body:string):Promise<DshBroadcastCheck>{
      try{checkBody(t,body);const at=now();if(!Number.isSafeInteger(t.since)||t.since>at||at-t.since>expires||!hex.test(t.scope)||!Number.isSafeInteger(t.offset)||t.offset<=0)return invalid('这次核对已过期或凭证无效。');
        const r=chosen(t.scope);if(r.generation!==t.generation||r.target.nativeId!==t.target)return invalid('来源或身份已变化。');const a=await artifact(t.scope);if(a.id!==t.session)return invalid('所选原会话身份已变化。');
        const {fd,a:st}=await safeFd(a.file);try{
          const size=Number(st.size);if(t.identity!==inode(a.file,st)||!Number.isSafeInteger(size)||size<t.offset||size-t.offset>limit||t.tail!==await anchor(fd,t.offset))return invalid('会话已替换、截断或新增区段超限，无法核对。');
          await ordinary(fd,a.file,size,a.id,a.cwd);chosen(t.scope);if(size===t.offset)return waiting('尚无转达之后的新记录。');const bytes=await readPart(fd,t.offset,size-t.offset);chosen(t.scope);
          let data=bytes;
          if(/\.zstd?$/iu.test(a.file)){
            try{const d=decodeZstdFrames(bytes,4*1024*1024);if(d.partial)return waiting('等待原生压缩记录写完。');data=d.bytes;}catch{return waiting('新增压缩区段尚不完整或无法解码，尚未记录。');}
          }
          const result=project(data,t,body),again=await artifact(t.scope),last=await lstat(a.file,{bigint:true});
          if(!samePath(again.file,a.file)||again.id!==a.id||last.isSymbolicLink()||last.nlink!==1n||st.ctimeNs!==last.ctimeNs||st.size!==last.size||inode(a.file,last)!==t.identity||!chosen(t.scope))return invalid('核对期间文件或权限发生变化。');
          return result;
        }finally{await fd.close();}
      }catch{return invalid('未能安全绑定这条 DSH 回复；没有读取其他会话或认定送达。');}
    }
  };
}
