// Run O's own project resolver, historical reconstruction, ledger and answer projection.
// The two production connections are SQLite read-only. Only the named project's volatile
// scratch data can be modified; the authoritative permission and deletion gates stay live.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {FlowStore} from '../dist/desktop/main/items/flow.mjs';
import {SourceRegistry} from '../dist/desktop/main/sources/permissions.mjs';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {StewardMemory} from '../dist/desktop/main/steward-memory.mjs';
import {StewardLearning} from '../dist/desktop/main/steward-learning.mjs';
import {readOnlyProjectEvidence} from '../dist/desktop/main/steward-search.mjs';
import {registeredSources,addRegistered} from '../dist/desktop/main/steward-project-sources.mjs';
import {buildPortfolio} from '../dist/desktop/main/steward-portfolio.mjs';
import {StewardTimeline,projectTimelineScope} from '../dist/desktop/main/project-timeline-service.mjs';
import {PROVIDER_NAMES,metadataOnly} from '../dist/desktop/shared/desktop.js';
const norm=s=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const version=db=>db.prepare('PRAGMA data_version').get().data_version;
const has=(db,table)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
const insert=(db,table,rows)=>{
 for(const row of rows){
  // Reject unexpected columns on version drift; names come from SQLite, not user input.
  const cols=Object.keys(row);if(cols.some(c=>!/^[a-z_]+$/u.test(c)))throw Error('资料库字段无法核对。');
  db.prepare('INSERT OR REPLACE INTO '+table+'('+cols.join(',')+') VALUES('+cols.map(()=>'?').join(',')+')').run(...cols.map(c=>row[c]));
 }
};

