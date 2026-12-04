import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {StewardStore} from '../dist/desktop/main/steward.mjs';
test('topic receipts stay local; a revoked grant cannot reopen or redisplay saved titles, even after restart',()=>{
  const home=mkdtempSync(join(tmpdir(),'o-topic-history-')),path=join(home,'chat.sqlite');
  const ref={provider:'antigravity',profile:'fixture',nativeId:'original'},links=[{title:'Synthetic matching design',ref}];
  let generation='original-grant',valid=true;
  const permit=(stamp,targets)=>generation===stamp&&valid&&targets.length===1&&targets[0].ref.nativeId===ref.nativeId;
  let st=new StewardStore(path,permit);
  try{
    st.localReply('find my topic','synthetic answer about the matching title',links,generation);
    const answer=st.messages().at(-1);assert.deepEqual(answer.suggestion,{provider:ref.provider,title:links[0].title});
    assert.deepEqual(st.target(answer.id),ref);assert.deepEqual(st.messages(0),[]);
    valid=false;assert.equal(st.target(answer.id),null);assert.equal(st.messages().at(-1).suggestion,undefined);
    valid=true;generation='new-grant';st.db.close();st=new StewardStore(path,permit);
    assert.equal(st.target(answer.id),null);assert.doesNotMatch(st.messages().at(-1).text,/synthetic answer/);
    st.localReply('new query','newly authorized answer',links,generation);assert.deepEqual(st.target(st.messages().at(-1).id),ref);
  }finally{st.db.close();rmSync(home,{recursive:true,force:true});}
});
