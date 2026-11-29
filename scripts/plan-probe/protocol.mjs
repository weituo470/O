import {createHash,createPublicKey,randomBytes,randomInt,timingSafeEqual,verify} from 'node:crypto';
import {createServer} from 'node:http';
import {crc32,deflateSync} from 'node:zlib';

export const AUTH='https://auth.openai.com',RESOURCE='https://api.openai.com/v1';
const DIRECT='chatgpt.tokens.use.direct',REGISTRATION='dynamic_agent_client';
const fixedScope='openid profile email offline_access resource.invoke '+DIRECT;
const secret=()=>randomBytes(32).toString('base64url');
const clientShape=/^oaiapp_[a-zA-Z0-9_-]{6,160}$/u;
const idShape=/^urn:uuid:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u;
const modelShape=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/u;
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export class ProbeError extends Error{constructor(code){super(code);this.code=code;}}
const fail=code=>{throw new ProbeError(code);};
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
export function attempt(host,port,saved=null){
  if(!idShape.test(host)||!Number.isInteger(port)||port<1||port>65535||(saved&&!clientShape.test(saved.clientId)))fail('bad-registration');
  const verifier=secret(),state=secret(),nonce=secret(),redirect='http://127.0.0.1:'+port+'/auth/callback';
  const url=new URL(AUTH+'/api/accounts/authorize');
  url.search=new URLSearchParams({client_id:saved?.clientId??REGISTRATION,ext_agent_host_id:host,
    ...(!saved?{agent_name_hint:'O'}:{}),response_type:'code',redirect_uri:redirect,scope:fixedScope,resource:RESOURCE,
    state,nonce,code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')}).toString();
  return {url:url.href,verifier,state,nonce,redirect,saved};
}
export function acceptCallback(target,a){
  if(typeof target!=='string'||target.length>8192||!target.startsWith('/auth/callback?'))fail('bad-callback');
  const u=new URL(target,a.redirect),p=u.searchParams;
  if(u.origin!==new URL(a.redirect).origin||u.pathname!=='/auth/callback'||
    ['state','code','client_id','error'].some(key=>p.getAll(key).length>1)||!eq(p.get('state'),a.state))fail('bad-callback');
  if(p.has('error'))fail(p.get('error')==='access_denied'?'denied':'authorization-failed');
  const code=p.get('code'),reported=p.get('client_id'),clientId=a.saved?.clientId??reported;
  if(!code||code.length>2048||!clientShape.test(clientId??'')||(reported&&reported!==clientId))fail('bad-registration');
  return {code,clientId};
}
export async function browserAuthorization(host,open,saved=null,signal){
  if(signal?.aborted)fail('cancelled');
  let server,a,timer,close,resolve,reject;
  const result=new Promise((ok,no)=>{resolve=ok;reject=no;});void result.catch(()=>{});
  const abort=()=>{close?.();reject(new ProbeError('cancelled'));};
  close=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);server?.close();};
  server=createServer({maxHeaderSize:12000,keepAliveTimeout:1000,requestTimeout:5000},(req,res)=>{
    let match;
    try{
      if(!a||req.method!=='GET'||req.headers.host!==new URL(a.redirect).host)fail('bad-callback');
      match=acceptCallback(req.url,a);
    }catch(e){
      const terminal=e.code==='denied'||e.code==='authorization-failed'||e.code==='bad-registration';
      res.writeHead(terminal?200:400,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'"});
      res.end(terminal?'授权未完成，请回到 O 验证窗口。':'无效的本机回调。');
      if(terminal){close();reject(e);}
      return;
    }
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'"});
    res.end('已收到浏览器回执。请回到 O 验证窗口查看最终结果。');close();resolve({...match,attempt:a});
  });
  try{
    await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});
    server.on('error',abort);
    a=attempt(host,server.address().port,saved);
    if(signal?.aborted)fail('cancelled');
    signal?.addEventListener('abort',abort,{once:true});
    timer=setTimeout(()=>{close();reject(new ProbeError('callback-timeout'));},180_000);
    await open(a.url);
    return await result;
  }finally{close();}
}

