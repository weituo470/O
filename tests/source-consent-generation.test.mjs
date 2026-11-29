import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {StewardMemory} from '../dist/desktop/main/steward-memory.mjs';
import {StewardLearning} from '../dist/desktop/main/steward-learning.mjs';
import {SourceRegistry} from '../dist/desktop/main/sources/permissions.mjs';

function scene(t){
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'o-consent-gen-')),folder=join(dir,'source');
 mkdirSync(folder);
 let w,l,reg,e,read=async()=>({texts:['我偏好优先审核'],done:true,cursor:''}),calls=0;
 const ctl={quiesce:async()=>{},replaceSources(){},refresh:async()=>true};
 function start(){
  w=openWorkspace(join(dir,'workspace.db'));l=new StewardStore(join(dir,'learning.db')).db;
  reg=new SourceRegistry(w);e=new StewardLearning({workspace:w,local:l,memory:new StewardMemory(l),sources:()=>reg.enabled(),
   projectNames:()=>[],prepare:async()=>({provider:'codex'}),read:async(...args)=>{calls++;return read(...args);}});
 }
 function stop(){e.stop();w.close();l.close();}
 function run(op,extra={}){return reg.execute({provider:'codex',op,...extra},ctl,async()=>folder);}
 async function connect(){
  const {draft}=await run('pick');await run('enable',{token:draft.token});
  return reg.enabled()[0].profile;
 }
 function seed(profile){
  w.prepare('INSERT INTO index_source VALUES(?,?,?,?,?,?,?,?,?)').run('codex',profile,'main','ready','local-log-files',5,'{}','[]',1);
  w.prepare('INSERT INTO session_directory(origin,profile,native_id,configured_profile,updated_at,visibility,last_seen) VALUES(?,?,?,?,?,?,?)')
   .run('codex','main','item',profile,'2026-01-01','local-log',5);
 }
 start();t.after(()=>{
  stop();
  for(const f of ['workspace.db','learning.db'])for(const end of ['','-wal','-shm','-journal'])rmSync(join(dir,f+end),{force:true});
  rmdirSync(folder);rmdirSync(dir);
 });
 return {get w(){return w},get l(){return l},get e(){return e},get calls(){return calls},folder,run,connect,seed,
  restart(){stop();start()},setReader(fn){read=fn}};
}
test('disable commits durable revocation before learner cleanup; reconnect keeps index profile but requires a new body grant',async t=>{
 const s=scene(t),profile=await s.connect();s.seed(profile);s.e.enable(true);
 assert.deepEqual(s.e.status().permitted,['codex']);
 await s.run('disable');
 s.restart(); // no learner tick at all between disable and process exit
 assert.equal(await s.connect(),profile);
 assert.deepEqual(s.e.status().permitted,[]);
 await s.e.runOnce();assert.equal(s.calls,0);
 s.e.enable(true);await s.e.runOnce();assert.equal(s.calls,1);
});
test('disable and reconnect same source before an in-flight read resolves rejects its result and never persists evidence',async t=>{
 const s=scene(t),profile=await s.connect();s.seed(profile);s.e.enable(true);
 let release,entered;const seen=new Promise(r=>entered=r),blocked=new Promise(r=>release=r);
 s.setReader(async(_i,_s,_cursor,check)=>{entered();await blocked;assert.equal(check(),false);return {texts:['我偏好优先审核'],done:true,cursor:''};});
 const working=s.e.runOnce(1);await seen;await s.run('disable');assert.equal(await s.connect(),profile);
 release();await working;
 assert.equal(s.l.prepare('SELECT COUNT(*) n FROM steward_memory').get().n,0);
 assert.deepEqual(s.e.searchEvidence('本机查：优先审核'),[]);assert.deepEqual(s.e.status().permitted,[]);
});
test('legacy grant without a revocation generation cannot authorize body learning after upgrade',async t=>{
 const s=scene(t),profile=await s.connect();s.seed(profile);
 const hash=(...x)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
 const old=hash('codex',profile,process.platform==='win32'?s.folder.toLowerCase():s.folder);
 s.l.prepare('INSERT INTO steward_learn_grant VALUES(?,?,?)').run(hash(old,'main'),old,'codex');
 s.l.prepare("INSERT OR REPLACE INTO steward_settings VALUES('learning-v1',1)").run();s.restart();
 assert.equal(s.e.status().enabled,true);assert.deepEqual(s.e.status().permitted,[]);
 await s.e.runOnce();assert.equal(s.calls,0);
 s.e.enable(true);await s.e.runOnce();assert.equal(s.calls,1);
});
