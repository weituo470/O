// Watches only the current real Codex conversation, never the installed O DB.
// Resume uses the original authorization boundary, not a replay of old history.
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {isAbsolute,join,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as pause} from 'node:timers/promises';
import {CodexRatingCollector,isCodexRatingThread} from '../dist/desktop/main/codex-task-ratings.mjs';
import {TaskSettlementStore} from '../dist/desktop/main/task-settlement.mjs';

const [root,task,mode,prior]=process.argv.slice(2), thread=process.env.CODEX_THREAD_ID;
if(!root||!isAbsolute(root)||!isCodexRatingThread(thread)||!/^QA-CODEX-[a-z0-9-]{1,48}$/i.test(task??'')||
  (mode&&(mode!=='--resume'||typeof prior!=='string'))){
  console.error('Usage in the real Codex session: node scripts/verify-codex-rating.mjs <codex sources root> <QA-CODEX-task-id> [--resume <isolation directory>]');
  process.exit(2);
}
const base=fileURLToPath(new URL('../.local/qa/',import.meta.url));mkdirSync(base,{recursive:true});
const home=realpathSync(base), dir=mode?realpathSync(prior):mkdtempSync(join(home,'codex-rating-live-'));
const rel=relative(home,dir);
if(!/^codex-rating-live-[a-z0-9]+$/i.test(rel)||rel.includes(sep)||isAbsolute(rel))throw Error('Not a dedicated workspace proof directory');
const manifest=join(dir,'scope.json');
const scope={thread,task,root:realpathSync(root)};
if(mode){
  const expected=JSON.parse(readFileSync(manifest,'utf8'));
  if(JSON.stringify(expected)!==JSON.stringify(scope))throw Error('Resume scope changed');
}else writeFileSync(manifest,JSON.stringify(scope),{flag:'wx'});
const db=new DatabaseSync(join(dir,'settlement.sqlite'));
const store=new TaskSettlementStore(db);
const c=new CodexRatingCollector(db,store,id=>id===thread?{source:{provider:'codex',profile:'live-proof',root:scope.root},
  nativeId:thread,updatedAt:new Date().toISOString()}:null,()=>true);
let last='';
try{
  if(!mode)await c.start(thread);
  else if(!c.status().enabled)throw Error('No previous consent to resume');
  console.log(JSON.stringify({stage:'armed',task,dir,since:c.status().since}));
  const until=Date.now()+20*60_000;
  while(Date.now()<until){
    await c.refresh();
    const s=c.status(),card=store.list().find(x=>x.taskKey===task);
    const result={stage:s.state,unmatched:s.unmatched,card:card?{taskKey:card.taskKey,revision:card.revision,self:card.selfScore,
      human:card.humanScore,effective:card.effectiveScore,origin:card.ratingOrigin??null,status:card.status}:null};
    const json=JSON.stringify(result);
    if(last!==json){last=json;console.log(json);}
    if(card?.revision===1&&card.selfScore===88&&card.humanScore===90&&card.effectiveScore===90&&
      card.ratingOrigin==='codex-chat'&&card.status==='delivered'){
      writeFileSync(join(dir,'summary.json'),JSON.stringify(result,null,2)+'\n');
      c.pause();process.exitCode=0;break;
    }
    if(s.state==='unsupported'||s.state==='scope-changed'){process.exitCode=3;break;}
    process.exitCode=3;await pause(1500);
  }
}catch(e){console.error(e.message);process.exitCode=1;}
finally{c.stop();db.close();}
