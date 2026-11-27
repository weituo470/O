import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { faultCode, iso, metadata, record, SourceFault, timestamp, type ScanReport, type SessionSummary } from './contracts.mjs';
import type { ScopedDisk } from './disk.mjs';

export const antigravityIndex='conversation_summaries.db';
export const claudeExport='conversations.json';
const maxRows=50_000, maxJson=128*1024*1024;
export const conversationId=(v:unknown):string|null=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)?v.toLowerCase():null;

function summary(report:ScanReport,nativeId:string,title:string|null,cwd:string|null,updatedAt:string|null,archived=false):SessionSummary{
  const {provider,profile}=report.config;
  return {provider,profile,nativeId,title,cwd,updatedAt,archived,compressed:false,visibility:'local-visible',resume:'reference-only'};
}

export function scanAntigravity(disk:ScopedDisk,report:ScanReport):SessionSummary[]{
  const path=join(disk.root,antigravityIndex);
  try{
    disk.checkFile(path);
    // SQLite may read its journal/WAL/SHM using native IO. Refuse linked or
    // non-canonical companions before opening the allowlisted database name.
    for(const suffix of ['-wal','-shm','-journal'])try{disk.checkFile(path+suffix);}
    catch(e){if(faultCode(e)!=='not_found')throw e;}
    const db=new DatabaseSync(path,{readOnly:true,allowExtension:false,timeout:1000});
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
      const table=db.prepare("SELECT type FROM sqlite_schema WHERE name='conversation_summaries'").get();
      if(table?.type!=='table')throw new SourceFault('antigravity_index_format');
      const rows=db.prepare(`SELECT substr(conversation_id,1,37) AS id, substr(title,1,513) AS title,
        substr(last_modified_time,1,100) AS changed
        FROM conversation_summaries WHERE nesting_depth=0 AND COALESCE(killed,0)=0
        ORDER BY last_modified_time DESC LIMIT ?`).all(maxRows+1);
      if(rows.length>maxRows)report.note('desktop_row_limit',true);
      const out:SessionSummary[]=[];
      for(const r of rows.slice(0,maxRows)){
        const id=conversationId(r.id);
        if(id)out.push(summary(report,id,metadata(r.title),null,iso(timestamp(r.changed))));
        else report.note('desktop_invalid_row',true);
      }
      report.file('parsed');return out;
    }finally{db.close();}
  }catch(e){
    const code=faultCode(e);
    report.file('failed',code==='read_failure'?'antigravity_index_format':code);
    report.status='unavailable';return [];
  }
}

export function scanClaude(disk:ScopedDisk,report:ScanReport):SessionSummary[]{
  const path=join(disk.root,claudeExport);
  try{
    disk.checkFile(path);
    const projected=disk.project(path,'claude-desktop-export-v1',()=>{
      const {bytes}=disk.read(path,maxJson);
      let parsed:unknown;
      try{parsed=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u,''));}catch{throw new SourceFault('claude_export_format');}
      if(!Array.isArray(parsed))throw new SourceFault('claude_export_format');
      const rows=new Map<string,SessionSummary>();let invalid=false;
      for(const entry of parsed.slice(0,maxRows)){
        const r=record(entry),id=conversationId(r?.uuid);
        if(!id||typeof r?.name!=='string'||!Array.isArray(r.chat_messages)){invalid=true;continue;}
        if(r.is_incognito===true||r.incognito===true||r.deleted_at)continue;
        const date=iso(timestamp(r.updated_at)||timestamp(r.created_at));
        const next=summary(report,id,metadata(r.name),null,date,r.is_archived===true||r.archived===true);
        const old=rows.get(id);
        if(!old||(date??'')>(old.updatedAt??''))rows.set(id,next);
      }
      if(parsed.length&&!rows.size&&invalid)throw new SourceFault('claude_export_format');
      return {rows:[...rows.values()],invalid,limited:parsed.length>maxRows};
    });
    if(projected.limited)report.note('desktop_row_limit',true);
    if(projected.invalid)report.note('desktop_invalid_row',true);
    report.file('parsed');return projected.rows;
  }catch(e){report.file('failed',faultCode(e));report.status='unavailable';return [];}
}
