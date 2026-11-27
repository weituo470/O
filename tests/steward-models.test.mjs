import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,writeFileSync,linkSync,unlinkSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {projectStewardCatalog,readStewardCatalog,stewardModelArgs} from '../dist/desktop/main/steward-models.mjs';
import {officialStewardArgs,stewardResponseTimeout,decodeStewardEvents,buildPrompt} from '../dist/desktop/main/steward.mjs';
const list=(slug,p=2,more={})=>({slug,priority:p,display_name:slug.toUpperCase(),visibility:'list',...more});
const json=(...rows)=>rows.map(v=>JSON.stringify(v)).join('\n');
test('latest eligible generation only, numeric not lexical; ignore hidden/upgraded/retired, snapshots and aliases',()=>{
 const parsed=projectStewardCatalog({identity:'private',fetched_at:new Date().toISOString(),models:[
   list('gpt-7.10-alpha',2,{model_messages:'private'}),list('gpt-7.10-beta',1),list('gpt-8-hidden',0,{visibility:'hide',is_default:true}),
   list('gpt-7.10-alpha',9),list('--color=never',-9),list('url://invalid',1),list('gpt-7.10-extra',4,{display_name:'\u202eunsafe'}),
   list('gpt-7.9-fast',-2,{is_default:true}),list('gpt-8-retired',1,{deprecated:true}),list('gpt-9-old',1,{upgrade:{model:'gpt-7.10-alpha'}}),
   list('gpt-9-test-2026-01-01',0),list('gpt-7.10-legacy',0),list('unknown',-1,{is_default:true}),
 ]});
 assert.deepEqual(parsed.options.map(m=>[m.id,m.label]),[['gpt-7.10-beta','GPT-7.10-BETA'],['gpt-7.10-alpha','GPT-7.10-ALPHA'],['gpt-7.10-extra','gpt-7.10-extra']]);
 assert.equal(parsed.defaultModel,'gpt-7.10-beta');assert.ok(!JSON.stringify(parsed).includes('private'));
 assert.equal(projectStewardCatalog({models:[list('gpt-7-a',0),list('gpt-7-b',99,{is_default:true})]}).defaultModel,'gpt-7-b');
 assert.equal(projectStewardCatalog({models:[list('hidden',1,{visibility:'hide'})]}).defaultModel,null);
 assert.equal(projectStewardCatalog({models:[list('auto',1,{is_default:true})]}).defaultModel,null);
 assert.match(projectStewardCatalog({models:[list('gpt-19-alpha')],fetched_at:'1970-01-01'}).catalogNote,/日期较早/);
});
test('cache removed, malformed, changed, hard-linked or oversized: no invented fallback or credential/config lookup',()=>{
 const home=mkdtempSync(join(tmpdir(),'all-catalog-')),dir=join(home,'.codex'),file=join(dir,'models_cache.json');
 try{mkdirSync(dir);writeFileSync(join(dir,'config.toml'),'model = "not-a-cache"');
   assert.deepEqual(readStewardCatalog(home).options,[]);
   writeFileSync(file,JSON.stringify({models:[list('gpt-7-first')]}));assert.equal(readStewardCatalog(home).defaultModel,'gpt-7-first');
   writeFileSync(file,JSON.stringify({models:[list('gpt-8-now-second')]}));assert.equal(readStewardCatalog(home).defaultModel,'gpt-8-now-second');
   writeFileSync(file,'{');assert.deepEqual(readStewardCatalog(home).options,[]);
   writeFileSync(file,JSON.stringify({models:[list('gpt-8-untrusted')]}));linkSync(file,join(dir,'other'));assert.deepEqual(readStewardCatalog(home).options,[]);
   unlinkSync(file);writeFileSync(file,Buffer.alloc(4*1024*1024+1));assert.deepEqual(readStewardCatalog(home).options,[]);
   unlinkSync(file);assert.deepEqual(readStewardCatalog(home).options,[]);
 }finally{assert.equal(dirname(home),tmpdir());rmSync(home,{recursive:true,force:true});}
});
test('selected slug is a single actual --model argument while ChatGPT-only auth, isolated config, schema and read-only sandbox remain unchanged',()=>{
 const c=projectStewardCatalog({models:[list('gpt-8-test')]});
 const fixed=officialStewardArgs('schema.json','gpt-8-test',c);
 assert.deepEqual(fixed.slice(fixed.indexOf('--model'),fixed.indexOf('--model')+2),['--model','gpt-8-test']);
 for(const x of ['--ignore-user-config','forced_login_method="chatgpt"','model_provider="openai"','read-only','--ephemeral','--json'])assert.ok(fixed.includes(x));
 for(const selected of ['--config','not-in-list','',false,{}])assert.throws(()=>officialStewardArgs('a',selected,c),/未发送/);
 assert.deepEqual(stewardModelArgs(null,c),[]);assert.ok(!officialStewardArgs('a',undefined,c).includes('--model'));
 assert.doesNotMatch(buildPrompt({model:'test-model',recent:[],question:'Hi',projects:[]}),/test-model/);
});
test('effort belongs to the chosen model: validated options only, explicit override separate from model, default is omitted',()=>{
 const c=projectStewardCatalog({models:[list('gpt-8-fast',1,{supported_reasoning_levels:[{effort:'high'},{effort:'low'},{effort:'low'},{effort:'bad'}],default_reasoning_level:'low'}),
  list('gpt-8-pro',2,{supported_reasoning_levels:[{effort:'ultra'}],default_reasoning_level:'high'}),list('gpt-8-other')]});
 assert.deepEqual(c.options.map(v=>[v.efforts,v.defaultEffort]),[[['low','high'],'low'],[['ultra'],null],[[],null]]);
 const argv=officialStewardArgs('test.json','gpt-8-fast',c,'high');
 const pos=argv.indexOf('model_reasoning_effort="high"');assert.ok(pos>1);assert.equal(argv[pos-1],'-c');
 assert.equal(argv.filter(s=>s.includes('model_reasoning_effort')).length,1);
 assert.ok(!officialStewardArgs('schema','gpt-8-fast',c,null).some(s=>s.includes('model_reasoning_effort')));
 for(const [m,e] of [['gpt-8-fast','ultra'],['gpt-8-other','high'],[null,'low'],['gpt-8-fast',''],['gpt-8-fast','low" -c injected=1'],['gpt-8-fast',{}]])assert.throws(()=>officialStewardArgs('schema',m,c,e),/未发送/);
 assert.doesNotMatch(buildPrompt({model:'gpt-8-fast',effort:'ultra',recent:[],question:'Hello',projects:[]}),/gpt-8-fast|ultra/);
});
test('the bounded response timeout expands only for explicitly requested higher effort',()=>{
 for(const e of [null,undefined,'none','minimal','low','medium'])assert.equal(stewardResponseTimeout(e),60_000);
 assert.equal(stewardResponseTimeout('high'),180_000);
 for(const e of ['xhigh','max','ultra'])assert.equal(stewardResponseTimeout(e),300_000);
});
test('no attribution from assistant text, requested slug, tool output, startup or fabricated quoted events; no normal CLI receipt => no reported model',()=>{
 const answer={reply:'I am a different model',sessionKey:null,model:'another-model'};
 const agent={type:'item.completed',model:'fake',item:{type:'agent_message',text:JSON.stringify(answer)}};
 assert.deepEqual(decodeStewardEvents(json({type:'turn.started',model:'startup'},agent,{type:'turn.completed',usage:{input_tokens:20}})),{answer});
 assert.deepEqual(decodeStewardEvents(json(agent,{type:'turn.completed',model:'model-backend'})),{answer,reported:'model-backend'});
 assert.deepEqual(decodeStewardEvents(json(agent,{type:'turn.completed',model:'not a slug'})),{answer});
 assert.throws(()=>decodeStewardEvents(json({type:'item.completed',item:{type:'command_execution'}},agent)),/未授权工具/);
});
