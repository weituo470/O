/** Opt-in installer companion, never run by app startup/build/install. No daemon, process/window control or network.
 * Run with a pre-existing local O DB, OS-resolved Desktop path, explicit --enable-current and deployed app root. */
import {join,isAbsolute,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {lstatSync,realpathSync} from 'node:fs';
const [consent,data,desktop,installed]=process.argv.slice(2);
if(!['--enable-current','--resume-enabled'].includes(consent)||[data,desktop,installed].some(x=>!x||!isAbsolute(x)))throw Error('Explicit paths and source consent required.');
const path=join(data,'all.sqlite'),s=lstatSync(path);
if(!s.isFile()||s.nlink!==1||resolve(realpathSync(path)).toLowerCase()!==resolve(path).toLowerCase())throw Error('Existing local O workspace required.');
const root=join(installed,'dist','desktop','main');
const {openWorkspace}=await import(pathToFileURL(join(root,'db','workspace.mjs')).href);
const {SourceRegistry}=await import(pathToFileURL(join(root,'sources','permissions.mjs')).href);
const {OpenLoopService}=await import(pathToFileURL(join(root,'open-loop-service.mjs')).href);
const db=openWorkspace(path), registry=new SourceRegistry(db),loops=new OpenLoopService({db,desktop,sources:()=>registry.enabled()});
function stats(s){return {enabled:s.enabled,candidates:s.total,verify:s.rows.filter(x=>x.kind==='verify').length,stalled:s.rows.filter(x=>x.kind==='stalled').length,coverage:s.sources,folder:s.folder,notice:s.message};}
try{
  let st=consent==='--enable-current'?loops.enable():loops.status();
  if(!st.enabled)throw Error('Monitoring not enabled; existing decision preserved.');
  console.log(JSON.stringify({step:consent==='--enable-current'?'enabled':'resumed',...stats(st)}));
  // One installation-time pass; normal ongoing scans belong to O. Bound time and never print transcripts or titles.
  const until=Date.now()+180000;
  for(let pass=0;pass<180&&Date.now()<until;pass++){
    if(pass>0&&!st.sources.some(s=>s.authorized&&s.pending>0))break;
    await loops.tick(48);st=loops.status();
    if(pass%12===0)console.log(JSON.stringify({step:'progress',candidates:st.total,pending:st.sources.reduce((n,x)=>n+x.pending,0)}));
  }
  console.log(JSON.stringify({step:'finished',...stats(loops.status())}));
}finally{loops.stop();db.close();}
