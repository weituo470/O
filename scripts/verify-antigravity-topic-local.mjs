// Optional acceptance against a real, already connected source. Never called by CI.
// No application start, refresh, grant, model, network, transcript or artifact-content reader.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

async function main(args){
  if(args.length===0||args[0]==='--help'){
    console.log('只读验收：node scripts/verify-antigravity-topic-local.mjs --real [首条会话 UUID] [另一条会话 UUID]。仅在用户同意本次查预览和产物文件名时运行；默认不访问任何实际数据。');return;
  }
  assert.ok(args[0]==='--real'&&args.length<=3&&args.slice(1).every(x=>/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x)),'非法参数，未搜索');
  assert.equal(process.platform,'win32','此脚本仅对已验证的 Windows 本机工作区运行');
  const {parseSessionTopicQuery}=await import('../dist/desktop/shared/session-topic.js');
  const {searchStewardSessionTopicExtended}=await import('../dist/desktop/main/steward-topic-search.mjs');
  const {sourceConsentGenerationKey}=await import('../dist/desktop/main/sources/permissions.mjs');
  const db=new DatabaseSync(join(process.env.APPDATA,'ALL','all.sqlite'),{readOnly:true,allowExtension:false,timeout:1200});
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    const approved=db.prepare("SELECT provider,profile,root FROM approved_source WHERE provider='antigravity' AND enabled=1");
    const current=()=>approved.all(),sources=current();
    assert.equal(sources.length,1,'需要一个已接入的反重力来源；本脚本不会新开权限');
    const readGeneration=db.prepare('SELECT value FROM workspace_meta WHERE key=?');
    const generation=()=>readGeneration.get(sourceConsentGenerationKey('antigravity'))?.value??null;
    const original=generation(),source=sources[0],canRead=()=>{
      const rows=current();return rows.length===1&&rows[0].profile===source.profile&&rows[0].root===source.root&&generation()===original;
    };
    const q=parseSessionTopicQuery('查找反重力里关于名片设计的会话');assert.equal(q?.provider,'antigravity');
    const result=await searchStewardSessionTopicExtended(db,sources,q,canRead);
    assert.ok(canRead(),'来源在检索时发生变化，不回报旧结果');
    const found=result.links.map(l=>({title:l.title,id:l.ref.nativeId}));
    assert.ok(found.length>0,'没有可核对的相关会话');
    assert.ok(result.links.every(l=>l.ref.provider===source.provider&&l.ref.profile===source.profile),'混入其它来源');
    assert.equal(new Set(found.map(l=>l.id)).size,found.length);
    assert.match(result.reply,/(?:\.(?:jpe?g|png|html?|md|svg|pdf|webp)\b)/iu,'回答缺少可核对的产物文件名');
    if(args[1])assert.equal(found[0].id,args[1],'第一条不是已知原会话');
    if(args[2])assert.ok(found.some(l=>l.id===args[2]),'没有返回第二条已知会话');
    console.log(JSON.stringify({route:'O 生产查询服务（只读调用，不向聊天发消息）',matches:found,reply:result.reply},null,2));
  }finally{db.close();}
}
await main(process.argv.slice(2));
