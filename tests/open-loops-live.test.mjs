import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {openWorkspace} from '../dist/desktop/main/db/workspace.mjs';
import {OpenLoopService} from '../dist/desktop/main/open-loop-service.mjs';
const repo=realpathSync(fileURLToPath(new URL('..',import.meta.url)));
const ps=(code)=>execFileSync('pwsh.exe',['-NoProfile','-Command',code],{windowsHide:true,encoding:'utf8',timeout:12000}).trim();
const HEART='o:open-loops-live:heartbeat';
const spawnHidden=(exe,args)=>{const c=spawn(exe,args,{windowsHide:true,stdio:['pipe','ignore','pipe']});let err='';c.stderr.on('data',b=>{err+=b;});c.done=new Promise((r,j)=>{c.once('error',j);c.once('exit',code=>r({code,err}));});return c;};
const until=async(f,ms=17000)=>{const end=Date.now()+ms;while(Date.now()<end){const v=f();if(v)return v;await sleep(120);}throw Error('timed out waiting for local synthetic bridge');};
test('Windows lease uses exact owner identity and one watcher; real built service ticks; owner exit and guardian loss stop worker',
  {skip:process.platform!=='win32',timeout:65000},async t=>{
    const base=realpathSync(mkdtempSync(join(realpathSync(tmpdir()),'o bridge fixture-'))),desk=join(base,'desktop'),cfg=join(base,'codex');
    mkdirSync(join(desk,'未完成'),{recursive:true});mkdirSync(cfg);
    const db=openWorkspace(join(base,'all.sqlite')),source={provider:'codex',profile:'test',root:cfg};
    db.prepare('INSERT INTO approved_source(provider,root_key,root,profile,enabled) VALUES(?,?,?,?,1)').run('codex',cfg.toLowerCase(),cfg,'test');
    db.prepare("INSERT INTO index_source(provider,configured_profile,active_profile,status,scope,last_scan,files,issues,enabled) VALUES('codex','test','test','ready','local-log-files',1,'{}','[]',1)").run();
    const sid='00000000-0000-7000-8000-000000000101',iso='2026-01-02T10:00:00Z';
    db.prepare("INSERT INTO session_directory(origin,configured_profile,profile,native_id,title,updated_at,archived,last_seen,visibility) VALUES('codex','test','test',?,'Synthetic task',?,0,1,'local-log')").run(sid,iso);
    const file=join(cfg,'sessions','2026','01','02','rollout-2026-01-02T10-00-00-'+sid+'.jsonl');mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,[{type:'session_meta',payload:{id:sid,source:'cli'}},
      {type:'event_msg',timestamp:iso,payload:{type:'user_message',message:'帮我修复导出按钮'}},
      {type:'event_msg',timestamp:iso,payload:{type:'task_complete',last_agent_message:'已修复导出按钮的错误。请在桌面验证结果。'}}].map(x=>JSON.stringify(x)).join('\n')+'\n');
    const svc=new OpenLoopService({db,desktop:desk,sources:()=>[source]}),kids=[];
    const owner=()=>{const c=spawnHidden(process.execPath,['-e','process.stdin.resume();process.stdin.on("end",()=>process.exit())']);kids.push(c);return c;};
    const exe=realpathSync.native(process.execPath),memo=new Map();
    const ticks=c=>{if(!memo.has(c.pid))memo.set(c.pid,ps('[Diagnostics.Process]::GetProcessById('+c.pid+').StartTime.ToUniversalTime().Ticks.ToString()'));return memo.get(c.pid);};
    const bridge=(c,override={})=>{
      const args={OwnerPid:c.pid,OwnerStartTicks:ticks(c),OwnerExe:exe,DataDir:base,DesktopDir:desk,AppRoot:repo,...override};
      const b=spawnHidden('pwsh.exe',['-NoProfile','-File',join(repo,'scripts','open-loops-live.ps1'),...Object.entries(args).flatMap(([k,v])=>['-'+k,String(v)])]);kids.push(b);return b;
    };
    t.after(async()=>{for(const c of kids)if(c.exitCode===null&&c.signalCode===null)c.kill();await Promise.allSettled(kids.map(c=>c.done));svc.stop();db.close();rmSync(base,{recursive:true,force:true});});
    const heart=()=>db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(HEART)?.value;
    const grants=()=>db.prepare('SELECT count(*) AS n FROM o_loop_grant').get().n;
    let o=owner();
    assert.equal((await bridge(o,{OwnerStartTicks:'1'}).done).code,2);
    assert.equal((await bridge(o,{OwnerExe:join(base,'unrelated.exe')}).done).code,2);
    assert.equal((await bridge(o).done).code,0);assert.equal(heart(),undefined);assert.equal(grants(),0,'did not enable it');
    svc.enable();assert.equal(grants(),1);
    const b=bridge(o),first=await until(heart);assert.equal(db.prepare('SELECT count(*) AS n FROM o_loop_entry').get().n,1);
    assert.equal((await bridge(o).done).code,3);await until(()=>heart()!==first);
    o.stdin.end();assert.deepEqual(await b.done,{code:0,err:''});assert.equal(grants(),1);
    o=owner();const last=heart(),other=bridge(o);await until(()=>heart()!==last);
    const worker=Number(ps('(Get-CimInstance Win32_Process -Filter "ParentProcessId='+other.pid+'" | Where-Object Name -eq node.exe | Select-Object -First 1).ProcessId'));
    assert.ok(worker>0);other.kill();await other.done;
    await until(()=>{try{process.kill(worker,0);return false;}catch(e){return e.code==='ESRCH';}},8000);
    assert.ok(!o.killed);assert.equal(grants(),1);
  });
