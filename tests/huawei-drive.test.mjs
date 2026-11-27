import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync, mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {DatabaseSync} from 'node:sqlite';
const cli=fileURLToPath(new URL('../scripts/huawei-drive.mjs',import.meta.url));
function setup(t){
  const root=mkdtempSync(join(tmpdir(),'all-huawei-qa-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const local=join(root,'local'),data=join(root,'fake-source');
  mkdirSync(data);
  const env={...process.env,LOCALAPPDATA:local,APPDATA:join(root,'roaming'),ALL_DATA_DIR:data};
  function raw(...args){return spawnSync(process.execPath,[cli,...args],{env,encoding:'utf8'});}
  function ok(...args){const r=raw(...args);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);}
  return {root,local,data,raw,ok};
}
test('probe can be retrieved and restored independently; local source is not used',t=>{
  const {root,data,raw,ok}=setup(t);
  const p=ok('probe'); assert.equal(p.state,'local-roundtrip-ok');
  assert.deepEqual(readdirSync(data),[]);
  assert.notEqual(raw('verify',p.file).status,0);
  const downloaded=join(root,'downloaded-copy.allbak'); copyFileSync(p.file,downloaded);
  assert.equal(ok('verify',downloaded,basename(p.file)).sha256,p.sha256);
  const {restored}=ok('restore',p.file); const db=new DatabaseSync(restored,{readOnly:true});
  try{assert.equal(db.prepare("SELECT value FROM workspace_meta WHERE key='backup-probe'").get().value,'synthetic:'+basename(p.file));}finally{db.close();}
});
test('only encrypted snapshot is staged; real provider credentials not involved',t=>{
  const {root,local,data,raw,ok}=setup(t);
  const sync=join(root,'fake-sync');mkdirSync(sync);
  const db=openWorkspace(join(data,'all.sqlite'));
  try{
    db.prepare("INSERT INTO workspace_meta VALUES('qa','committed-with-wal-open')").run();
    db.prepare("INSERT INTO work_item(id,name,search_name,intent,confirmed_progress,updated_at) VALUES(?,?,?,?,?,?)").run('qa','Synthetic Alpha','synthetic alpha','','marker',123);
    const p=ok('backup','--sync-dir',sync);
    assert.equal(p.state,'staged-not-cloud-verified');
    assert.deepEqual(readdirSync(join(sync,'ALL-Backups')),[basename(p.file)]);
    assert.equal(readFileSync(p.staged).includes(Buffer.from('committed-with-wal-open')),false);
    assert.deepEqual(ok('list').files,[basename(p.file)]);
    assert.deepEqual(ok('lookup',p.staged,'aLPHa').projects,[{name:'Synthetic Alpha',confirmed_progress:'marker'}]);
    assert.deepEqual(readdirSync(join(local,'ALL-Backup','checks')),[]);
    const db2=new DatabaseSync(ok('restore',p.staged).restored,{readOnly:true});
    try{assert.equal(db2.prepare("SELECT value FROM workspace_meta WHERE key='qa'").get().value,'committed-with-wal-open');}finally{db2.close();}
    assert.notEqual(raw('backup','--sync-dir',join(local,'ALL-Backup')).status,0);
  }finally{db.close();}
});
