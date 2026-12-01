/** Internal Windows bridge worker. Only runs while the PS owner supplies its stdin lease.
 * Reads existing approved sources / open-loop grants. No indexing, discovery, cloud, or startup registration.
 */
import {DatabaseSync} from 'node:sqlite';
import {realpathSync,lstatSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const HEART='o:open-loops-live:heartbeat';
let buffer='',leased=false,stopped=false,busy=false,timer,service,db;
function close(code=0){
  stopped=true;if(code)process.exitCode=code;clearInterval(timer);service?.stop();
  if(!busy&&db){try{db.close();}catch{}db=null;}
  process.stdin.pause();process.stdin.unref?.();
}
function local(path,dir){
  if(typeof path!=='string'||!isAbsolute(path)||!(/^[A-Z]:[\\/]/iu).test(path))throw Error();
  const name=resolve(path),stats=lstatSync(name);
  if((dir?!stats.isDirectory():!stats.isFile())||stats.isSymbolicLink()||realpathSync.native(name).toLowerCase()!==name.toLowerCase())throw Error();
  return name;
}
async function begin(cfg){
  if(process.platform!=='win32'||cfg?.v!==1||process.stdin.isTTY||stopped)throw Error();
  const app=local(cfg.appRoot,true),desk=local(cfg.desktopDir,true),data=local(cfg.dataDir,true);
  const mod=n=>pathToFileURL(local(join(app,'dist','desktop','main',n),false)).href;
  const [{OpenLoopService},{SourceRegistry}]=await Promise.all([import(mod('open-loop-service.mjs')),import(mod('sources/permissions.mjs'))]);
  if(stopped)return;
  // Never openWorkspace() here: the existing desktop owns schema migration.
  const file=local(join(data,'all.sqlite'),false);
  db=new DatabaseSync(pathToFileURL(file).href+'?mode=rw');
  db.exec('PRAGMA busy_timeout=2000; PRAGMA foreign_keys=ON;');
  const enabled=db.prepare("SELECT 1 AS ok FROM workspace_meta WHERE key='open-loops:v1:enabled' AND value='1'");
  if(!enabled.get()||!db.prepare('SELECT 1 FROM o_loop_grant LIMIT 1').get()){close();return;}
  const registry=new SourceRegistry(db);
  service=new OpenLoopService({db,desktop:desk,sources:()=>registry.enabled().filter(s=>s.provider==='codex'||s.provider==='dsh')});
  const heart=db.prepare('INSERT OR REPLACE INTO workspace_meta(key,value) VALUES(?,?)');
  const tick=async()=>{
    if(stopped||busy)return;busy=true;
    try{
      if(!enabled.get()){close();return;}
      await service.tick(8);
      if(!stopped&&enabled.get())heart.run(HEART,new Date().toISOString());
    }catch{/* Local locking or transient reads: next interval retries; do not log content. */}
    finally{busy=false;if(stopped)close();}
  };
  timer=setInterval(()=>void tick(),6500);await tick();
}
process.stdin.setEncoding('utf8');
process.stdin.on('end',()=>close()).on('error',()=>close(1));
process.stdin.on('data',chunk=>{
  if(stopped)return;
  if(leased||buffer.length+chunk.length>32_768){close(1);return;}
  buffer+=chunk;const i=buffer.indexOf('\n');if(i<0)return;
  if(buffer.slice(i+1).trim()){close(1);return;}
  leased=true;
  try{const cfg=JSON.parse(buffer.slice(0,i));buffer='';void begin(cfg).catch(()=>close(1));}catch{close(1);}
});
process.stdin.resume();