export async function replayProjectEvidence({dataDir,desktop,documents,project,consume,limitMs=120_000}){
 if(typeof project!=='string'||!project.trim()||project.length>90||/[\p{Cc}\p{Cf}]/u.test(project)||typeof consume!=='function')throw Error('请指定要导出的一个已有项目。');
 const dbs=[],ro=file=>{const db=new DatabaseSync(join(dataDir,file),{readOnly:true});dbs.push(db);db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=2000;');return db;};
 let learner;
 try{
  const ws=ro('all.sqlite'),st=ro('steward.sqlite'),vw=version(ws),vs=version(st);
  const unchanged=()=>version(ws)===vw&&version(st)===vs;
  const cfg=new SourceRegistry(ws),sources=()=>unchanged()?cfg.enabled():[];
  const learningOn=()=>st.prepare("SELECT value FROM steward_settings WHERE key='learning-v1'").get()?.value===1;
  const empty={entries:[],readFiles:0,skipped:0,present:false};
  function readRegistry(name){
   if(!unchanged()||!learningOn()||norm(name)!==norm(project))return empty;
   const registry=join(desktop,'dist','projects.json'),meta=registeredSources(registry,[],project);
   const exact=meta.entries.filter(p=>norm(p.name)===norm(project));
   // A shared worktree is not exclusive evidence; don't read that folder's files for this project.
   if(exact.length!==1||meta.entries.filter(p=>p.folderKey===exact[0].folderKey).length!==1)return meta;
   return registeredSources(registry,[desktop,documents],project);
  }
  const registry=readRegistry(project),registryStamp=hash(registry),facts=st.prepare("SELECT kind,project,facet,text,status FROM steward_memory WHERE kind='project' AND status='confirmed' AND project=? COLLATE NOCASE").all(project);
  // The standard O portfolio operates on the already-authorised directory index. No provider transcript
  // is opened to decide between namesakes; neither this map nor unrelated metadata is exported.
  const snap=new FlowStore(ws,sources).snapshot(),portfolio=buildPortfolio(snap,facts,learningOn()?m=>addRegistered(m,registry):undefined);
  if(!portfolio.projects.some(p=>norm(p.name)===norm(project)))throw Error('当前可见项目中没有这个确切名称，未导出。');
  const scope=projectTimelineScope(project,snap,portfolio);if(!scope)throw Error('存在同名项目，不能合成一份回答。');
  // A previously answered but now differently identified namesake must not fall back to fresh unknowns.
  if(has(st,'steward_timeline_answer')&&st.prepare('SELECT DISTINCT project_key FROM steward_timeline_answer WHERE title=? COLLATE NOCASE').all(project).some(r=>r.project_key!==scope.key))
   throw Error('历史卡片与当前项目身份不一致，不能自动合并。');
  const store=new StewardStore(':memory:'),local=store.db;dbs.push(local);
  insert(local,'steward_settings',st.prepare("SELECT key,value FROM steward_settings WHERE key='learning-v1'").all());
  const memory=new StewardMemory(local);
  const options={workspace:ws,local,memory,sources,projectNames:()=>portfolio.projects.map(p=>p.name)};
  if(learningOn())options.historyEvidence=readOnlyProjectEvidence(st);
  learner=new StewardLearning(options);
  if(learningOn()){
   insert(local,'steward_learn_grant',st.prepare('SELECT key,source_key,provider FROM steward_learn_grant').all());
   // Preserve native IDs for quotations. No unanswered requests or generated outputs are upgraded to facts.
   insert(local,'steward_message',st.prepare("SELECT id,role,text,scope FROM steward_message WHERE role='user' AND instr(lower(text),?)>0").all(norm(project)));
  }
  const service=new StewardTimeline(local,ws,sources,()=>learner,readRegistry,{readonlyWorkspace:true});
  // All unrevoked AND revoked records participate: copying only visible heads would resurrect old conclusions.
  if(has(st,'project_timeline_claim')){
   insert(local,'project_timeline_claim',st.prepare('SELECT * FROM project_timeline_claim WHERE project_key=?').all(scope.key));
   insert(local,'project_timeline_veto',st.prepare('SELECT key FROM project_timeline_veto WHERE key IN (SELECT origin_key FROM project_timeline_claim WHERE project_key=? UNION SELECT fact_key FROM project_timeline_claim WHERE project_key=?)').all(scope.key,scope.key));
   insert(local,'project_timeline_boundary',st.prepare('SELECT * FROM project_timeline_boundary WHERE project_key=?').all(scope.key));
  }
  if(has(st,'timeline_registry_grant')){
   insert(local,'timeline_registry_grant',st.prepare('SELECT * FROM timeline_registry_grant WHERE id=1').all());
   insert(local,'timeline_registry_locator',st.prepare('SELECT * FROM timeline_registry_locator WHERE title=? COLLATE NOCASE').all(project));
  }
  const start=Date.now();let coverage,scanned=0;
  do{
   if(!unchanged())throw Error('只读核验期间本机数据变动，未导出旧回答。');
   coverage=await service.refresh(scope,16);scanned+=coverage.scanned;
  }while(coverage.pending>0&&coverage.scanned>0&&Date.now()-start<limitMs);
  const viewNow=()=>service.view(scope.key,scope.name),view=viewNow(),digest=hash(view);
  const validate=()=>unchanged()&&registryStamp===hash(readRegistry(project))&&hash(viewNow())===digest;
  if(!validate())throw Error('出图前证据或权限已变更，未导出。');
  const configured=sources(),active=learner.status().permitted;
  const report={productionWrites:0,scope:'单项目、本机只读；未操作原窗口',project:scope.name,
   registryMatches:registry.entries.filter(p=>norm(p.name)===norm(project)).length,
   grantedBodies:configured.filter(s=>active.includes(s.provider)).map(s=>PROVIDER_NAMES[s.provider]),
   withoutBodyGrant:configured.filter(s=>!metadataOnly(s.provider)&&!active.includes(s.provider)).map(s=>PROVIDER_NAMES[s.provider]),
   directoryOnly:configured.filter(s=>metadataOnly(s.provider)).map(s=>PROVIDER_NAMES[s.provider]),
   history:{eligible:coverage.eligible,complete:coverage.complete,partial:coverage.partial,pending:coverage.pending,scanned},
   previousOwners:view.previousOwners.length,currentOwner:Number(!!view.owner),progress:Number(!!view.progress),candidates:view.candidates.length,conflicts:view.conflicts.length,undated:view.undated?.length??0};
  return await consume({view,report,validate});
 }finally{learner?.stop();for(const db of dbs.reverse())db.close();}
}
