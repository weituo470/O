import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {SourceConfig} from './sources/contracts.mjs';
import {sourceConsentGenerationKey} from './sources/permissions.mjs';

const grantKey='steward:antigravity-topic-metadata:v1',epochKey=grantKey+':epoch';
/** Separate from body learning and from the existing (filename-only) file finder.
 * A one-off confirmation never writes a grant. Source re-approval is not consent. */
export class TopicMetadataConsent {
  constructor(private db:DatabaseSync,private sources:()=>readonly SourceConfig[]){}
  private value(key:string){return this.db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(key)?.value;}
  stamp(){
    const rows=this.sources().filter(s=>s.provider==='antigravity');if(rows.length!==1)return '';
    const s=rows[0];return createHash('sha256').update(JSON.stringify([s.profile,s.root,
      this.value(sourceConsentGenerationKey('antigravity'))??'legacy',this.value(epochKey)??'initial'])).digest('hex');
  }
  remembered(stamp=this.stamp()){return !!stamp&&this.value(grantKey)===stamp;}
  remember(stamp:string){if(!stamp||stamp!==this.stamp())return false;
    this.db.prepare('INSERT OR REPLACE INTO workspace_meta(key,value) VALUES(?,?)').run(grantKey,stamp);return true;}
  revoke(){this.db.exec('SAVEPOINT revoke_topic_metadata');try{
    this.db.prepare('DELETE FROM workspace_meta WHERE key=?').run(grantKey);
    this.db.prepare('INSERT OR REPLACE INTO workspace_meta(key,value) VALUES(?,?)').run(epochKey,randomUUID());
    this.db.exec('RELEASE revoke_topic_metadata');
  }catch(e){this.db.exec('ROLLBACK TO revoke_topic_metadata;RELEASE revoke_topic_metadata');throw e;}}
}
