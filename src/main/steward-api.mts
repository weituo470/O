import {randomUUID} from 'node:crypto';
import {readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {
  API_BASES, API_PROVIDERS, deepseekEfforts,
  type ApiConnection, type ApiProvider, type ApiRoute, type ApiSettings,
} from '../shared/steward-api.js';
import {buildPrompt, type Brief} from './steward.mjs';
import {record} from './sources/contracts.mjs';

type Saved = Omit<ApiConnection,'hasKey'> & {cipher:string|null};
type Vault = {seal(value:string):Promise<string>; open(value:string):Promise<string>};
type Access = {profile:ApiConnection; key:string};
const uuid = (v:unknown):v is string => typeof v==='string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v);
export function apiModelId(v:unknown):v is string {
  return typeof v==='string' && /^[a-z\d][a-z\d._:/@-]{0,149}$/i.test(v);
}
function connectionView({cipher,...p}:Saved):ApiConnection {return {...p,hasKey:!!cipher};}
function endpoint(provider:ApiProvider, raw:unknown) {
  if(provider!=='openai-compatible')return API_BASES[provider];
  let url:URL;
  try {
    if(typeof raw!=='string'||raw.length>400||!/^https?:\/\//iu.test(raw.trim())||/[\s\\?#]/u.test(raw.trim()))throw Error();
    url=new URL(raw.trim());
  } catch {throw Error('请输入有效的 API 基础地址，例如 https://example.com/v1。');}
  if(url.username||url.password||url.search||url.hash||(!loopback(url)&&url.protocol!=='https:')||
    !['http:','https:'].includes(url.protocol)||/%/u.test(url.pathname))throw Error('API 地址必须使用 HTTPS（本机回环可用 HTTP），不得包含凭据、查询参数或片段。');
  const path=url.pathname.replace(/\/+$/u,'');
  if(/\/(?:chat\/completions|responses|messages)$/i.test(path))throw Error('请输入基础地址，不要附带 /chat/completions、/responses 或 /messages。');
  return url.origin+path;
}
function loopback(u:URL){return ['127.0.0.1','localhost','[::1]'].includes(u.hostname);}
function fields(raw:unknown) {
  const v=record(raw);
  if(!v||!API_PROVIDERS.some(p=>p===v.provider))throw Error('请选择 API 类型。');
  const provider=v.provider as ApiProvider;
  const label=typeof v.label==='string'?v.label.trim():'';
  if(!label||label.length>48||/[\p{Cc}\p{Cf}]/u.test(label))throw Error('请填写不超过 48 字的连接名称。');
  const model=typeof v.model==='string'?v.model.trim():v.model;
  if(!apiModelId(model))throw Error('请填写供应商提供的有效模型 ID。');
  const effort=deepseekEfforts(provider,model).find(e=>e===v.effort)??null;
  if(v.effort!=null&&!effort)throw Error('这个模型不支持所选的思考强度。');
  return {provider, label, model, effort, baseUrl:endpoint(provider,v.baseUrl), vision:v.vision===true, shareContext:v.shareContext===true};
}

// This file is deliberately separate from steward.sqlite and the project backup.
export class ApiConnectionStore {
  private entries:Saved[]=[];
  private active:ApiRoute|undefined;
  constructor(private readonly file:string, private readonly vault:Vault) {
    let raw:unknown;
    try {raw=JSON.parse(readFileSync(file,'utf8'));} catch(e) {
      if(record(e)?.code==='ENOENT')return;
      throw Error('模型连接配置无法读取；没有覆盖原文件。');
    }
    const data=record(raw);
    if(!data||data.version!==1||!Array.isArray(data.entries)||data.entries.length>24||
      !(data.active===undefined||data.active===null||data.active==='codex'||uuid(data.active)))throw Error('模型连接配置格式不受支持。');
    this.entries=data.entries.map(raw=>{
      const v=record(raw), p=fields(v);
      if(!v||!uuid(v.id)||!uuid(v.revision)||!(v.cipher===null||typeof v.cipher==='string'&&/^[a-z\d+/]+={0,2}$/i.test(v.cipher)&&v.cipher.length<=8192)||
        (v.cipher===null&&!loopback(new URL(p.baseUrl))))throw Error('模型连接配置不完整。');
      return {...p,id:v.id,revision:v.revision,cipher:v.cipher};
    });
    if(new Set(this.entries.map(p=>p.id)).size!==this.entries.length||uuid(data.active)&&!this.entries.some(p=>p.id===data.active))
      throw Error('模型连接配置不完整。');
    this.active=data.active as ApiRoute|undefined;
  }
  view(legacy:boolean):ApiSettings{
    return {connections:this.entries.map(connectionView),active:this.active===undefined?(legacy?'codex':null):this.active,legacy:legacy||this.active==='codex'};
  }
  selected(legacy:boolean):ApiConnection|undefined {
    const v=this.view(legacy);return v.connections.find(p=>p.id===v.active);
  }
  private commit(entries:Saved[], active:ApiRoute|undefined){
    const tmp=this.file+'.'+randomUUID()+'.tmp';
    try {
      writeFileSync(tmp,JSON.stringify({version:1,active,entries}),{flag:'wx',mode:0o600,flush:true});
      renameSync(tmp,this.file);
    } catch {
      try {rmSync(tmp,{force:true});}catch{}
      throw Error('无法写入模型连接设置，原配置未更改。');
    }
    this.entries=entries;this.active=active;
  }
  private find(id:unknown, revision:unknown){
    const old=uuid(id)?this.entries.find(p=>p.id===id):undefined;
    if(!old||old.revision!==revision)throw Error('这条连接已更改或删除，请重新打开设置。');
    return old;
  }
  private draft(raw:unknown) {
    const v=record(raw),config=fields(v);
    const old=v?.id===undefined?undefined:this.find(v.id,v.revision);
    if(old&&old.provider!==config.provider)throw Error('请新建连接来更换 API 类型。');
    const key=typeof v?.key==='string'?v.key.trim():'';
    if(key&&(key.length<8||key.length>2048||/[^\x21-\x7e]/u.test(key)))throw Error('API Key 格式无效，请检查后重新输入。');
    const cipher=old?.baseUrl===config.baseUrl?old.cipher:null;
    if(!key&&!cipher&&!loopback(new URL(config.baseUrl)))throw Error('请输入此地址的 API Key。修改地址后不会沿用旧密钥。');
    if(key&&(config.label.includes(key)||config.model.includes(key)||config.baseUrl.includes(key)))
      throw Error('请只把 API Key 填在密钥输入框。');
    return {profile:{...config,id:old?.id??randomUUID(),revision:randomUUID(),hasKey:!!(key||cipher)},key,cipher};
  }
  async save(raw:unknown, makeDefault:boolean) {
    const {profile,key,cipher}=this.draft(raw);
    if(this.entries.length>=24&&!this.entries.some(p=>p.id===profile.id))throw Error('最多保存 24 条连接，请先删除不用的配置。');
    const {hasKey:_hasKey,...rest}=profile;
    const saved={...rest,cipher:key?await this.seal(key):cipher};
    const existing=this.entries.find(p=>p.id===saved.id);
    this.commit(existing?this.entries.map(p=>p.id===saved.id?saved:p):[...this.entries,saved],makeDefault?saved.id:this.active);
  }
  setDefault(id:unknown, revision:unknown){
    if(id!==null&&id!=='codex')this.find(id,revision);
    this.commit(this.entries,id as ApiRoute);
  }
  remove(id:unknown, revision:unknown){
    const row=this.find(id,revision);
    this.commit(this.entries.filter(p=>p!==row),this.active===row.id?null:this.active);
  }
  private async seal(key:string) {
    try {return await this.vault.seal(key);}catch{throw Error('系统密钥存储不可用。没有保存，也不会明文存储密钥。');}
  }
  private async open(cipher:string|null) {
    try {return cipher?await this.vault.open(cipher):'';}catch{throw Error('无法解锁此连接的 API Key。请检查系统密钥存储，或重新输入密钥。');}
  }
  async testAccess(draft:unknown):Promise<Access>{
    const {profile,key,cipher}=this.draft(draft);
    return {profile,key:key||await this.open(cipher)};
  }
  async access(connection:ApiConnection):Promise<Access>{
    const old=this.find(connection.id,connection.revision);
    return {profile:connectionView(old),key:await this.open(old.cipher)};
  }
}

export class StewardApiError extends Error {}
export type ApiFetch = (url:string, init:RequestInit)=>Promise<Response>;
const TEST_PROMPT='Connectivity check with synthetic content only. Reply OK.';
function requestBody(p:ApiConnection, brief:Brief|null) {
  const text=brief?buildPrompt(brief):TEST_PROMPT;
  const images=brief?.media?.flatMap(m=>m.png?[m.png.toString('base64')]:[])??[];
  if(images.length&&!p.vision)throw new StewardApiError('当前连接未启用图片输入。请切换至支持读图的模型或移除图片；没有发送。');
  const prompt=images.length?[{type:'text',text},...images.map(data=>p.provider==='anthropic'?
    {type:'image',source:{type:'base64',media_type:'image/png',data}}:
    {type:'image_url',image_url:{url:'data:image/png;base64,'+data}})]:text;
  const effort = p.provider==='deepseek' ? (brief?p.effort:(deepseekEfforts(p.provider,p.model).length?'none':null)) : null;
  const customProbeCap=new URL(p.baseUrl).hostname==='api.openai.com'?{max_completion_tokens:256}:{max_tokens:256};
  return {model:p.model,messages:[{role:'user',content:prompt}],stream:false,
    ...(p.provider==='anthropic'?{max_tokens:brief?4096:32}:p.provider==='deepseek'?{max_tokens:brief?8192:128}:
      brief?{}:customProbeCap),
    ...(effort?{thinking:{type:effort==='none'?'disabled':'enabled'},...(effort!=='none'?{reasoning_effort:effort}:{})}:{})};
}
function httpFailure(code:number) {
  if(code>=300&&code<400)return '接口要求重定向；O 不会把 API Key 转发到另一个地址。请填写最终基础地址。';
  if(code===401||code===403)return '接口拒绝了 API Key 或模型权限。请检查这条连接的密钥和账户。';
  if(code===404)return '接口或模型不存在。请检查 Base URL、协议和模型 ID。';
  if(code===429||code===402)return '接口限流或余额不足。请检查该供应商的额度；没有重试或换线路。';
  if(code===400||code===422)return '接口不接受本次参数。请核对协议、模型 ID、思考或图片能力。';
  return '模型接口当前不可用（HTTP '+code+'）。';
}
async function boundedJson(response:Response, signal:AbortSignal){
  const limit=1024*1024, reader=response.body?.getReader();
  if(!reader)throw new StewardApiError('模型接口没有返回可用数据。');
  try {
    const decode=new TextDecoder('utf-8');
    let size=0, text='';
    while(true){
      signal.throwIfAborted();
      const item=await reader.read();
      if(item.done)break;
      size+=item.value.byteLength;
      if(size>limit)throw new StewardApiError('模型响应超过安全大小上限。');
      text+=decode.decode(item.value,{stream:true});
    }
    const parsed=record(JSON.parse(text+decode.decode()));
    if(!parsed)throw Error();
    return parsed;
  } catch (e) {
    if(e instanceof StewardApiError||signal.aborted)throw e;
    throw new StewardApiError('接口没有返回有效 JSON；请检查 API 协议及 Base URL。');
  } finally {void reader.cancel().catch(()=>{});}
}
export async function callStewardApi(
  {profile:p,key}:Access, brief:Brief|null, signal?:AbortSignal, request:ApiFetch=fetch,
):Promise<{answer:{reply:string;sessionKey:string|null};reported?:string}>{
  const body=requestBody(p,brief);
  const headers:Record<string,string>={'content-type':'application/json',accept:'application/json'};
  if(p.provider==='anthropic'){
    headers['x-api-key']=key;headers['anthropic-version']='2023-06-01';
  } else if(key)headers.authorization='Bearer '+key;
  const deadline=AbortSignal.timeout(brief?180_000:30_000);
  const combined=signal?AbortSignal.any([signal,deadline]):deadline;
  try{
    const response=await request(p.baseUrl+(p.provider==='anthropic'?'/messages':'/chat/completions'),{
      method:'POST',headers,body:JSON.stringify(body),signal:combined,redirect:'manual',credentials:'omit',cache:'no-store',
    });
    if(!response.ok){void response.body?.cancel().catch(()=>{});throw new StewardApiError(httpFailure(response.status));}
    const v=await boundedJson(response,combined);
    const choice=Array.isArray(v.choices)?record(v.choices[0]):null;
    const blocks=p.provider==='anthropic'?v.content:record(choice?.message)?.content;
    const raw=typeof blocks==='string'?blocks:Array.isArray(blocks)?
      blocks.map(block=>{const x=record(block);return x?.type==='text'&&typeof x.text==='string'?x.text:'';}).join(''):'';
    const reply=raw.trim();
    if(!reply)throw new StewardApiError('接口连通，但所选模型没有返回可用文字。');
    const available=apiModelId(v.model)&&(!key||!v.model.includes(key))?v.model:undefined;
    if(!brief)return {answer:{reply:'OK',sessionKey:null},reported:available};
    if(choice?.finish_reason==='length'||v.stop_reason==='max_tokens')throw new StewardApiError('模型输出不完整，已保留你的原消息。');
    const normalized=reply.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,'$1').trim();
    let answer:{reply:string;sessionKey:string|null};
    if(normalized.startsWith('{')){
      let item:ReturnType<typeof record>;
      try{item=record(JSON.parse(normalized));}catch{throw new StewardApiError('模型没有返回完整的回答格式。');}
      if(typeof item?.reply!=='string'||!item.reply.trim())throw new StewardApiError('模型没有返回可用的回答。');
      answer={reply:item.reply,sessionKey:typeof item.sessionKey==='string'?item.sessionKey:null};
    } else {
      // Generic compatible backends need not support JSON mode. Plain replies can never create a link.
      answer={reply,sessionKey:null};
    }
    if(answer.reply.length>3500||key&&answer.reply.includes(key))throw new StewardApiError('模型回答超出允许范围；没有写入回复。');
    return {answer,reported:available};
  }catch(e){
    if(signal?.aborted)throw new StewardApiError('已停止等待。');
    if(deadline.aborted)throw new StewardApiError('模型连接超时；没有重试或换线路。');
    if(e instanceof StewardApiError)throw e;
    throw new StewardApiError('无法访问模型接口。请检查网络、HTTPS 证书和 API 地址。');
  }
}
