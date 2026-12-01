import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {IndexedSession,SessionRef,StewardArtifactAccess} from '../shared/desktop.js';
import {sourceConsentGenerationKey} from './sources/permissions.mjs';
import type {SourceConfig} from './sources/contracts.mjs';
import {artifactIntent,lookupArtifacts,formatArtifactReply} from './steward-artifacts.mjs';

const grantKey='steward:artifact-names:antigravity:v1';
type Last={input:string;stamp:string;detail:string;files:{id:string;name:string;path:string;nativeId:string;profile:string}[];manual:boolean;terms:readonly string[]};
/** Titles alone do not grant access to files. Grants bind to the specific
 * approval, so disconnecting and reconnecting even the same directory revokes them. */
export class ArtifactAccess {
  private last:Last|null=null;
  constructor(private db:DatabaseSync,private sources:()=>readonly SourceConfig[],private sessions:()=>IndexedSession[]){}
  private source(){return this.sources().find(s=>s.provider==='antigravity');}
  stamp(){
    const s=this.source();if(!s)return '';
    const generation=this.db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(sourceConsentGenerationKey('antigravity'))?.value??'legacy';
    return createHash('sha256').update(JSON.stringify([s.provider,s.profile,s.root,generation])).digest('hex');
  }
  allows(stamp=this.stamp()){
    return !!stamp&&this.db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(grantKey)?.value===stamp;
  }
  grant(stamp:string){
    if(!stamp||this.stamp()!==stamp)throw Error('反重力来源已变更，请重新确认。');
    this.db.prepare('INSERT OR REPLACE INTO workspace_meta(key,value) VALUES(?,?)').run(grantKey,stamp);
  }
  revoke(){this.last=null;this.db.prepare('DELETE FROM workspace_meta WHERE key=?').run(grantKey);}
  view(input:string):StewardArtifactAccess{
    const stamp=this.stamp(),enabled=this.allows(stamp);
    const prompt=artifactIntent(input),last=enabled&&this.last?.stamp===stamp&&this.last.input===input?this.last:null;
    return {available:!!stamp,enabled,prompt:!!prompt&&prompt.provider!=='other',
      files:last?.files.map(({id,name})=>({id,name}))??[],...(last?.manual?{detail:last.detail}:{})};
  }
  async find(input:string,terms:readonly string[]=[],manual=false){
    if(!artifactIntent(input))return null;
    const stamp=this.stamp(),source=this.source(),enabled=this.allows(stamp);
    const current=(s:SourceConfig)=>!!source&&source.root===s.root&&source.profile===s.profile&&enabled&&this.stamp()===stamp&&this.allows(stamp);
    const rows=enabled?this.sessions():[];
    const r=await lookupArtifacts(input,{sources:source?[source]:[],sessions:rows,granted:current,terms});
    if(!r)return null;
    if(stamp!==this.stamp()||enabled!==this.allows())return {reply:'反重力文件权限已变化，本轮没有展示旧结果。',links:[],modelHint:''};
    if(rows.length>2500)r.partial=true;
    const reply=formatArtifactReply(r);
    const links:{title:string;ref:SessionRef}[]=[];
    for(const h of r.hits){
      if(links.length<3&&!links.some(l=>l.ref.nativeId===h.nativeId&&l.ref.profile===h.profile))
        links.push({title:h.title||'反重力会话',ref:{provider:'antigravity',profile:h.profile,nativeId:h.nativeId}});
    }
    this.last={input,stamp,detail:reply,files:r.hits.map(h=>({id:randomUUID(),name:h.name,path:h.path,nativeId:h.nativeId,profile:h.profile})),manual,terms};
    return {reply,links,modelHint:''}; // local file paths/names never enter the provider prompt
  }
  async reveal(input:string,id:string,show:(path:string)=>void){
    const before=this.last,stamp=this.stamp();
    const f=before?.files.find(x=>x.id===id);
    if(!before||before.input!==input||before.stamp!==stamp||!this.allows(stamp)||!f)throw Error('结果已失效，请重新查找。');
    // Recheck that the indexed session and the SAME file are still authorized regular files.
    const s=this.source()!,r=await lookupArtifacts(input,{sources:[s],sessions:this.sessions(),terms:before.terms,
      granted:()=>this.stamp()===stamp&&this.allows(stamp)});
    if(before!==this.last||this.stamp()!==stamp||!this.allows(stamp)||!r?.hits.some(h=>h.nativeId===f.nativeId&&h.profile===f.profile&&h.path===f.path))
      throw Error('文件或来源已变化，未打开文件夹。');
    show(f.path); // reveal only; never execute a file
  }
}
