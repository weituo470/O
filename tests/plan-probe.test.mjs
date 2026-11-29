import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {AUTH,RESOURCE,attempt,acceptCallback,browserAuthorization,validateIdentity,exchange,catalog,decodeStream,inference,revoke,swatch} from '../scripts/plan-probe/protocol.mjs';

const host='urn:uuid:0e07e16c-0381-441f-af62-35298350a817',clientId='oaiapp_fixture_001';
const session={plan:true,access:'synthetic.OAuth.token',expires:Date.now()+6e6,refresh:'synthetic-refresh',identity:{clientId}};
const keys=generateKeyPairSync('rsa',{modulusLength:2048}),jwks={keys:[{...keys.publicKey.export({format:'jwk'}),kid:'probe',alg:'RS256'}]};
const to64=obj=>Buffer.from(JSON.stringify(obj)).toString('base64url');
const testJwt=(nonce,over={})=>{
    const now=Math.floor(Date.now()/1000),raw=to64({alg:'RS256',kid:'probe'})+'.'+to64({iss:AUTH,aud:clientId,sub:'qa',
        nonce,iat:now,exp:now+1000,email:'fixture@example.invalid',email_verified:true,...over});
    return raw+'.'+sign('RSA-SHA256',Buffer.from(raw),keys.privateKey).toString('base64url');
};
const localhost=a=>'/auth/callback?'+new URLSearchParams({code:'qa-code',client_id:clientId,state:a.state});
const eventStream=(events)=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\r\n\r\n').join(''),{headers:{'content-type':'text/event-stream'}});
const done=(output)=>eventStream([{type:'response.output_text.delta',delta:output},{type:'response.completed',response:{model:'fixture-reported'}}]);
const metadata={issuer:AUTH,jwks_uri:AUTH+'/qa-jwks',revocation_endpoint:AUTH+'/qa-revocation'};
test('fresh state and S256 PKCE; redirects and callbacks cannot change registration or ignore state',()=>{
  const a=attempt(host,54321),b=attempt(host,54321),u=new URL(a.url);
  assert.notEqual(a.state,b.state);assert.notEqual(a.nonce,b.nonce);assert.equal(u.origin,AUTH);
  assert.equal(u.searchParams.get('resource'),RESOURCE);assert.equal(u.searchParams.get('client_id'),'dynamic_agent_client');
  assert.equal(u.searchParams.get('redirect_uri'),'http://127.0.0.1:54321/auth/callback');
  assert.equal(u.searchParams.get('code_challenge'),createHash('sha256').update(a.verifier).digest('base64url'));
  assert.deepEqual(acceptCallback(localhost(a),a),{clientId,code:'qa-code'});
  for(const invalid of ['/auth/callback?state=x','/auth/callback?state='+a.state+'&state='+a.state,localhost(a).replace(clientId,'dynamic_agent_client')])
    assert.throws(()=>acceptCallback(invalid,a));
  assert.throws(()=>acceptCallback('/auth/callback?error=access_denied&state='+a.state,a),/denied/);
  const saved=attempt(host,54321,{clientId,sub:'qa'});assert.equal(new URL(saved.url).searchParams.has('agent_name_hint'),false);
  assert.throws(()=>acceptCallback(localhost(saved).replace(clientId,'oaiapp_other_001'),saved));
});
test('loopback listener ignores invalid callbacks, accepts one exact callback and does not need a real browser',async()=>{
  const outcome=await browserAuthorization(host,async href=>{
    const u=new URL(href),x=u.searchParams,callback=x.get('redirect_uri');
    assert.equal(new URL(callback).hostname,'127.0.0.1');
    assert.equal((await fetch(callback+'?state=wrong')).status,400);
    assert.equal((await fetch(callback+'?'+new URLSearchParams({state:x.get('state'),code:'test',client_id:clientId}))).status,200);
  });
  assert.equal(outcome.clientId,clientId);
});
test('OIDC verifies signature, issuer, audience, nonce, expiry and original account on reauthorization',()=>{
 const args={clientId,nonce:'rand'};
 const good=testJwt('rand');
 assert.equal(validateIdentity(good,jwks,args).label,'fixture@example.invalid');
 for(const invalid of [testJwt('bad'),testJwt('rand',{aud:'wrong'}),testJwt('rand',{iss:AUTH+'/x'}),testJwt('rand',{exp:0}),
   good.split('.').slice(0,2).join('.')+'.AAAA',testJwt('rand',{sub:'another'})])
   assert.throws(()=>validateIdentity(invalid,jwks,{...args,saved:{sub:'qa'}}),/bad-identity/);
});
test('exchange uses issued ID and exact callback URI; a valid sign-in without plan scopes grants no inference',async()=>{
 const a=attempt(host,54321),requests=[];
 const fetcher=async(u,i)=>{requests.push([u,i]);if(u.includes('/oauth/token'))return Response.json({
    id_token:testJwt(a.nonce),access_token:'synthetic',token_type:'Bearer',expires_in:3600,scope:'openid'});
   return Response.json(u===metadata.jwks_uri?jwks:metadata);};
 const out=await exchange({clientId,code:'x',attempt:a},fetcher);
 assert.deepEqual([out.plan,out.access],[false,null]);assert.equal(requests[0][1].body.get('client_id'),clientId);
 assert.equal(requests[0][1].body.get('redirect_uri'),a.redirect);
 assert.equal(requests[0][1].body.has('client_secret'),false);
 assert.ok(requests.every(([,i])=>i.redirect==='error'));
 await assert.rejects(catalog(out,()=>assert.fail('no preflight with an unauthorized token')),/not-authorized/);
});
test('catalog preserves visible account ordering and known modality; required statuses do not silently retry',async()=>{
 const listing={models:[{slug:'not-visible',visibility:'hidden'},{slug:'fixture-vision',display_name:'Vision',visibility:'list',input_modalities:['image']},
   {slug:'fixture-unknown',visibility:'list'},{slug:'fixture-no',visibility:'list',input_modalities:['text']}]};
 const models=await catalog(session,async(u,init)=>{
  assert.equal(u,RESOURCE+'/models');assert.equal(init.headers.Authorization,'Bearer '+session.access);
  return Response.json(listing);
 });
 assert.deepEqual(models.map(m=>[m.id,m.vision]),[['fixture-vision',true],['fixture-unknown',null],['fixture-no',false]]);
 await assert.rejects(catalog(session,async()=>Response.json({error:{code:'rate_limit_exceeded'}},{status:429})),/limit/);
 await assert.rejects(catalog({...session,expires:0},()=>assert.fail('expired token sent')),/expired/);
 await assert.rejects(inference(session,models,'fixture-no','image',()=>assert.fail('known text-only model sent image')),/no-vision/);
});
test('inference sends only synthetic text and actual image input, requires completed event, no provider/model fallback',async()=>{
 const models=[{id:'fixture-vision',vision:true}],blob=swatch();
 assert.equal(Buffer.from(blob.data.split(',')[1],'base64').readUInt32BE(16),80);
 const verifyRequest=(input,mode)=>{
   assert.equal(input.model,models[0].id);assert.equal(input.store,false);assert.equal(input.stream,true);
   const list=input.input[0].content;assert.equal(list.length,mode==='image'?2:1);
   if(mode==='image'){assert.equal(list[1].type,'input_image');assert.match(list[1].image_url,/^data:image\/png;base64,/);assert.doesNotMatch(list[0].text,/RED|BLUE|GREEN|PURPLE/);}
   return list[0].text.match(/O-TEST-\d+/)?.[0];
 };
 const text=await inference(session,models,models[0].id,'text',async(u,i)=>{assert.equal(u,RESOURCE+'/responses');return done(verifyRequest(JSON.parse(i.body),'text'));});
 assert.equal(text.passed,true);assert.equal(text.model,'fixture-reported');
 const image=await inference(session,models,models[0].id,'image',async(u,i)=>{verifyRequest(JSON.parse(i.body),'image');return done('A fake wrong answer');});
 assert.equal(image.passed,false);
 await assert.rejects(decodeStream(eventStream([{type:'response.output_text.delta',delta:'partial'}])),/incomplete/);
 await assert.rejects(decodeStream(eventStream([{type:'response.failed',response:{error:{code:'insufficient_quota'}}}])),/limit/);
});
test('disconnect uses official issuer revocation and never follows an unexpected URL',async()=>{
 const requests=[];
 assert.equal(await revoke(session,async(u,i)=>{requests.push([u,i]);return u===metadata.revocation_endpoint?new Response(null):Response.json(metadata);}),true);
 assert.equal(requests[1][1].body.get('token_type_hint'),'refresh_token');
 await assert.rejects(revoke(session,async()=>Response.json({...metadata,revocation_endpoint:'https://example.invalid/revoke'})),/bad-metadata/);
});
