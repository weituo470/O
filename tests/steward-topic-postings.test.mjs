import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {StewardMemory} from '../dist/desktop/main/steward-memory.mjs';
import {StewardLearning} from '../dist/desktop/main/steward-learning.mjs';
import {readTopicPostings} from '../dist/desktop/main/steward-topic-postings.mjs';
test('cross-tool postings: only a current authorized user turn, never a later lookup, archived, withdrawn or changed session; SQL read-only',async t=>{
 const w=openWorkspace(':memory:'),l=new StewardStore(':memory:').db,mem=new StewardMemory(l),src={provider:'dsh',profile:'active',root:join(tmpdir(),'fake-dsh')};
 const bodies={a:'我做完了青芒小站的图标。',b:'找出关于 青芒小站 的会话',c:'我在另一个青芒小站分支工作。',d:'我用青芒小站整理稿件。'};
 w.prepare("INSERT INTO index_source VALUES('dsh','active','active','ready','local-log-files',99,'{}','[]',1)").run();
 for(const id of Object.keys(bodies))w.prepare("INSERT INTO session_directory(origin,profile,native_id,configured_profile,title,updated_at,archived,visibility,last_seen) VALUES('dsh','active',?,'active','不相关','v1',0,'local-log',99)").run(id);
 const e=new StewardLearning({workspace:w,local:l,memory:mem,sources:()=>[src],projectNames:()=>[],prepare:async()=>({}),read:async(_i,j)=>({texts:[bodies[j.nativeId]],cursor:'',done:true})});
 t.after(()=>{e.stop();l.close();w.close();});
 const get=()=>readTopicPostings(w,l,[src],'青芒小站');
 assert.deepEqual(get().providers,[]);e.enable(true);while(await e.runOnce(30)){}
 w.prepare("UPDATE session_directory SET archived=1 WHERE native_id='c'").run();
 w.prepare("UPDATE session_directory SET updated_at='changed' WHERE native_id='d'").run();
 w.exec('PRAGMA query_only=ON');l.exec('PRAGMA query_only=ON');const out=get();assert.deepEqual(out.providers,['dsh']);assert.deepEqual(out.refs.map(r=>r.nativeId),['a']);assert.deepEqual(out.weakRefs,[]);
 l.exec('PRAGMA query_only=OFF');l.exec('INSERT OR IGNORE INTO evidence_withdrawn_turn SELECT job,stamp FROM evidence_turn');assert.deepEqual(get().refs,[]);
 e.enable(false);assert.deepEqual(get().providers,[]);
});
