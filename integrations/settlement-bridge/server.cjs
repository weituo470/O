'use strict';
// Single-purpose local producer. No network, conversation access, rating or arbitrary
// path arguments from clients. ALL is the sole final authority on card acceptance.
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {once} = require('node:events');

const MODERN = '2026-07-28';
const LEGACY = ['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
const SUPPORTED = [MODERN, ...LEGACY];
const INFO = {name:'all-task-settlements',version:'1.0.0'};
const MAX_FRAME = 32*1024;
const ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$';
const SESSION = new RegExp(ID_PATTERN, 'u');
const SECRET = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:bearer\s+[a-z0-9._~-]{12,}|(?:sk-|gh[pousr]_)[a-z0-9_-]{14,})/iu;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
// Deliberately not a parseable delivery: placeholders cannot become phantom
// tickets if a transcript happens to quote the tool description. Both the
// handshake and tools/list carry it, so host-specific persistent prompts are optional.
const INSTRUCTIONS = [
  '仅当一个独立的用户任务已交付或明确中止时，最终回复前调用此工具投一张卡；最终回复末尾附同一张卡。闲聊、进度播报、提问、等待授权、子代理中间汇报不出卡。尊重用户禁用及严格机器输出要求，不为投卡扩权。',
  'session_id 使用该会话稳定的非敏感 ID（字母或数字开头，后续可用 . _ : -，最多160字符）；无原生 ID 时为该聊天创建并复用代号。每个新任务另取唯一任务号；重试保持相同会话、任务号与内容；返工沿用任务号并把次数加一。',
  'card 仅以下七行纯文本，将占位符替换成实际值，不含围栏、正文、路径或凭据：',
  '【ALL 任务结算卡 v1 · <任务号：字母或数字开头，随后可用字母数字、下划线、短横线，最多80字符>】',
  '1. 时间：<开工；首交；耗时，不能核实的项写未回报>',
  '2. 自评分：<0至100的整数>/100｜<可核实的给分或扣分依据>',
  '3. 消耗 token：<未回报 或 已知 N（不完整） 或 合计 N（已去重） 或 主 N；子 N；合计 N（已去重）>',
  '4. 结果与证据：<交付或中止结果，给出可核对的产物或限制，不含聊天正文和敏感信息>',
  '5. 人类评分：默认同自评分',
  '6. 状态与返工：<已交付待验收 或 已中止>｜<非负整数，首次为0>',
  'N 是本任务真实、非重复的非负整数；未知请写未回报，不估算。第5行固定写默认同自评分，不代填数字。没有单独评分时沿用自评，不算人工评价或验收；用户另行给分（含0分）优先。queued 只表示本机待收，最终入账以 ALL 为准。'
].join('\n');
const TOOL = {name:'submit_task_card',description:INSTRUCTIONS,inputSchema:{type:'object',additionalProperties:false,required:['session_id','card'],properties:{
  session_id:{type:'string',pattern:ID_PATTERN,maxLength:160},card:{type:'string',maxLength:2408,description:'纯文本七行卡片，不含其它聊天内容；第 5 项填默认同自评分，不填数字。'}
}}};
const invalid = '无效卡片：仅提交 session_id 与七行 ALL v1 结算卡；不得含正文、凭据或人评。';
const unavailable = '投递未完成：请在 ALL 检查本通道是否启用、收件目录及剩余空间，稍后用原任务号重试。';
const full = '收件箱积压，请打开 ALL 处理后使用原任务号重试。';
function object(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function failure(message){return Object.assign(new Error(message),{publicMessage:message});}
function cleanEvent(value){
  if(!object(value)||Object.keys(value).sort().join(',')!=='card,session_id'||typeof value.session_id!=='string'||
    !SESSION.test(value.session_id)||SECRET.test(value.session_id)||typeof value.card!=='string'||value.card.length>2408) throw failure(invalid);
  const card=value.card.replace(/\r\n/g,'\n').replace(/\n$/u,'');
  const lines=card.split('\n').map(l=>l.trimEnd());
  if(card.length>2400||lines.length!==7||card.split('\n').some(l=>CONTROL.test(l)||SECRET.test(l))||
      !/^【ALL 任务结算卡 v1 · [A-Za-z0-9][A-Za-z0-9_-]{0,79}】$/u.test(lines[0])||
      !/^1\. 时间[：:]\s*\S.{0,255}$/u.test(lines[1])||
      !/^2\. 自评分[：:]\s*(100|[1-9]?\d)\s*\/\s*100\s*[｜|]\s*\S.{0,299}$/u.test(lines[2])||
      !/^4\. 结果与证据[：:]\s*\S.{0,1199}$/u.test(lines[4])||
      !/^5\. 人类评分[：:]\s*(?:默认同自评分|待你评分)$/u.test(lines[5])||
      !/^6\. 状态与返工[：:]\s*(已交付待验收|已中止)\s*[｜|]\s*(0|[1-9]\d{0,3})$/u.test(lines[6])) throw failure(invalid);
  const token=lines[3].match(/^3\. 消耗 token[：:]\s*(.+)$/u)?.[1];
  const split=token?.match(/^主\s*(0|[1-9]\d{0,14})\s*[；;]\s*子\s*(0|[1-9]\d{0,14})\s*[；;]\s*合计\s*(0|[1-9]\d{0,14})\s*[（(]已去重[）)]$/u);
  if(!token||!(token==='未回报'||/^已知\s*(0|[1-9]\d{0,14})\s*[（(]不完整[）)]$/u.test(token)||
    /^合计\s*(0|[1-9]\d{0,14})\s*[（(]已去重[）)]$/u.test(token)||split&&Number(split[1])+Number(split[2])===Number(split[3]))) throw failure(invalid);
  return {v:1,session_id:value.session_id,card};
}
// Check the whole path, including junctions, on startup and before each atomic publish.
// Never create a missing inbox: revocation or uninstall must not recreate enrollment.
function checkDirectory(dir){
  if(!path.isAbsolute(dir)||dir.split(/[\\/]+/u).some(s=>s==='..'||s==='.')||
      process.platform==='win32'&&!/^[a-z]:[\\/]/iu.test(dir)) throw failure(unavailable);
  const abs=path.resolve(dir), cmp=s=>process.platform==='win32'?s.toLowerCase():s;
  if(abs===path.parse(abs).root||cmp(fs.realpathSync.native(abs))!==cmp(abs))throw failure(unavailable);
  for(let p=abs;;p=path.dirname(p)){
    const stat=fs.lstatSync(p);
    if(!stat.isDirectory()||stat.isSymbolicLink())throw failure(unavailable);
    if(p===path.dirname(p))break;
  }
  return fs.lstatSync(abs,{bigint:true});
}
function createPublisher(dir){
  const original=checkDirectory(dir);
  function assertSame(){
    const now=checkDirectory(dir);
    if(now.dev!==original.dev||now.ino!==original.ino)throw failure(unavailable);
  }
  return value=>{
    const event=cleanEvent(value);
    assertSame();
    const handle=fs.opendirSync(dir);
    try{
      let items=0,pending=0;
      for(let d;(d=handle.readSync());){
        if(++items>8192 || (/\.(?:json|tmp)$/iu.test(d.name)&&++pending>=1024))throw failure(full);
      }
    }finally{handle.closeSync();}
    const id=randomUUID(),temp=path.join(dir,id+'.tmp'),dest=path.join(dir,id+'.json');
    let fd,created=false;
    try{
      fd=fs.openSync(temp,'wx',0o600);created=true;
      fs.writeFileSync(fd,JSON.stringify(event),'utf8');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
      assertSame();fs.renameSync(temp,dest);created=false;
      // Windows does not expose directory fsync via Node.
      if(process.platform!=='win32'){const d=fs.openSync(dir,'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}}
    }finally{
      if(fd!==undefined)try{fs.closeSync(fd);}catch{}
      if(created)try{assertSame();fs.unlinkSync(temp);}catch{}
    }
    return {status:'queued',event_id:id};
  };
}
function mcpHandler(publish){
  let stage=0;
  return value=>{
    const id=value?.id;
    const err=(code,message,data)=>({jsonrpc:'2.0',id:id??null,error:{code,message,...(data?{data}:{})}});
    if(!object(value)||value.jsonrpc!=='2.0'||typeof value.method!=='string'||
      (id!==undefined&&!(typeof id==='string'&&id.length<=256||Number.isSafeInteger(id))))return {jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}};
    const p=value.params??{},method=value.method;
    if(id===undefined){
      if(method==='notifications/initialized'&&stage===1)stage=2;
      return;
    }
    if(!object(p))return err(-32602,'Invalid parameters');
    const meta=p._meta,ver=meta?.['io.modelcontextprotocol/protocolVersion'],modern=ver===MODERN;
    const ok=result=>({jsonrpc:'2.0',id,result:{...(modern?{resultType:'complete'}:{}),...result}});
    if(ver!==undefined&&!modern)return err(-32022,'Unsupported protocol version',{supported:SUPPORTED,requested:typeof ver==='string'&&/^\d{4}-\d{2}-\d{2}$/u.test(ver)?ver:'unknown'});
    if(modern&&(!object(meta['io.modelcontextprotocol/clientInfo'])||typeof meta['io.modelcontextprotocol/clientInfo'].name!=='string'||typeof meta['io.modelcontextprotocol/clientInfo'].version!=='string'||!object(meta['io.modelcontextprotocol/clientCapabilities'])))return err(-32602,'Missing required modern client metadata');
    if(method==='server/discover'&&modern)return ok({supportedVersions:SUPPORTED,capabilities:{tools:{}},_meta:{'io.modelcontextprotocol/serverInfo':INFO},instructions:INSTRUCTIONS});
    if(method==='ping')return ok({});
    if(method==='initialize'&&!modern){
      if(stage!==0||typeof p.protocolVersion!=='string'||!object(p.capabilities)||!object(p.clientInfo))return err(-32602,'Invalid initialization');
      stage=1;
      return ok({protocolVersion:LEGACY.includes(p.protocolVersion)?p.protocolVersion:LEGACY[0],serverInfo:INFO,capabilities:{tools:{}},instructions:INSTRUCTIONS});
    }
    if(!modern&&stage!==2)return err(-32002,'Initialize the connection first');
    if(method==='tools/list')return p.cursor?err(-32602,'Invalid cursor'):ok({tools:[TOOL]});
    if(method==='tools/call'){
      if(p.name!==TOOL.name)return err(-32602,'Unknown tool');
      try{return ok({content:[{type:'text',text:JSON.stringify(publish(p.arguments))}],isError:false});}
      catch(e){return ok({content:[{type:'text',text:e.publicMessage||unavailable}],isError:true});}
    }
    return err(-32601,'Method not found');
  };
}
const decode=b=>new TextDecoder('utf-8',{fatal:true}).decode(b);
async function emit(value){if(!process.stdout.write(JSON.stringify(value)+'\n'))await once(process.stdout,'drain');}
async function run(){
  const args=process.argv.slice(2),submit=args.length===3&&args[2]==='--submit';
  if(args[0]!=='--inbox'||!args[1]||args.length!==2&&!submit)throw failure('Use --inbox <absolute enrolled directory> [--submit]');
  const publish=createPublisher(args[1]);
  if(submit){
    const chunks=[];let length=0;
    for await(const chunk of process.stdin){length+=chunk.length;if(length>MAX_FRAME)throw failure(invalid);chunks.push(chunk);}
    let input;try{input=JSON.parse(decode(Buffer.concat(chunks,length)));}catch{throw failure(invalid);}
    await emit(publish(input));return;
  }
  const handle=mcpHandler(publish),parseError={jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid UTF-8 JSON frame'}};
  let fragments=[],length=0,oversize=false;
  for await(const chunk of process.stdin){
    let start=0;
    while(start<chunk.length){
      const end=chunk.indexOf(10,start),part=chunk.subarray(start,end<0?chunk.length:end);
      if(!oversize){
        length+=part.length;
        if(length>MAX_FRAME){oversize=true;fragments=[];}
        else fragments.push(part);
      }
      if(end<0)break;
      if(oversize)await emit(parseError);
      else if(length){
        let v,good=true;try{v=JSON.parse(decode(Buffer.concat(fragments,length)));}catch{good=false;}
        const result=good?handle(v):parseError;if(result)await emit(result);
      }
      start=end+1;fragments=[];length=0;oversize=false;
    }
  }
}
run().catch(e=>{process.stderr.write((e.publicMessage||unavailable)+'\n');process.exitCode=1;});
