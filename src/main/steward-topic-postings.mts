import {createHmac} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {metadataOnly,type Provider,type SessionRef} from '../shared/desktop.js';
import type {SourceConfig} from './sources/contracts.mjs';
import {bodyHash,bodyRevision,bodySourceKey} from './steward-body-key.mjs';
import {evidenceFeatures,evidenceTerm} from './steward-search.mjs';
import {activeGrokProfile} from './sources/grokbot.mjs';
import {sourceConsentGenerationKey} from './sources/permissions.mjs';
import {sessionFingerprinter} from './items/tombstones.mjs';
import {topicAnchors} from './steward-topic-anchors.mjs';

/** Uses the already-built local HMAC postings, never a transcript or preview.
 * No schema initialization, learning, FTS rebuild, or provider calls on read.
 * Both real acceptance and chat invoke this function. 'only' is for replay. */
export function readTopicPostings(work:DatabaseSync,local:DatabaseSync,sources:readonly SourceConfig[],topic:string,only?:readonly SessionRef[]){
  const empty=()=>({refs:[] as SessionRef[],weakRefs:[] as SessionRef[],anchorRefs:[] as {ref:SessionRef;term:string}[],providers:[] as Provider[],reviewProviders:[] as Provider[]});
  const out=empty(),q=evidenceTerm('本机查：'+topic);
  if(!q)return out;
  try{
    if(local.prepare("SELECT value FROM steward_settings WHERE key='learning-v1'").get()?.value!==1){
      out.reviewProviders=sources.map(s=>s.provider).filter(p=>!metadataOnly(p));return out;
    }
    const active=work.prepare("SELECT active_profile FROM index_source WHERE provider=? AND configured_profile=? AND enabled=1 AND status IN ('ready','partial')");
    const gen=work.prepare('SELECT value FROM workspace_meta WHERE key=?');
    const grant=local.prepare('SELECT 1 FROM steward_learn_grant WHERE key=? AND source_key=? AND provider=?');
    const fingerprint=sessionFingerprinter(work), forgotten=new Set(work.prepare('SELECT fingerprint FROM forgotten_session').all().map(r=>r.fingerprint));
    const rows=work.prepare(`SELECT s.native_id,s.updated_at,s.compressed,s.archived,s.visibility FROM session_directory s JOIN index_source p
        ON p.provider=s.origin AND p.configured_profile=s.configured_profile AND p.active_profile=s.profile
        WHERE s.origin=? AND s.configured_profile=? AND s.profile=? AND s.archived=0 AND p.enabled=1 AND p.status IN ('ready','partial')
        AND s.last_seen=p.last_scan `+(only?' AND s.native_id IN (SELECT value FROM json_each(?))':''));
    const allowed=new Map<string,{ref:SessionRef;revision:string}>();
    for(const s of sources){
      if(metadataOnly(s.provider))continue;
      const profile=active.get(s.provider,s.profile)?.active_profile;
      if(typeof profile!=='string'||(s.provider==='grokbot'?!activeGrokProfile(s,profile):s.profile!==profile))continue;
      const sk=bodySourceKey(s,gen.get(sourceConsentGenerationKey(s.provider))?.value),g=bodyHash(sk,profile);
      if(!grant.get(g,sk,s.provider)){out.reviewProviders.push(s.provider);continue;}
      out.providers.push(s.provider);
      const ids=only?.filter(r=>r.provider===s.provider&&r.profile===profile).map(r=>r.nativeId);
      if(ids&&!ids.length)continue;
      for(const r of rows.iterate(s.provider,s.profile,profile,...(ids?[JSON.stringify(ids)]:[]))){
        if(typeof r.native_id!=='string'||forgotten.has(fingerprint(s.provider,profile,r.native_id)))continue;
        allowed.set(bodyHash(g,r.native_id),{ref:{provider:s.provider,profile,nativeId:r.native_id},revision:bodyRevision(r)});
      }
    }
    if(!allowed.size)return out;
    const marker=local.prepare('SELECT secret FROM evidence_secret WHERE id=1').get()?.secret;
    if(!(marker instanceof Uint8Array)||marker.length!==32)return empty();
    const mac=(s:string)=>createHmac('sha256',marker).update('keyword\0'+s).digest().subarray(0,16);
    const terms=[q,...[...evidenceFeatures(q)].filter(w=>w!==q).sort((a,b)=>b.length-a.length).slice(0,30)];
    const slots=terms.map(()=>'?').join(','),needed=Math.max(2,Math.ceil((terms.length-1)*.72));
    // Existing older postings may include a person's request to SEARCH for a chat.
    // Do not present that same turn as evidence of the original project.
    const findVerbs=['找出','找到','查找','帮我找','搜索','搜一下','find','search'].map(mac),chatWords=['会话','聊天','对话','chat','session','conversation'].map(mac);
    const lookupSQL=(v:Uint8Array[])=>'EXISTS (SELECT 1 FROM evidence_term z WHERE z.turn=t.id AND z.term IN ('+v.map(()=>'?').join(',')+'))';
    const matches=local.prepare(`SELECT t.job,j.version,t.id,max(e.term=?) exact,count(*) n FROM evidence_term e JOIN evidence_turn t ON t.id=e.turn
      JOIN steward_learn_job j ON j.job=t.job AND j.visible=1 AND j.state IN ('done','partial','unread')
      WHERE e.term IN (${slots}) AND t.job IN (SELECT value FROM json_each(?))
      AND NOT EXISTS(SELECT 1 FROM evidence_withdrawn_turn w WHERE w.job=t.job AND w.stamp=t.stamp)
      AND NOT EXISTS(SELECT 1 FROM evidence_fact f JOIN steward_memory m ON m.id=f.fact WHERE f.turn=t.id AND m.status='forgotten')
      AND NOT (${lookupSQL(findVerbs)} AND ${lookupSQL(chatWords)})
      GROUP BY t.id HAVING exact=1 OR n>=? ORDER BY exact DESC,n DESC,t.id DESC`);
    const seen=new Set<string>();
    for(const m of matches.iterate(mac(q),...terms.map(mac),JSON.stringify([...allowed.keys()]),...findVerbs,...chatWords,needed)){
      const key=String(m.job),v=allowed.get(key);if(!v||seen.has(key)||m.version!==v.revision)continue;
      seen.add(key);(m.exact===1?out.refs:out.weakRefs).push(v.ref);
    }
    const ids=JSON.stringify([...allowed.keys()]);
    for(const a of topicAnchors(q)){
      // Reuse the exact same permission, withdrawal, and search-only-turn filters;
      // only the exact independent anchor is eligible (never fragments of it).
      const keyTerm=mac(a);
      for(const m of matches.iterate(keyTerm,...terms.map(()=>keyTerm),ids,...findVerbs,...chatWords,999)){
        const key=String(m.job),v=allowed.get(key);if(m.exact!==1||!v||seen.has(key)||m.version!==v.revision)continue;
        seen.add(key);out.anchorRefs.push({ref:v.ref,term:a});
      }
    }
    return out;
  }catch{return empty();} // No usable index or schema: never claim full-body coverage.
}