const linked=(path)=>{const u=new URL(path);if(u.origin!==AUTH||u.username||u.password||u.search||u.hash)fail('bad-metadata');return u.href;};
async function call(fetcher,url,init={},signal,ms=15_000){
  const deadline=AbortSignal.timeout(ms);
  try{return await fetcher(url,{...init,redirect:'error',cache:'no-store',signal:signal?AbortSignal.any([signal,deadline]):deadline});}
  catch{fail(signal?.aborted?'cancelled':deadline.aborted?'timeout':'network');}
}
async function json(response,max=600_000){
  if(!response.body)fail('bad-response');
  const reader=response.body.getReader(),parts=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max)fail('bad-response');parts.push(Buffer.from(value));}
    return JSON.parse(Buffer.concat(parts).toString('utf8'));}
  catch(e){if(e instanceof ProbeError)throw e;fail('bad-response');}
  finally{try{await reader.cancel();}catch{}}
}
const form=data=>({method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(data)});
export function validateIdentity(token,jwks,{clientId,nonce,saved=null},now=Date.now()/1000){
  if(typeof token!=='string'||token.length>32000)fail('bad-identity');
  try{
    const split=token.split('.');
    if(split.length!==3||split.some(s=>!/^[\w-]+$/u.test(s)))fail('bad-identity');
    const [hdr,claims]=split.slice(0,2).map(s=>JSON.parse(Buffer.from(s,'base64url').toString('utf8')));
    const key=Array.isArray(jwks?.keys)&&jwks.keys.find(k=>k?.kid===hdr.kid&&typeof hdr.kid==='string'&&k.kty==='RSA'&&(!k.use||k.use==='sig')&&(!k.alg||k.alg==='RS256'));
    if(hdr.alg!=='RS256'||!key||!verify('RSA-SHA256',Buffer.from(split[0]+'.'+split[1]),createPublicKey({key,format:'jwk'}),Buffer.from(split[2],'base64url')))fail('bad-identity');
    const aud=Array.isArray(claims.aud)?claims.aud:[claims.aud];
    if(claims.iss!==AUTH||!aud.includes(clientId)||(aud.length>1&&claims.azp!==clientId)||(claims.azp&&claims.azp!==clientId)
       ||!Number.isFinite(claims.exp)||claims.exp<=now||!Number.isFinite(claims.iat)||claims.iat>now+120
       ||(claims.nbf!=null&&(!Number.isFinite(claims.nbf)||claims.nbf>now+120))
       ||!eq(claims.nonce,nonce)||typeof claims.sub!=='string'||!claims.sub||claims.sub.length>250
       ||(saved&&claims.sub!==saved.sub))fail('bad-identity');
    return {sub:claims.sub,label:claims.email_verified===true&&typeof claims.email==='string'?claims.email.slice(0,150):'已验证的账号',clientId};
  }catch{fail('bad-identity');}
}
async function oauthMeta(fetcher,signal){
  const r=await call(fetcher,AUTH+'/.well-known/openid-configuration',{},signal);
  if(!r.ok)fail('bad-metadata');
  const x=await json(r);if(x.issuer!==AUTH)fail('bad-metadata');return x;
}
export async function exchange(receipt,fetcher=fetch,signal){
  const a=receipt.attempt,clientId=receipt.clientId;
  const response=await call(fetcher,AUTH+'/api/accounts/oauth/token',form({grant_type:'authorization_code',client_id:clientId,
    code:receipt.code,code_verifier:a.verifier,redirect_uri:a.redirect,resource:RESOURCE}),signal);
  const p=await json(response);
  if(!response.ok)fail(p?.error==='invalid_grant'?'expired-code':response.status===403?'ineligible':'exchange-failed');
  const meta=await oauthMeta(fetcher,signal),k=await call(fetcher,linked(meta.jwks_uri),{},signal);
  if(!k.ok)fail('bad-metadata');
  const identity=validateIdentity(p.id_token,await json(k),{clientId,nonce:a.nonce,saved:a.saved});
  const granted=new Set(typeof p.scope==='string'?p.scope.split(/\s+/u):[]);
  const plan=granted.has(DIRECT)&&granted.has('resource.invoke');
  const bearer=typeof p.access_token==='string'&&p.access_token.length<24000&&/^[A-Za-z0-9._~-]+$/u.test(p.access_token)&&String(p.token_type).toLowerCase()==='bearer';
  if(plan&&(!bearer||!Number.isFinite(p.expires_in)||p.expires_in<=0||p.expires_in>86_400))fail('bad-response');
  return {identity,plan,expires:plan?Date.now()+p.expires_in*1000:0,access:plan?p.access_token:null,
    refresh:typeof p.refresh_token==='string'&&p.refresh_token.length<24000?p.refresh_token:null};
}
export async function revoke(session,fetcher=fetch,signal){
  if(!session?.refresh)return false;
  const meta=await oauthMeta(fetcher,signal);
  const r=await call(fetcher,linked(meta.revocation_endpoint),form({token:session.refresh,token_type_hint:'refresh_token',client_id:session.identity.clientId}),signal);
  return r.status===200;
}
const active=s=>{if(!s?.plan||!s?.access)fail('not-authorized');if(s.expires<=Date.now()+2000)fail('expired');return {Authorization:'Bearer '+s.access};};
function httpError(code,body){
  const err=body?.error?.code??body?.error;
  if(code===401)fail('expired');
  if(code===403||err==='subscription_sharing_user_not_eligible')fail('ineligible');
  if(code===429||['insufficient_quota','usage_limit_reached','rate_limit_exceeded'].includes(err))fail('limit');
  fail('request-failed');
}
export async function catalog(session,fetcher=fetch,signal){
  const response=await call(fetcher,RESOURCE+'/models',{headers:active(session)},signal);
  const raw=await json(response);if(!response.ok)httpError(response.status,raw);
  if(!Array.isArray(raw.models))fail('bad-models');
  const seen=new Set(),models=[];
  for(const m of raw.models){
    if(!object(m)||m.visibility!=='list'||typeof m.slug!=='string'||!modelShape.test(m.slug)||seen.has(m.slug))continue;
    const modalities=Array.isArray(m.input_modalities)?m.input_modalities:null;
    seen.add(m.slug);models.push({id:m.slug,label:typeof m.display_name==='string'?m.display_name.slice(0,100):m.slug,
      vision:modalities?modalities.includes('image'):null});
    if(models.length===100)break;
  }
  if(!models.length)fail('bad-models');
  return models;
}
const colors=[['RED',[223,34,39]],['BLUE',[20,79,216]],['GREEN',[31,153,56]],['PURPLE',[129,35,176]]];
export function swatch(){
  const [expected,rgb]=colors[randomInt(colors.length)],w=80,h=60,row=w*3+1,raw=Buffer.alloc(row*h,255),head=Buffer.alloc(13);
  head.writeUInt32BE(w,0);head.writeUInt32BE(h,4);head[8]=8;head[9]=2;
  for(let y=0;y<h;y++){raw[y*row]=0;for(let x=10;x<70&&y>=10&&y<50;x++)raw.set(rgb,y*row+1+x*3);}
  const chunk=(type,body)=>{const part=Buffer.concat([Buffer.from(type),body]),l=Buffer.alloc(4),c=Buffer.alloc(4);
    l.writeUInt32BE(body.length);c.writeUInt32BE(crc32(part));return Buffer.concat([l,part,c]);};
  const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
  return {expected,data:'data:image/png;base64,'+png.toString('base64')};
}
export async function decodeStream(response){
  const media=response.headers.get('content-type')??'';
  if(!media.toLowerCase().includes('text/event-stream')||!response.body)fail('bad-response');
  const dec=new TextDecoder(),reader=response.body.getReader();
  let text='',model=null,part='',bytes=0,complete=false;
  function event(chunk){
    const lines=chunk.split(/\r?\n/u).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart());
    const raw=lines.join('\n');if(!raw||raw==='[DONE]')return;
    let e;try{e=JSON.parse(raw);}catch{fail('bad-response');}
    if(e.type==='response.output_text.delta'&&typeof e.delta==='string')text+=e.delta;
    if(e.type==='response.completed'){complete=true;model=typeof e.response?.model==='string'?e.response.model.slice(0,160):null;}
    if(e.type==='response.failed'||e.type==='error'){const ecode=e.response?.error?.code??e.code;
      if(['insufficient_quota','rate_limit_exceeded','usage_limit_reached'].includes(ecode))fail('limit');
      fail('request-failed');}
    if(e.type==='response.incomplete')fail('incomplete');
    if(text.length>6000)fail('bad-response');
  }
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      bytes+=value.byteLength;if(bytes>750_000)fail('bad-response');
      part+=dec.decode(value,{stream:true});const separated=part.split(/\r?\n\r?\n/u);part=separated.pop();
      for(const p of separated)event(p);
    }
    part+=dec.decode();if(part.trim())event(part);
    if(!complete||!text.trim())fail('incomplete');
    return {text,model};
  }catch(e){if(e instanceof ProbeError)throw e;fail('incomplete');}
  finally{try{await reader.cancel();}catch{}}
}
export async function inference(session,models,id,mode,fetcher=fetch,signal){
  const model=models.find(m=>m.id===id);if(!model||!['text','image'].includes(mode))fail('bad-model');
  if(mode==='image'&&model.vision===false)fail('no-vision');
  const image=mode==='image'?swatch():null;
  const expected=image?.expected??'O-TEST-'+randomInt(100000,999999);
  const content=[{type:'input_text',text:image?'Which color is the rectangle in the image? Reply with a single uppercase English color word.':'Reply exactly with '+expected+'.'}];
  if(image)content.push({type:'input_image',image_url:image.data,detail:'low'});
  const response=await call(fetcher,RESOURCE+'/responses',{method:'POST',headers:{...active(session),'Content-Type':'application/json'},
    body:JSON.stringify({model:id,store:false,stream:true,input:[{role:'user',content}]})},signal,60_000);
  if(!response.ok)httpError(response.status,await json(response));
  const result=await decodeStream(response);
  return {...result,requested:id,expected,passed:result.text.trim()===expected};
}
