import { basename, dirname, join } from 'node:path';
import { SourceFault, faultCode, iso, metadata, record, timestamp } from './contracts.mjs';
import type { ScanReport, SessionSummary } from './contracts.mjs';
import { ScopedDisk, readJsonLines } from './disk.mjs';

const LOG = /^session(?:\.v([0-9]+))?\.jsonl(?:\.zstd?)?$/i;
const MAX_KNOWN_VERSION = 4;

type Version = { version: number; mtime: number; session: SessionSummary };

export function scanDsh(disk: ScopedDisk, report: ScanReport): SessionSummary[] {
  let files;
  try {
    files = disk.walk(join(disk.root, 'sessions'), 4, report);
  } catch (err) {
    report.unavailable(faultCode(err));
    return [];
  }
  const records = new Map<string, Version>();
  for (const file of files) {
    const match = LOG.exec(file.name);
    if (!match) {
      const likeLog = /^session(?:\.v[^.]+)?\.jsonl(?:\.[\w-]+)?$/i.test(file.name);
      report.file('skipped', likeLog ? 'dsh_unknown_format' : 'not_dsh_log', likeLog);
      continue;
    }
    const version = Number(match[1] ?? 0);
    if (version > MAX_KNOWN_VERSION) { report.file('skipped', 'dsh_unsupported_version', true); continue; }
    try {
      const log = disk.project(file.path, 'dsh-log-1', () => {
        let nativeId = '';
        let cwd: string | null = null;
        let title: string | null = null;
        let at = 0;
        const read = readJsonLines(disk, file.path, (row) => {
          if (!nativeId) {
            if (row.type !== 'session' && row.type !== 'subagent/descriptor') throw new SourceFault('dsh_missing_header');
            // V0 names and subagents can predate a separate explicit header ID.
            const raw = metadata(row.id, 180) ?? basename(dirname(file.path));
            const id = raw.replace(/^session-/, '');
            if (!/^[\w-]{1,160}$/.test(id)) throw new SourceFault('dsh_invalid_id');
            if (row.version !== undefined
                && (!Number.isInteger(row.version) || Number(row.version) < 0 || Number(row.version) > MAX_KNOWN_VERSION)) {
              throw new SourceFault('dsh_unsupported_version');
            }
            nativeId = id;
            cwd = metadata(row.cwd, 2048);
            at = timestamp(row.createdAt);
          }
          const data = record(row.data);
          if (row.type === 'session/title') title = metadata(data?.title) ?? title;
          if (row.type === 'working-directory/change') cwd = metadata(data?.to ?? data?.cwd, 2048) ?? cwd;
          at = Math.max(at, timestamp(row.time));
        });
        if (!nativeId) throw new SourceFault('dsh_missing_header');
        return { ...read, nativeId, cwd, title, at };
      });
      const { nativeId, cwd, title, at } = log;
      report.file('parsed', log.partial ? 'incomplete_log' : undefined, log.partial);
      const prior = records.get(nativeId);
      if (prior) report.note('superseded_dsh_log');
      if (!prior || version > prior.version || (version === prior.version && log.mtime > prior.mtime)) {
        records.set(nativeId, { version, mtime: log.mtime, session: {
          provider: 'dsh', profile: report.config.profile, nativeId, title, cwd,
          updatedAt: iso(at), archived: false, compressed: /\.zstd?$/i.test(file.name),
          visibility: 'local-log', resume: 'reference-only',
        } });
      }
    } catch (error) {
      const code = faultCode(error);
      report.file(code === 'forgotten' ? 'skipped' : 'failed', code);
    }
  }
  return [...records.values()].map((row) => row.session);
}
