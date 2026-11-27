// Local operator convenience: explicit per-device enrollment. No desktop automation, agent chats or model calls.
// Launch ONLY with the installed ALL.exe as the Node runtime, using an explicit action.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
if(process.platform!=='win32'||path.basename(process.execPath).toLowerCase()!=='all.exe'||process.env.ELECTRON_RUN_AS_NODE!=='1')throw Error('Use the installed Windows ALL runtime.');
const selection=process.argv[2];if(!['--claude-and-grok','--status'].includes(selection)||process.argv.length!==3)throw Error('Choose --claude-and-grok or --status.');
const install=path.dirname(process.execPath),app=path.join(install,'resources','app'),main=path.join(app,'dist','desktop','main');
if(!fs.existsSync(path.join(install,'all-release.json'))||JSON.parse(fs.readFileSync(path.join(app,'package.json'))).name!=='all-desktop')throw Error('Not a managed ALL release.');
const mod=f=>import(pathToFileURL(path.join(main,f+'.mjs')).href);
const {SettlementInbox}=await mod('settlement-inbox'),{TaskSettlementStore}=await mod('task-settlement');
const {ClaudeSettlementConnector,connectorConfig,deliveryRule}=await mod('settlement-connector'),{safeDirs,snapshot}=await mod('task-policy');
const data=process.env.ALL_DATA_DIR||path.join(process.env.APPDATA,'ALL'),dbPath=path.join(data,'settlement.sqlite');
if(!safeDirs(data)||!fs.existsSync(path.join(data,'all.sqlite')))throw Error('No existing ALL workspace. Open ALL first.');
if(selection==='--status'&&!fs.existsSync(dbPath)){console.log('No enrollment yet.');process.exit(0);}
for(const p of [dbPath,dbPath+'-shm',dbPath+'-wal']){if(fs.existsSync(p)){const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw Error('Unsafe receipt DB path');}}
const db=new DatabaseSync(dbPath);db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL');
const boxes=new SettlementInbox(db,new TaskSettlementStore(db),path.join(data,'settlement-inboxes')),cc=new ClaudeSettlementConnector(db);
try{
  if(selection==='--claude-and-grok'){
    for(const name of ['claude','grokbot'])boxes.setEnabled(name,true);
    const box=boxes.status().find(b=>b.provider==='claude');cc.set(true,box.path);
  }
  const rows=boxes.status().filter(b=>['claude','grokbot'].includes(b.provider)),c=rows.find(b=>b.provider==='claude'),g=rows.find(b=>b.provider==='grokbot');
  let tools=[],grokRuleFile=null;
  if(selection==='--claude-and-grok'){
    // Descriptor discovery only; do not submit synthetic cards into the user's real ledger.
    const cfg=connectorConfig(c.path).mcpServers['all-task-settlement'];
    const input=[{id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'ALL local verifier',version:'1'}}},{method:'notifications/initialized'},{id:2,method:'tools/list'}].map(v=>JSON.stringify({jsonrpc:'2.0',...v})).join('\n')+'\n';
    const out=spawnSync(cfg.command,cfg.args,{env:{...process.env,...cfg.env},shell:false,windowsHide:true,timeout:10000,input,encoding:'utf8'});
    if(out.status!==0)throw Error('Claude descriptor could not start.');
    const reply=out.stdout.trim().split('\n').map(l=>JSON.parse(l)).find(x=>x.id===2);
    tools=reply?.result?.tools?.map(t=>t.name)??[];if(tools.length!==1||tools[0]!=='submit_task_card')throw Error('Unexpected connector descriptor.');
    const handoff=path.join(data,'settlement-setup');safeDirs(handoff,true);
    // Create exclusively; never overwrite a user's edits or replace a linked file.
    const expected=deliveryRule('grokbot',g.path)+'\r\n';
    const base=path.join(handoff,'Grok-Bot-'+path.basename(g.path)+'-'+path.basename(install));
    grokRuleFile=base+'.txt';let old=snapshot(grokRuleFile);
    if(old&&!old.buf.equals(Buffer.from(expected))){grokRuleFile=base+'-'+Date.now()+'.txt';old=null;}
    if(!old)fs.writeFileSync(grokRuleFile,expected,{encoding:'utf8',flag:'wx',mode:0o600});
  }
  console.log(JSON.stringify({sources:rows,claude:cc.status(c.enabled?c.path:undefined),tools,grokRuleFile},null,2));
}finally{boxes.close();db.close();}
