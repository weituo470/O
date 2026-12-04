// Opt-in live acceptance. Read only O's existing indexes; the production Grok
// adapter also verifies its active-account marker. Optional metadata requires
// an explicit one-shot invocation; never read a transcript or artifact body.
// Keep private query/results on the caller's console, not in the repo or O chat.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

async function verify(args) {
  if (!args.length || args[0] === '--help') {
    console.log('用法：node scripts/verify-global-topic-local.mjs --real "找出关于……的会话" [--coverage]。默认不读预览。仅在用户同意本次补查时加 --metadata-once 检索反重力短预览和产物名，不记住授权。');
    return;
  }
  const flags=args.slice(2);assert.ok(args.length>=2 && args.length<=4 && flags.every(f=>['--coverage','--metadata-once'].includes(f)) && new Set(flags).size===flags.length && args[0]==='--real','无效的检索参数');
  assert.equal(process.platform, 'win32');
  const {parseAnySessionTopicQuery} = await import('../dist/desktop/shared/session-topic.js');
  const query = parseAnySessionTopicQuery(args[1]);
  assert.equal(query?.provider, 'all', '没有识别为全来源会话检索；未打开本机数据');
  const {SourceRegistry} = await import('../dist/desktop/main/sources/permissions.mjs');
  const {searchStewardGlobalTopic} = await import('../dist/desktop/main/steward-global-topic.mjs');
  const {readTopicPostings} = await import('../dist/desktop/main/steward-topic-postings.mjs');
  const open = name => new DatabaseSync(join(process.env.APPDATA, 'ALL', name+'.sqlite'), {readOnly:true, allowExtension:false, timeout:1500});
  const work = open('all'); let local;
  try {
    local = open('steward');
    for (const db of [work,local]) db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    // Detect external refreshes, revocations or account changes during this query.
    const version = [work,local].map(db => db.prepare('PRAGMA data_version'));
    const stamp = () => JSON.stringify(version.map(q => q.get().data_version));
    const initial = stamp(), current = () => initial === stamp();
    const sources = new SourceRegistry(work).enabled();
    const idx = readTopicPostings(work, local, sources, query.topic);
    if (args.includes('--coverage')) {
      // Only source-level counters/permission booleans, never secrets, original turns,
      // memory records, paths, or opaque/hashed lexemes.
      const names = new Set(local.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(x=>x.name));
      const present = t => names.has(t);
      const on = present('steward_settings') && local.prepare("SELECT value FROM steward_settings WHERE key='learning-v1'").get()?.value === 1;
      const grants = on && present('steward_learn_grant') ? local.prepare('SELECT DISTINCT provider FROM steward_learn_grant').all().map(x=>x.provider) : [];
      console.log(JSON.stringify({learningEnabled:on,grantedProviders:grants,queryableProviders:idx.providers,missingSchema:
        ['evidence_secret','evidence_turn','evidence_fact','evidence_term','evidence_withdrawn_turn'].filter(t=>!present(t))}));
    }
    assert.ok(current(),'查询时授权或数据变化；未披露结果');
    const result = await searchStewardGlobalTopic(work, sources, query.topic, {
      bodyRefs:idx.refs, bodyWeakRefs:idx.weakRefs, bodyAnchorRefs:idx.anchorRefs,
      bodySources:idx.providers, reviewProviders:idx.reviewProviders, isCurrent:current, canReadMetadata:()=>flags.includes('--metadata-once')&&current()
    });
    assert.ok(current(),'查询时授权或数据变化；未披露结果');
    console.log(result.reply);
  } finally {
    local?.close(); work.close();
  }
}
await verify(process.argv.slice(2));
