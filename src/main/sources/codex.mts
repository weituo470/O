import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { SourceFault, faultCode, iso, metadata, record, timestamp } from './contracts.mjs';
import type { ScanReport, SessionSummary } from './contracts.mjs';
import { ScopedDisk, readJsonLines } from './disk.mjs';

// Rollout naming and title index follow session-history's format reference.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const VALID_ID = new RegExp(`^${UUID}$`);
const ROLLOUT = new RegExp(
  `^(rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2})-(${UUID})(?:_(${UUID}))?\\.jsonl(?:\\.zstd?)?$`, 'i',
);

type Page = {
  archived: boolean; compressed: boolean; cwd: string | null; at: number; mtime: number;
};

export function scanCodex(disk: ScopedDisk, report: ScanReport): SessionSummary[] {
  const groups = new Map<string, Map<string, Page>>();
  let folders = 0;
  for (const folder of ['sessions', 'archived_sessions'] as const) {
    let files;
    try {
      files = disk.walk(join(disk.root, folder), 4, report);
      folders++;
    } catch (err) {
      const code = faultCode(err);
      if (code !== 'not_found') report.note(code, true);
      continue;
    }
    for (const file of files) {
      const match = ROLLOUT.exec(file.name);
      if (!match) { report.file('skipped', 'not_rollout'); continue; }
      const [, base, rawId, page] = match;
      const nativeId = rawId.toLowerCase();
      try {
        const full = () => disk.project(file.path, 'codex-log-1', () => {
          let gotHeader = false;
          let at = 0;
          let cwd: string | null = null;
          const read = readJsonLines(disk, file.path, (row) => {
            const payload = record(row.payload);
            const header = row.type === 'session_meta' ? payload
              : !row.type && Object.hasOwn(row, 'instructions') ? row : null;
            if (header && !gotHeader) {
              if (typeof header.id !== 'string' || header.id.toLowerCase() !== nativeId) {
                throw new SourceFault('codex_header_id_mismatch');
              }
              gotHeader = true;
              cwd = metadata(header.cwd, 2048);
              at = timestamp(header.timestamp);
            }
            if (!gotHeader) return;
            at = Math.max(at, timestamp(row.timestamp));
            if (row.type === 'turn_context') cwd = metadata(payload?.cwd, 2048) ?? cwd;
          });
          if (!gotHeader) throw new SourceFault('codex_missing_header');
          return { ...read, at, cwd, nativeId };
        });
        let log:{mtime:number;at:number;cwd:string|null;partial:boolean;nativeId:string},headerOnly=false;
        try{log=full();}catch(e){
          if(!['file_limit','decoded_limit'].includes(faultCode(e)))throw e;
          log=disk.project(file.path,'codex-large-header-1',()=>{
            const {bytes,mtime}=disk.prefix(file.path,512*1024);
            const b=/\.zstd?$/i.test(file.name)?zstdDecompressSync(bytes,{maxOutputLength:12*1024*1024}):bytes;
            const end=b.indexOf(10);if(end<1)throw new SourceFault('large_header_unavailable');
            const first=record(JSON.parse(b.subarray(0,end).toString('utf8'))),p=record(first?.payload);
            if(first?.type!=='session_meta'||typeof p?.id!=='string'||p.id.toLowerCase()!==nativeId)throw new SourceFault('codex_header_id_mismatch');
            return {partial:true,mtime,at:mtime,cwd:metadata(p.cwd,2048),nativeId};
          });
          headerOnly=true;
        }
        report.file('parsed', headerOnly?'metadata_header_only':log.partial ? 'incomplete_log' : undefined, log.partial);
        const key = `${base.toLowerCase()}:${page?.toLowerCase() ?? ''}`;
        const list = groups.get(nativeId) ?? new Map<string, Page>();
        groups.set(nativeId, list);
        const previous = list.get(key);
        const archived = folder === 'archived_sessions';
        if (previous) report.note('duplicate_page');
        if (!previous || log.mtime > previous.mtime || (!archived && log.mtime === previous.mtime)) {
          list.set(key, { archived, compressed: /\.zstd?$/i.test(file.name), cwd: log.cwd, at: log.at, mtime: log.mtime });
        }
      } catch (err) {
        const code = faultCode(err);
        report.file(code === 'forgotten' ? 'skipped' : 'failed', code);
      }
    }
  }
  if (!folders) report.unavailable('codex_log_directories_not_available');
  let titles = new Map<string, { value: string; at: number }>();
  if (groups.size) {
    try {
      const indexPath = join(disk.root, 'session_index.jsonl');
      const index = disk.project(indexPath, 'codex-titles-1', () => {
        const seen = new Map<string, { value: string; at: number }>();
        const read = readJsonLines(disk, indexPath, (entry) => {
          const id = typeof entry.id === 'string' ? entry.id.toLowerCase() : '';
          const value = metadata(entry.thread_name);
          const at = timestamp(entry.updated_at);
          if (value && VALID_ID.test(id) && (!seen.has(id) || at >= seen.get(id)!.at)) {
            seen.set(id, { value, at });
          }
        });
        return { partial: read.partial, titles: [...seen] };
      });
      titles = new Map(index.titles);
      if (index.partial) report.note('incomplete_title_index', true);
    } catch (err) {
      const code = faultCode(err);
      if (code !== 'not_found') report.note('title_index_' + code, true);
    }
  }
  return [...groups].map(([nativeId, group]) => {
    const pages = [...group.values()].sort((a, b) => b.at - a.at || b.mtime - a.mtime);
    return {
      provider: 'codex',
      profile: report.config.profile,
      nativeId,
      title: titles.get(nativeId)?.value ?? null,
      cwd: pages.find((p) => p.cwd)?.cwd ?? null,
      updatedAt: iso(Math.max(pages[0].at, titles.get(nativeId)?.at ?? 0)),
      archived: pages.every((p) => p.archived),
      compressed: pages.some((p) => p.compressed),
      visibility: 'local-log',
      resume: 'codex-thread',
    };
  });
}
