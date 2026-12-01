/** Local, ephemeral projection. A partial/unverifiable prefix must never become "no reply".
 * The caller supplies a fresh, per-indexed-session consent/visibility check on every read.
 * No discovery from arbitrary desktop paths, tools, or cloud APIs. */
import {Worker,isMainThread,workerData,parentPort} from 'node:worker_threads';
import {lstat,realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import {prepareHistorySource,readFileScoped,type HistoryInventory,type HistorySession} from './steward-history.mjs';
import {decodeZstdFrames} from './sources/zstd.mjs';
import type {SourceConfig} from './sources/contracts.mjs';
import {verifySettlementHeader,withoutCodexCitations} from './settlement-collector.mjs';

export type OpenLoopTurn={role:'user'|'assistant';text:string;id:string;at:number|null;line?:number};
export type OpenLoopRead={coverage:'complete'|'suffix'|'partial'|'unsupported'|'excluded'|'unavailable';turns:OpenLoopTurn[];reason:string};
const none=(coverage:OpenLoopRead['coverage'],reason:string):OpenLoopRead=>({coverage,reason,turns:[]});
const supported=(s:SourceConfig)=>s.provider==='codex'||s.provider==='dsh';
const MiB=1024*1024, limitDisk=16*MiB, limitText=32*MiB;
const canonical=(p:string)=>process.platform==='win32'?resolve(p).toLowerCase():resolve(p);
const stamp=(s:{dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint})=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');

export async function prepareOpenLoopSource(source:SourceConfig,allowed:()=>boolean):Promise<HistoryInventory|null>{
  if(!supported(source)||!allowed())return null;
  try{const inv=await prepareHistorySource(source,allowed);return allowed()?inv:null;}catch{return null;}
}

function content(parts:unknown,t:'input_text'|'output_text'|'text'):string|null{
  if(!Array.isArray(parts)||!parts.length||!parts.every(p=>p?.type===t&&typeof p.text==='string'))return null;
  return parts.map(p=>p.text).join('\n');
}
const auto=/^\s*(?:<(?:environment_context|turn_aborted|system|instructions|user_instructions|subagent_notification|send_user_message_question_reply|permissions instructions|app-context|collaboration_mode|task_notification|INSTRUCTIONS|local-command-caveat)\b|#\s*AGENTS\.md instructions\b|\[(?:渠道[：:]|语音\]|自动通知\]))/iu;
const quoted=/^\s*(?:>|(?:以下是|引用|转述|转发|摘录|他(?:说|要求)|她(?:说|要求))[:： ]|[“「]|(?:system|assistant|user|developer|tool|用户|助手|工具)\s*[:：])/iu;
const privateLine=/(?:-----BEGIN|sk-[\w-]{8,}|gh[pousr]_|github_pat_|Bearer\s+\S+|(?:api[_ -]?key|password|passwd|secret|token|cookie|密码|密钥|令牌|验证码)\s*[:=：]\s*\S+)/iu;
function plain(raw:string,role:'user'|'assistant'){
  let s=role==='assistant'?withoutCodexCitations(raw):raw.trim();
  if(s.length>180000)return null;
  if(/^# (?:Files mentioned by the user:|Context from my IDE setup:)/u.test(s)){
    const m=[...s.matchAll(/^## My request(?: for Codex)?:[ \t]*\r?$/gmu)];if(m.length!==1)return null;
    s=s.slice(m[0].index!+m[0][0].length).split(/(?:^|\n)\s*<image(?:\s|>)/iu)[0];
  }
  // Do not attribute examples, forwarded chat, tool markup, or fenced snippets to the user/model.
  // A user message with nothing safely projectable is an opaque evidence gap (never silence).
  if(auto.test(s)||/<(?:subagent_notification|environment_context|oai-mem-citation|tool_result|user_instructions|system-reminder|attachment|file_content)\b/i.test(s))return null;
  const lines:string[]=[];let fence:string|undefined;
  for(const l of s.split(/\r?\n/u)){
    const mark=/^\s*(`{3,}|~{3,})/u.exec(l)?.[1];
    if(mark){if(!fence)fence=mark;else if(mark[0]===fence[0]&&mark.length>=fence.length)fence=undefined;continue;}
    if(fence||quoted.test(l)||privateLine.test(l)||/[\p{Cc}\p{Cf}]/u.test(l.replace(/\t/g,' ')))continue;
    // Skip inline quotations (including multi-agent quoted replies) rather than guessing ownership.
    if(/^\s*<[^>]+>/u.test(l))continue;
    lines.push(l.replace(/“[^”\n]*(?:”|$)|「[^」\n]*(?:」|$)/gu,' '));
  }
  const out=lines.join('\n').trim();
  return out||null;
}
const time=(v:unknown)=>{const n=typeof v==='string'?Date.parse(v):typeof v==='number'?v:NaN;return Number.isSafeInteger(n)&&n>=0&&n<=8.64e15?n:null;};
// An image, voice note, approval or a native question answer can itself contain the verdict.
// Never skip it as if the human had stayed silent. No attachment/command body is opened.
const humanWrapper=/(?:^|\n)\s*(?:<send_user_message_question_reply\b|<user_shell_command\b|<image(?:\s|>)|\[(?:渠道[：:]|语音(?:消息)?\]|图片\]|截图\]|image\s*#?\d*\]|audio\]|voice(?:\s*message)?\]))/iu;
const media=(d:any)=>['images','local_images','attachments','audio','voice','text_elements'].some(k=>d?.[k]!=null&&(!Array.isArray(d[k])||d[k].length>0));
const humanEvent=/^(?:user_(?:input|shell|command|approval|answer)(?:_|$)|(?:request_user_input|elicitation|approval)_(?:response|answered|reply|decision)(?:_|$))/iu;
const askTool=/(?:^|[./:_])(?:request_user_input(?:_async)?|ask_user_question|askuserquestion)$/iu;
// No anaphora across a lost prefix; "继续" or "修一下这个" cannot establish an independent task.
function standalone(s:string){
  const text=s.trim();
  if(text.length>3000||/(?:上面|上述|刚才|之前|上次|前面|先前|这(?:个|项|次|版|些)|那(?:个|项|次|些)|继续|接着|重来|再试|原来的|as before|continue|previous|that one|same (?:thing|task))/iu.test(text))return false;
  return /^(?:请(?:你)?|帮我|麻烦(?:你)?|我要(?:你)?|我希望(?:你)?|给我|另外[，, ]*(?:请|帮我)?)?\s*(?:新建|开发|修复|编写|新增|设计|生成|打包|部署|制作|安装|接入|配置|整理|实现|构建|导出|创建|检查|修改|绘制|写一份|写一个|写一篇)\s*[^\s，。！？,!.?]{2,}|^(?:please\s+)?(?:build|fix|implement|deploy|design|create|write|generate|export)\s+(?:the |a |an )?[\w-]+\s+[\w-]+/iu.test(text);
}
function project(input:Uint8Array,provider:SourceConfig['provider'],id:string,compressed:boolean):OpenLoopRead{
  const bad=()=>none('partial','会话含尚不能验证的消息、分页或截断，不据此判定未完成。');
  let bytes=Buffer.from(input.buffer,input.byteOffset,input.byteLength);
  if(compressed){const d=decodeZstdFrames(bytes,limitText);if(d.partial)return bad();bytes=d.bytes;}
  const first=bytes.indexOf(10);if(first<0||bytes.at(-1)!==10)return bad();
  // Input is previously authorized across this configured local source; header binds to its indexed native ID.
  if(provider!=='dsh'&&provider!=='codex')return none('unsupported','来源尚未支持。');
  try{verifySettlementHeader(bytes,provider,id,true);}catch{return none('excluded','非可验证的本人原始会话、代理派生、身份不符或不支持的日志头。');}
  const turns:OpenLoopTurn[]=[];let budget=0,totalTurns=0;
  function add(role:'user'|'assistant',raw:string,id:string,at:number|null,line:number){
    const text=plain(raw,role);
    if(!text||text.length>64000||++totalTurns>20000||(budget+=text.length)>2*MiB)throw Error('gap');
    turns.push({role,text,id,at,line:line+1}); // physical JSONL line, including the native header
  }
  let pending:{turn:number;text:string;at:number|null}|null=null;
  let dshUser=false;
  let root=true,turnId:string|null=null,hasUser=false,final:string|null=null;
  const echoes=new Set<string>(),unknown=new Set<string>(),systemEcho=new Set<string>(),asked=new Set<string>();let ord=-1;
  let suffix=false,strict=false,provedUser=false,lastDshEnd:number|null=null,dshExpected:number|null=null,strictFlight=false;
  const tids=new Set<string>();let duplicateTurn=false,sequenceGap=false;
  // This resets semantic state only. Native ordinals, byte limits, checks of the whole file and pending
  // interactive-tool identities are intentionally NOT reset. Hard failures below can never use a tail.
  function opaque(){
    turns.length=0;suffix=true;strict=false;strictFlight=false;provedUser=false;lastDshEnd=null;dshExpected=null;
    pending=null;dshUser=false;hasUser=false;final=null;echoes.clear();unknown.clear();systemEcho.clear();
  }
  for(let i=first+1,n=1;i<bytes.length;n++){
    const end=bytes.indexOf(10,i);if(end<0||end-i>4*MiB)return bad();
    const start=i;i=end+1;if(start===end)continue;
    const r=JSON.parse(bytes.toString('utf8',start,end));
    if(!r||typeof r.type!=='string')return bad();
    const t=time(r.timestamp??r.time);
    if(provider==='dsh'){
      if(r.type==='subagent/descriptor'||Number(r.delegationDepth)>0||r.type==='session'||r.type==='session_meta')return none('excluded','含派生或混合会话。');
      if(/(?:roll.?back|revert|rewind|truncat|compact|reset|fork|seed|restore)/iu.test(r.type))return bad();
      if(r.seq!=null){if(!Number.isSafeInteger(r.seq)||r.seq<=ord)return bad();sequenceGap||=ord>=0&&r.seq!==ord+1;ord=r.seq;}
      const d=r.data;
      if(r.type==='user/message'){
        if(suffix&&strictFlight)return bad();
        pending=null;dshUser=false;
        if(!d)return bad();
        if(d.role!=null&&d.role!=='user'||d.source!=null&&d.source.kind!=='user'){
          if(!['model','plugin','agent','tool','system','harness'].includes(d.source?.kind)||media(d)||
            Array.isArray(d.content)&&d.content.some((p:any)=>p?.type!=='text'||typeof p.text==='string'&&humanWrapper.test(p.text)))return bad();
          continue;
        }
        const text=content(d.content,'text');
        if(media(d)||text!==null&&humanWrapper.test(text)||text===null&&Array.isArray(d.content)&&d.content.some((p:any)=>['image','audio','voice','attachment'].includes(p?.type))){opaque();continue;}
        if(text===null)return bad();
        if(auto.test(text))continue;
        if(suffix){
          if(lastDshEnd===null||d.role!=='user'||d.source?.kind!=='user'){opaque();continue;}
          if(d.turn!=null&&(!Number.isSafeInteger(d.turn)||d.turn<=lastDshEnd))return bad();
          if(!turns.length&&!standalone(text)){opaque();continue;}
          strict=true;strictFlight=true;dshExpected=d.turn??null;
        }
        add('user',text,'user:'+n,t,n);dshUser=true;
      }else if(/^user\//u.test(r.type)){return bad();
      }else if(r.type==='assistant/message'){
        pending=null;
        const m=d?.message;
        if(suffix&&turns.length&&!strictFlight)return bad();
        if(!dshUser||m?.role!=='assistant'||m?.source?.kind!=='model')continue;
        if(!Number.isSafeInteger(d.turn)||!Array.isArray(m.content))return bad();
        if(suffix&&(d.turn<=(lastDshEnd??-1)||dshExpected!==null&&d.turn!==dshExpected))return bad();
        if(suffix)dshExpected=d.turn;
        const text=content(m.content.filter((p:any)=>p?.type!=='reasoning'),'text');
        if(text!==null)pending={turn:d.turn,text,at:t};
        else if(!m.content.every((p:any)=>p?.type==='reasoning'||p?.type==='tool-call'||p?.type==='tool_call'))return bad();
      }else if(r.type==='turn/end'){
        if(suffix&&(!Number.isSafeInteger(d?.turn)||!['completed','aborted'].includes(d?.reason?.kind)||lastDshEnd!==null&&d.turn<=lastDshEnd))return bad();
        if(suffix&&strictFlight&&(!pending||d?.reason?.kind!=='completed'||d?.turn!==pending.turn))return bad();
        if(suffix&&turns.length&&!strictFlight)return bad();
        if(dshUser&&pending&&d?.reason?.kind==='completed'&&d?.turn===pending.turn)add('assistant',pending.text,'turn:'+pending.turn,t??pending.at,n);
        if(suffix){lastDshEnd=d.turn;strictFlight=false;dshExpected=null;}
        pending=null;dshUser=false;
      }else if(suffix&&turns.length&&!strictFlight&&/^(?:turn\/(?:start|begin)|tool\/|assistant\/)/u.test(r.type))return bad();
      continue;
    }
    const p=r.payload;
    if(r.type==='compacted'||r.type==='session_meta'||r.type==='session'||r.type==='subagent/descriptor'||(r.type==='event_msg'&&/(?:roll(?:ed)?_?back|revert|history_reset|rewind|truncat|context_compact)/iu.test(p?.type)))return bad();
    if(r.ordinal!=null){
      if(!Number.isSafeInteger(r.ordinal)||r.ordinal<=ord)return bad();sequenceGap||=ord>=0&&r.ordinal!==ord+1;ord=r.ordinal;
    }
    if(!p)continue;
    if(r.type==='event_msg'&&['task_started','turn_started'].includes(p.type)){
      if(suffix&&strictFlight)return bad();if(unknown.size)opaque();echoes.clear();systemEcho.clear();
      const a=p.turn_attribution;
      turnId=typeof p.turn_id==='string'?p.turn_id:null;
      root=(!p.root_turn_id||p.root_turn_id===turnId)&&(!a||a.turn_trigger==='composer'&&!a.parent_turn_id&&!a.initiating_agent_path&&(!a.turn_id||a.turn_id===turnId)&&(!a.root_turn_id||a.root_turn_id===turnId));
      if(turnId){duplicateTurn||=tids.has(turnId);tids.add(turnId);}
      if(suffix){
        if(duplicateTurn)return bad();
        strict=!!turnId&&root&&p.root_turn_id===turnId&&a?.turn_id===turnId&&a?.root_turn_id===turnId&&a?.turn_trigger==='composer';
        if(!strict){if(turns.length)return bad();}strictFlight=strict;provedUser=false;
      }
      hasUser=false;final=null;continue;
    }
    if(!root)continue;
    const active=(x:any)=>!x?.turn_id||!turnId||x.turn_id===turnId;
    if(suffix&&turns.length&&!strictFlight&&(r.type==='turn_context'||r.type==='response_item'||r.type==='event_msg'&&p.type!=='token_count'))return bad();
    if(r.type==='event_msg'){
      if(!active(p)||(p.root_turn_id&&p.turn_id!==p.root_turn_id)){if(suffix)return bad();continue;}
      if(humanEvent.test(p.type)||p.source==='user_shell'||p.source?.kind==='user_shell')return bad();
      if(p.type==='user_message'){
        if(typeof p.message!=='string')return bad();
        if(media(p)||humanWrapper.test(p.message)){opaque();continue;}
        if(auto.test(p.message))continue;
        if(suffix&&!strict){if(turns.length)return bad();continue;}
        const token=p.message.trim();if(systemEcho.has(token))return bad();unknown.delete(token);
        if(suffix&&!provedUser){unknown.add(token);continue;}
        if(suffix&&!echoes.has(token))return bad();
        if(!echoes.has(token)){add('user',p.message,'user:'+n,t,n);echoes.add(token);}
        hasUser=true;
      }else if(p.type==='task_aborted'||p.type==='turn_aborted'){
        if(suffix&&strictFlight)return bad();if(unknown.size)opaque();
        echoes.clear();systemEcho.clear();hasUser=false;final=null;turnId=null;
      }else if(p.type==='task_complete'||p.type==='turn_complete'){
        if(unknown.size){opaque();continue;}
        if(suffix&&strict&&(!strictFlight||!provedUser||!final||!hasUser||p.error||p.turn_id!==turnId||p.root_turn_id!==turnId||
          typeof p.last_agent_message!=='string'||p.last_agent_message.trim()!==final.trim()))return bad();
        if(hasUser&&!p.error){
          const committed=typeof p.last_agent_message==='string'&&p.last_agent_message.trim()?p.last_agent_message:final;
          if(final&&committed&&final.trim()!==committed.trim())return bad();
          if(committed)add('assistant',committed,'final:'+n,t,n);
        }
        echoes.clear();systemEcho.clear();hasUser=false;final=null;turnId=null;strictFlight=false;strict=false;
      }
      continue;
    }
    if(r.type!=='response_item')continue;
    if((p.type==='function_call'||p.type==='custom_tool_call')&&askTool.test(p.name)&&typeof p.call_id==='string')asked.add(p.call_id);
    if((p.type==='function_call_output'||p.type==='custom_tool_call_output')&&asked.has(p.call_id))return bad();
    if(p.type!=='message')continue;
    const meta=p.internal_chat_message_metadata_passthrough;
    if(!active(meta)){if(suffix)return bad();continue;}
    if(p.role==='user'){
      const proof=meta?.content_item_metadata;
      if(Array.isArray(proof)){
        if(!Array.isArray(p.content)||proof.length!==p.content.length)return bad();
        const parts=p.content.filter((_:unknown,i:number)=>proof[i]?.provenance?.type==='user');
        if(!parts.length){
          if(!proof.length||!proof.every((q:any)=>['harness','system','developer','tool','agent','model'].includes(q?.provenance?.type)))return bad();
          const machine=content(p.content,'input_text')?.trim();if(machine){if(humanWrapper.test(machine)||echoes.has(machine))return bad();systemEcho.add(machine);}continue;
        }
        const text=content(parts,'input_text');
        if(text!==null&&humanWrapper.test(text)||media(p)||text===null&&parts.some((q:any)=>['input_image','input_audio'].includes(q?.type))){opaque();continue;}
        if(text===null)return bad();if(auto.test(text))continue;
        if(suffix){
          if(!strict||meta?.turn_id!==turnId){if(turns.length)return bad();continue;}
          if(provedUser)return bad();if(!turns.length&&!standalone(text)){opaque();continue;}provedUser=true;
        }
        const token=text.trim();unknown.delete(token);
        if(!echoes.has(token)){add('user',text,'user:'+n,t,n);echoes.add(token);}
        hasUser=true;
      }else{
        const text=content(p.content,'input_text');
        if(text&&(humanWrapper.test(text)||media(p))){opaque();continue;}
        if(text&&!auto.test(text)&&!echoes.has(text.trim()))unknown.add(text.trim());
        if(!text)return bad();
      }
    }else if(p.role==='assistant'&&p.phase==='final_answer'&&(p.status==null||p.status==='completed')&&hasUser){
      if(suffix&&(!strict||meta?.turn_id!==turnId||p.status!=='completed'||final))return bad();
      final=content(p.content,'output_text');if(!final)return bad();
    }
  }
  if(unknown.size||pending||final)return bad();
  if(suffix){
    if(strictFlight||duplicateTurn||sequenceGap||turns.length<2||turns.at(-1)?.role!=='assistant')return bad();
    return {coverage:'suffix',reason:'仅核对最后一个不透明输入之后、确由本人另起并有最终交付的可信尾段。',turns};
  }
  return {coverage:'complete',reason:'',turns};
}

if(!isMainThread&&workerData?.task==='O_OPEN_LOOP_SOURCE'){
  parentPort!.on('message',p=>{
    try{parentPort!.postMessage(project(p.bytes,p.provider,p.id,p.z));}catch{parentPort!.postMessage(none('partial','文件不完整、含无法验证的消息或超过安全预算。'));}
  });
}
let idle:Worker|undefined,expire:ReturnType<typeof setTimeout>|undefined;
function offThread(bytes:Buffer,provider:SourceConfig['provider'],id:string,z:boolean){
  const w=idle??new Worker(new URL(import.meta.url),{workerData:{task:'O_OPEN_LOOP_SOURCE'},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:160}});
  idle=undefined;clearTimeout(expire);w.ref();
  return new Promise<OpenLoopRead>((ok)=>{
    let finished=false;const failed=()=>end(false,none('partial','会话解析未完成。'));
    const got=(p:OpenLoopRead)=>end(true,p);const timer=setTimeout(failed,8000);
    function end(healthy:boolean,p:OpenLoopRead){
      if(finished)return;finished=true;clearTimeout(timer);w.off('message',got);w.off('exit',failed);w.off('error',failed);
      if(healthy&&!idle){idle=w;w.unref();expire=setTimeout(()=>{if(idle===w){idle=undefined;void w.terminate().catch(()=>{});}},1000);expire.unref();}
      else void w.terminate().catch(()=>{});ok(p);
    }
    w.once('message',got);w.once('exit',failed);w.once('error',failed);
    try{const input=Uint8Array.from(bytes);w.postMessage({bytes:input,provider,id,z},[input.buffer]);}catch{failed();}
  });
}
export async function readOpenLoopTurns(inv:HistoryInventory,session:HistorySession,allowed:()=>boolean):Promise<OpenLoopRead>{
  const src=inv.source;
  if(!supported(src))return none('unsupported','此来源未支持可靠的本人会话正文识别。');
  const permitted=()=>src.provider===session.provider&&src.profile===session.profile&&allowed();
  if(!permitted())return none('unavailable','未授权或索引范围已变化。');
  const files=inv.files.get(session.nativeId);
  if(!files?.length)return none('unavailable','未找到对应的安全本机日志。');
  if(files.length!==1||src.provider==='codex'&&files[0].version>0)return none('partial','分页或派生版本尚未验证。');
  const f=files[0];if((f.size??Infinity)>limitDisk)return none('partial','会话超过本轮单文件安全读取上限。');
  try{
    const result=await offThread(await readFileScoped(src,f,permitted),src.provider,session.nativeId,/\.zstd?$/i.test(f.path));
    if(!permitted()||canonical(await realpath(f.path))!==canonical(f.path))throw Error('scope');
    const st=await lstat(f.path,{bigint:true});
    if(!st.isFile()||st.nlink!==1n||stamp(st)!==f.stamp||!permitted())throw Error('changed');
    return result;
  }catch{return none('unavailable','权限、可见性或日志已变化，稍后再核对。');}
}
