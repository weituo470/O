// Development-only real Bot probe. Writes inside .local/qa, never to the
// installed O or Grok profiles. The caller must own the named private test Bot.
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as pause} from 'node:timers/promises';
import {GrokRatingCollector} from '../dist/desktop/main/grok-task-ratings.mjs';
import {TaskSettlementStore} from '../dist/desktop/main/task-settlement.mjs';

const [root,bot,task]=process.argv.slice(2);
if(!root||!isAbsolute(root)||!/^[a-f0-9-]{36}$/i.test(bot??'')||!/^QA-GROK-[a-z0-9-]{1,48}$/i.test(task??'')){
  console.error('Usage: node scripts/verify-grok-rating.mjs <desktop cache root> <test Bot UUID> <QA-GROK-task-id>');
  process.exit(2);
}
const dir=fileURLToPath(new URL('../.local/qa/',import.meta.url));
mkdirSync(dir,{recursive:true});
const probe=mkdtempSync(join(dir,'grok-live-'));
const db=new DatabaseSync(join(probe,'settlement.sqlite'));
const store=new TaskSettlementStore(db);
const collector=new GrokRatingCollector(db,store,()=>[{provider:'grokbot',profile:'live-proof',root}]);
const deadline=Date.now()+10*60_000;
let last='';
try{
  const option=collector.status(true).bots.find(b=>b.id===bot&&b.label==='O 评分测试');
  if(!option)throw Error('指定的私人测试 Bot 未在当前账号的安全范围内。');
  collector.start(bot,option.scope);
  console.log(JSON.stringify({stage:'armed',task,profile:probe,since:collector.status().since}));
  while(Date.now()<deadline){
    await collector.refresh();
    const s=collector.status(), c=store.list().find(c=>c.taskKey===task);
    const view={stage:s.state,card:c?{taskKey:c.taskKey,revision:c.revision,self:c.selfScore,human:c.humanScore,
      effective:c.effectiveScore,origin:c.ratingOrigin??null,status:c.status}:null,unmatched:s.unmatched};
    const json=JSON.stringify(view);
    if(json!==last){last=json;console.log(json);}
    if(c?.revision===1&&c.selfScore===88&&c.humanScore===90&&c.effectiveScore===90&&c.ratingOrigin==='grok-chat'&&c.status==='delivered'){
      writeFileSync(join(probe,'summary.json'),JSON.stringify(view,null,2)+'\n',{flag:'wx'});
      break;
    }
    await pause(2500);
  }
  if(!store.list().some(c=>c.taskKey===task&&c.revision===1&&c.selfScore===88&&c.humanScore===90&&c.ratingOrigin==='grok-chat'))process.exitCode=3;
}catch(e){console.error(e.message);process.exitCode=1;}
finally{collector.pause();collector.stop();db.close();}
