/** Explicit owner-authorized single-machine intake. No cloud, no transcript output. */
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';import {join,isAbsolute} from 'node:path';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
import {StewardMemory} from '../dist/desktop/main/steward-memory.mjs';
import {StewardLearning} from '../dist/desktop/main/steward-learning.mjs';
import {FlowStore} from '../dist/desktop/main/items/flow.mjs';
import {buildPortfolio} from '../dist/desktop/main/steward-portfolio.mjs';
import {registeredSources,addRegistered} from '../dist/desktop/main/steward-project-sources.mjs';
const [flag,data,desktop,docs]=process.argv.slice(2);
if(flag!=='--owner-approved'||!data||!desktop||!docs||![data,desktop,docs].every(isAbsolute)||!['steward.sqlite','all.sqlite'].every(f=>existsSync(join(data,f))))throw Error('Explicit consent and existing absolute app paths required.');
const db=new DatabaseSync(join(data,'all.sqlite'),{readOnly:true}),st=new StewardStore(join(data,'steward.sqlite'));
const src=()=>db.prepare('SELECT provider,profile,root FROM approved_source WHERE enabled=1').all();
const mem=new StewardMemory(st.db),flow=new FlowStore(db,src);
const registry=registeredSources(join(desktop,'dist','projects.json'),[desktop,docs]);
const learner=new StewardLearning({local:st.db,workspace:db,memory:mem,sources:src,projectNames:()=>buildPortfolio(flow.snapshot(),mem.facts(),m=>addRegistered(m,registry)).projects.map(p=>p.name)});
try{
 learner.enable(true);let last=0;
 do{if(st.db.prepare("select value from steward_settings where key='learning-v1'").get()?.value!==1)break;
 const more=await learner.runOnce(256);const s=learner.status();
 if(!more||Date.now()-last>15000){last=Date.now();console.log(JSON.stringify({remaining:s.unread,done:s.done,partial:s.partial,failed:s.failed,statements:s.statements,candidates:s.candidates}));}
 if(!more)break;
 }while(true);
 console.log(JSON.stringify({final:learner.status(),registry:{projects:registry.entries.length,docs:registry.readFiles,skipped:registry.skipped}}));
}finally{learner.stop();st.db.close();db.close();}
