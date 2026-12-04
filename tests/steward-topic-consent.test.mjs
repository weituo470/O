import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {TopicMetadataConsent} from '../dist/desktop/main/steward-topic-consent.mjs';
import {sourceConsentGenerationKey} from '../dist/desktop/main/sources/permissions.mjs';

test('topic metadata requires its own approval and remembered grants bind to source, generation and revocation',()=>{
  const db=new DatabaseSync(':memory:');try{
    db.exec('CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
    let sources=[{provider:'antigravity',profile:'main',root:'isolated-test'}];const access=()=>new TopicMetadataConsent(db,()=>sources);
    const initial=access().stamp();assert.ok(initial);assert.equal(access().remembered(),false);
    assert.equal(db.prepare('SELECT count(*) AS n FROM workspace_meta').get().n,0);
    db.prepare('INSERT INTO workspace_meta VALUES(?,?)').run('steward:artifact-names:antigravity:v1',initial);
    assert.equal(access().remembered(),false);assert.equal(access().remember(initial),true);assert.equal(access().remembered(),true);
    sources=[{...sources[0],root:'new-location'}];assert.equal(access().remembered(),false);assert.equal(access().remember(initial),false);
    sources=[{...sources[0],root:'isolated-test'}];db.prepare('INSERT INTO workspace_meta VALUES(?,?)').run(sourceConsentGenerationKey('antigravity'),'reconnected');
    assert.equal(access().remembered(),false);const active=access().stamp();assert.equal(access().remember(active),true);
    access().revoke();assert.notEqual(access().stamp(),active);assert.equal(access().remembered(),false);
    sources=[];assert.equal(access().stamp(),'');assert.equal(access().remember(''),false);
  }finally{db.close();}
});
