'use strict';
const get=id=>document.getElementById(id);
const errors={
  denied:'你未同意授权。没有发出模型请求。',cancelled:'已停止等待。',expired:'连接已过期或撤销。请断开后重新连接。',
  'callback-timeout':'浏览器授权超时。请重新发起。',ineligible:'当前账号或工作区不能使用这项套餐权限；没有切换计费方式。',
  limit:'当前套餐额度或速率受限。不会自动重试或切换通道。',network:'连接到官方服务失败，请检查网络。',timeout:'连接超时，没有自动重试。',
  store:'本机保护存储不可用，未保存注册。','no-vision':'目录明确表示此模型不支持图片输入，请手动选择其他模型。',
  'bad-models':'服务未返回可显示的模型。','bad-identity':'无法验证账号签名或身份，未连接。','sign-out-first':'请先断开当前账号。',
  'bad-registration':'官方注册回执不完整或账号注册不匹配。','expired-code':'授权码已失效，请重新发起。',
  'bad-metadata':'无法验证官方授权配置。','request-failed':'官方请求未完成。','exchange-failed':'官方授权码交换失败。',
  'not-authorized':'没有获得 ChatGPT 套餐权限。','bad-model':'请选择当前账号可用的模型。'
};
let locked=false,prior=null,known='';
function draw(p){
  prior=p;
  if(p.fixture)get('mode').textContent='离线示例 · 不打开浏览器、不发送请求。以下结果均为模拟。';
  const status=p.account?p.account+(p.expired?' · 登录过期':p.hasPlan?' · ChatGPT 套餐已授权':' · 已登录，未授予套餐用量'):p.busy==='connect'||p.busy==='different'?'等待浏览器授权':'尚未连接';
  get('connection').textContent=status;
  for(const name of ['connect','different']){get(name).hidden=!!p.account;get(name).disabled=!!p.busy;}
  get('disconnect').hidden=!p.account;get('disconnect').disabled=!!p.busy;
  get('cancel').hidden=!p.busy||p.busy==='disconnect';
  const models=get('models'),signature=JSON.stringify(p.models);
  if(signature!==known){const same=models.value;models.replaceChildren();for(const m of p.models){const opt=document.createElement('option');opt.value=m.id;opt.textContent=m.label;models.append(opt);}
    if(p.models.some(m=>m.id===same))models.value=same;known=signature;}
  const ready=!!p.hasPlan&&!p.expired&&!p.busy,model=p.models.find(x=>x.id===models.value);
  models.disabled=!ready||!model;get('refresh').disabled=!ready;get('text').disabled=!ready||!model;get('image').disabled=!ready||!model||model.vision===false;
  get('hint').textContent=model?.vision===false?'当前模型目录明确标为不支持识图。':
    model?.vision===null?'目录未回报识图能力；可主动发一张合成色块测试，不会发送你的图片。':
    '你点击测试后才会发请求，只发送合成内容，使用本人的 ChatGPT 套餐。';
  get('out').hidden=!p.result;
  if(p.result){const r=p.result;get('summary').textContent=(r.passed?'符合预期':'未达到预期')+' · 请求 '+r.requested+' · 回报 '+(r.model??'未回报')+' · 预期 '+r.expected;
    get('reply').textContent=r.text;}else get('reply').textContent='';
  get('message').textContent=p.error?(errors[p.error]??'未得到可验证结果；没有自动切换通道。'):p.signOut?
      (p.signOut==='revoked'?'已断开。':'已清除本次会话。远端撤销未确认，可在 ChatGPT 设置里断开。'):'';
}
async function action(op){
  if(!prior)return;
  if(locked&&op!=='cancel')return;
  if(op==='cancel'){draw(await window.oProbe.call('cancel'));return;}
  locked=true;const id=get('models').value;
  draw({...prior,busy:op,result:null,error:null});
  let polling=true;
  const poll=setInterval(()=>void window.oProbe.call('state').then(p=>{if(polling)draw(p);},()=>{}),650);
  try{const p=await window.oProbe.call(op,id);polling=false;clearInterval(poll);draw(p);}
  catch{get('message').textContent='原型运行出错。';}
  finally{polling=false;clearInterval(poll);locked=false;}
}
for(const name of ['connect','different','disconnect','cancel','text','image','refresh'])get(name).addEventListener('click',()=>void action(name==='refresh'?'models':name));
get('models').addEventListener('change',()=>{if(prior)draw(prior);});
void window.oProbe.call('state').then(draw);
setInterval(()=>{if(!locked)void window.oProbe.call('state').then(p=>{if(!locked)draw(p);},()=>{});},15_000);
