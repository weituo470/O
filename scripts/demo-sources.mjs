// Build the product walkthrough from synthetic native records. Normal mode
// never sees these files; demo mode uses the very same adapters and flow rules.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function createDemo() {
  const local = fileURLToPath(new URL('../.local/', import.meta.url));
  mkdirSync(local, { recursive: true });
  const root = mkdtempSync(join(local, 'guided-demo-'));
  const providers = ['codex', 'dsh', 'grokbot'];
  const configs = providers.map(provider => ({ provider, profile:'demo', root:join(root, provider) }));
  const write = (p, data) => { mkdirSync(dirname(p), {recursive:true}); writeFileSync(p,data); };
  const lines = (...data) => data.map(row=>JSON.stringify(row)).join('\n') + '\n';
  const note = 'C:\\Demo\\Projects\\潮汐笔记';
  const calendar = 'C:\\Demo\\Projects\\微光日历';
  const c1 = '11111111-1111-4111-8111-111111111111';
  const c = [
    [c1, '潮汐笔记：开发离线编辑器', note, 24, 16],
    ['22222222-2222-4222-8222-222222222222', '潮汐笔记：修复长文保存', note, 23, 11],
    ['77777777-7777-4777-8777-777777777777', '潮汐笔记：搭建第一个原型', note, 20, 10],
    ['88888888-8888-4888-8888-888888888888', '黑客松报名：调试现场签到页面', 'C:\\Demo\\Projects\\周末创客营', 23, 13],
    ['99999999-9999-4999-8999-999999999999', '元认知：复盘自己的决策习惯', 'C:\\Demo\\Projects\\周记', 22, 11],
  ];
  const time = (d,h) => new Date(Date.UTC(2026,10,d,h-8)).toISOString();
  c.forEach(([id,title,cwd,d,h]) => {
    const timestamp = time(d,h);
    write(join(configs[0].root,'sessions','2026','11',String(d),'rollout-'+timestamp.slice(0,19).replaceAll(':','-')+'-'+id+'.jsonl'),
      lines({type:'session_meta',timestamp,payload:{id,timestamp,...(cwd ? {cwd} : {})}}));
  });
  mkdirSync(join(configs[0].root,'archived_sessions'),{recursive:true});
  write(join(configs[0].root,'session_index.jsonl'), lines(...c.map(([id,thread_name,,d,h])=>({id,thread_name,updated_at:time(d,h)}))));
  for (const [id, cwd, title, day] of [
    ['44444444-4444-4444-8444-444444444444', note, '潮汐笔记：测试笔记格式兼容性', 22],
    ['55555555-5555-4555-8555-555555555555',calendar,'微光日历：实现周视图组件',21],
  ]) {
    const at = Date.parse(time(day,15));
    write(join(configs[1].root,'sessions','demo','session-'+id,'session.v4.jsonl'),
      lines({type:'session',version:4,id:'session-'+id,cwd,createdAt:at},{type:'session/title',seq:0,time:at,data:{title}}));
  }
  const encode = key => (Array.from(Buffer.from(key), b=>b.toString(2).padStart(8,'0')).join('').match(/.{1,5}/g) ?? [])
    .map(s=>'abcdefghijklmnopqrstuvwxyz234567'[parseInt(s.padEnd(5,'0'),2)]).join('')+'.blob';
  const blob = (key,value) => write(join(configs[2].root,'sand-client-persistence',encode(key)),JSON.stringify({schemaVersion:1,value}));
  blob('sand.client.slice.client-meta.account-slot','demo');
  blob('sand.client.slice.account.demo.transcript.replicas.grok-demo-01',{entries:[{kind:'message',timestampMs:Date.parse(time(20,9))}]});
  return { configs };
}
