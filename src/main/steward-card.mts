import type {DatabaseSync} from 'node:sqlite';
import {personFacets as facets,type PersonCard,type PersonFacet} from '../shared/desktop.js';
import {memoryIdBySignature,memorySignature} from './steward-memory.mjs';

const personal="kind='person' AND project=''";
const normal=(s:string)=>s.normalize('NFKC').trim().toLowerCase();
const secret=/(?:-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:sk-|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{8,}|(?:密码|验证码|密钥|口令|api[ _-]?key|access[ _-]?token|session[ _-]?token|bearer|password)\s*(?:是|为|等于|[:=：]|\s)\s*\S)/iu;
const signature=(facet:PersonFacet,text:string)=>memorySignature('person','',facet,text);
const manualSource='你在人物卡中填写';
const correctedSource=' · 你在人物卡中更正';

// Uses the existing steward-memory store. A projection is read-only: pending
// *counts*, not excerpts or project descriptions, enter the card.
export function readPersonCard(db:DatabaseSync):PersonCard{
  const rows=db.prepare(`SELECT id,facet,text,source FROM steward_memory WHERE ${personal}
    AND status='confirmed' AND facet IN (${facets.map(()=>'?').join(',')}) ORDER BY updated DESC,id DESC`).all(...facets);
  const pending=Number(db.prepare(`SELECT COUNT(*) AS n FROM steward_memory WHERE ${personal} AND status='pending'`).get()!.n);
  return {rows:rows.map(r=>({id:Number(r.id),facet:r.facet as PersonFacet,text:String(r.text),source:String(r.source)})),pending};
}

export function editPersonCard(db:DatabaseSync,edit:unknown):void{
  if(!edit||typeof edit!=='object'||Array.isArray(edit))throw Error('人物卡操作无效。');
  const v=edit as Record<string,unknown>;
  if(Object.keys(v).some(k=>!['facet','text','id','expected'].includes(k))||
    !facets.includes(v.facet as PersonFacet)||typeof v.text!=='string')throw Error('人物卡维度或内容无效。');
  const facet=v.facet as PersonFacet,text=v.text.trim(),id=v.id;
  if(!text||v.text.length>480||/[\p{Cc}\p{Cf}]/u.test(v.text.replace(/[\n\r\t]/g,'')))throw Error('请填入 1 到 480 字的个人资料。');
  if(secret.test(text))throw Error('请不要把密码、验证码或密钥保存在人物卡。');
  if((id===undefined)!==(v.expected===undefined)||(id!==undefined&&
    (typeof id!=='number'||!Number.isSafeInteger(id)||id<1||typeof v.expected!=='string'||v.expected.length>480)))
    throw Error('更正时需要原条目及原文，请重新打开人物卡。');
  db.exec('BEGIN IMMEDIATE');
  try{
    const now=Date.now(),sig=signature(facet,text);
    const identity=db.prepare(memoryIdBySignature).get(sig,sig);
    const target=id===undefined?undefined:db.prepare(`SELECT text,source FROM steward_memory WHERE id=? AND ${personal} AND facet=? AND status='confirmed'`).get(Number(id),facet);
    if(id!==undefined&&(!target||target.text!==v.expected))throw Error('这条资料已变化，请重新打开人物卡再编辑。');
    // Earlier notebook edits keep their native-source signature; their current
    // display text can therefore be a duplicate even when no signature matches.
    const peers=db.prepare(`SELECT id,status,text FROM steward_memory WHERE ${personal} AND facet=? AND status IN ('confirmed','pending')`).all(facet);
    const duplicate=peers.find(r=>Number(r.id)!==id&&normal(String(r.text))===normal(text));
    if(identity&&Number(identity.id)!==id){
      const existing=peers.find(r=>r.id===identity.id);
      if(id===undefined&&existing?.status==='confirmed'&&normal(String(existing.text))===normal(text)){db.exec('COMMIT');return;}
      if(existing?.status==='pending')throw Error('有一条相同的待确认线索，请先在待确认线索中核对。');
      throw Error('这条内容已记录、被更正或被遗忘，未创建副本。');
    }
    if(duplicate){
      if(duplicate.status==='pending')throw Error('有一条相同的待确认线索，请先在待确认线索中核对。');
      if(id!==undefined)throw Error('同一维度已有相同的条目。');
    }else if(id===undefined){
      db.prepare(`INSERT INTO steward_memory(signature,kind,project,facet,text,evidence,source,status,updated)
        VALUES(?,'person','',?,?,?,?,'confirmed',?)`).run(sig,facet,text,text,manualSource,now);
    }else if(target&&target.text!==text){
      // Keep both original evidence and stable id for the notebook and all
      // linked turns. Historical aliases contain no plaintext after forgetting.
      const alias=db.prepare('INSERT OR IGNORE INTO steward_memory_alias VALUES(?,?)');
      for(const spelling of [String(target.text),text]){
        const key=signature(facet,spelling),owner=db.prepare(memoryIdBySignature).get(key,key);
        if(!owner)alias.run(key,Number(id));
      }
      const source=String(target.source);
      db.prepare('UPDATE steward_memory SET text=?,source=?,updated=? WHERE id=?').run(text,
        source.endsWith(correctedSource)?source:source.slice(0,150)+correctedSource,now,Number(id));
    }
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
}
