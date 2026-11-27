import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {StewardStore,buildPrompt,prepareBrief} from '../dist/desktop/main/steward.mjs';

test('0.2.10 preferences and per-turn receipts gain independent optional reasoning effort',()=>{
 const folder=mkdtempSync(join(tmpdir(),'all-effort-migrate-')),path=join(folder,'steward.sqlite');
 let st,old;
 try{
  old=new DatabaseSync(path);
  old.exec(`CREATE TABLE steward_model_setting(id INTEGER PRIMARY KEY CHECK(id=1),model TEXT NOT NULL) STRICT;
    INSERT INTO steward_model_setting VALUES(1,'old-version');
    CREATE TABLE steward_message_origin(message_id INTEGER PRIMARY KEY,kind TEXT NOT NULL,requested TEXT,reported TEXT) STRICT;
    INSERT INTO steward_message_origin VALUES(1,'codex','old-version',NULL);
    CREATE TABLE steward_message(id INTEGER PRIMARY KEY AUTOINCREMENT,role TEXT NOT NULL,text TEXT NOT NULL,target TEXT,scope INTEGER NOT NULL DEFAULT 0) STRICT;
    INSERT INTO steward_message(role,text) VALUES('assistant','legacy');`);
  old.close();old=undefined;st=new StewardStore(path);
  assert.equal(st.selectedModel(),'old-version');assert.equal(st.selectedEffort(),null);
  assert.deepEqual(st.messages()[0].origin,{kind:'codex',requested:'old-version'});
  st.setModel(null,'high');assert.equal(st.selectedModel(),null);assert.equal(st.selectedEffort(),'high');
  const brief=prepareBrief({lanes:[]},[],'ping');brief.model='this-model';brief.effort='high';
  assert.doesNotMatch(buildPrompt(brief),/"effort"|this-model/);
  st.append('ping',{reply:'ok',sessionKey:null,effort:'max'},brief,0,{kind:'codex',requested:brief.model,requestedEffort:brief.effort});
  st.setModel('this-model','medium');
  assert.throws(()=>st.setModel('different','unbounded'));
  assert.equal(st.selectedModel(),'this-model');assert.equal(st.selectedEffort(),'medium');
  st.db.close();st=new StewardStore(path);assert.equal(st.selectedEffort(),'medium');
  assert.deepEqual(st.messages().at(-1).origin,{kind:'codex',requested:'this-model',requestedEffort:'high'});
  st.setModel(null,null);assert.equal(st.selectedEffort(),null);
 }finally{old?.close();st?.db.close();rmSync(folder,{recursive:true,force:true});}
});

test('0.2.9 migration: retain history, record transport separately, never backfill an invented model',()=>{
 const folder=mkdtempSync(join(tmpdir(),'all-model-upgrade-')),path=join(folder,'steward.sqlite');
 let old,st;
 try{
  old=new DatabaseSync(path);old.exec("CREATE TABLE steward_message(id INTEGER PRIMARY KEY AUTOINCREMENT,role TEXT NOT NULL,text TEXT NOT NULL,target TEXT,scope INTEGER NOT NULL DEFAULT 0) STRICT; INSERT INTO steward_message(role,text) VALUES('assistant','older answer');");
  old.close();old=undefined;st=new StewardStore(path);assert.equal(st.selectedModel(),null);assert.equal(st.messages()[0].origin,undefined);
  st.setModel('qa-model-1');assert.throws(()=>st.setModel('--config'));assert.equal(st.selectedModel(),'qa-model-1');
  st.localReply('读了多少','只用本机回答');
  const brief=prepareBrief({lanes:[]},[],'hello');brief.model='qa-model-1';
  st.append('hello',{reply:'回答',sessionKey:null,model:'untrusted-echo'},brief,0,{kind:'codex',requested:'qa-model-1'});
  st.append('hi',{reply:'hi',sessionKey:null},brief,0,{kind:'codex',requested:'qa-model-1',reported:'qa-model-1-r2'});
  assert.throws(()=>st.append('failed',{reply:null,sessionKey:null},brief,0,{kind:'codex'}));
  st.db.close();st=new StewardStore(path);assert.equal(st.selectedModel(),'qa-model-1');
  assert.deepEqual(st.messages().filter(x=>x.role==='assistant').map(x=>x.origin),[undefined,{kind:'local'},{kind:'codex',requested:'qa-model-1'},{kind:'codex',requested:'qa-model-1',reported:'qa-model-1-r2'}]);
  assert.ok(st.messages().filter(x=>x.role==='user').every(x=>x.origin===undefined));assert.equal(st.messages().length,7);
  assert.ok(!buildPrompt(brief).includes('qa-model-1'));st.setModel(null);assert.equal(st.selectedModel(),null);
 }finally{old?.close();st?.db.close();rmSync(folder,{recursive:true,force:true});}
});
