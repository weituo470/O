import { randomUUID } from 'node:crypto';
import { isAbsolute, join, parse, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { record } from './contracts.mjs';
import type { Provider, SourceConfig } from './contracts.mjs';
import { localIO, ScopedDisk } from './disk.mjs';
import type { SourceDraft, SourcePermission, SourcePermissionsResult } from '../../shared/desktop.js';
import { PROVIDERS,metadataOnly } from '../../shared/desktop.js';
import { antigravityIndex,claudeExport } from './desktop-chats.mjs';

export interface RefreshControl {
  quiesce(): Promise<void>;
  replaceSources(sources: readonly SourceConfig[]): void;
  refresh(): Promise<boolean>;
}
const providers = new Set<Provider>(PROVIDERS);
const marker = (p:Provider)=>p==='antigravity'?antigravityIndex:claudeExport;
function getProvider(value: unknown): Provider {
  if (typeof value !== 'string' || !providers.has(value as Provider)) throw new Error('Unknown provider');
  return value as Provider;
}
function allowedPath(path: string) {
  if (path.length > 1024 || !isAbsolute(path) || /[\u0000-\u001f]/u.test(path)
    || (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(path))) throw new Error('Local path required');
  const normalized = resolve(path);
  if (normalized === parse(normalized).root) throw new Error('Please select the tool folder, not whole drive');
  return normalized;
}
function keyOf(path: string) { return process.platform === 'win32' ? path.toLowerCase() : path; }
/** A provider has only one enabled directory. Its index identity stays stable across
 * reconnects, but revocable derivative grants must bind to a fresh generation. */
export const sourceConsentGenerationKey = (provider: Provider) => 'source-consent-generation:v1:' + provider;

export class SourceRegistry {
  private drafts = new Map<Provider, { draft: SourceDraft; expires: number; fromDefault: boolean }>();
  private changing = false;

  constructor(private db: DatabaseSync, private defaultRoot: (provider: Provider) => string | undefined = () => undefined) {}

  // Existence checks ONLY. Never enumerate a user's home or a candidate source before consent.
  // Both paths are derived in main, not supplied by IPC. A junction anywhere in the path is not a default source.
  private availableDefault(provider: Provider): string | null {
    try {
      const raw = this.defaultRoot(provider);
      if (!raw) return null;
      const root = allowedPath(raw);
      const isRealDir = (dir: string) => {
        const stat = localIO.inspect(dir);
        return stat.directory && !stat.linked && keyOf(localIO.canonical(dir)) === keyOf(dir);
      };
      if (!isRealDir(root)) return null;
      if(metadataOnly(provider)){new ScopedDisk(root,localIO).checkFile(join(root,marker(provider)));return root;}
      const markers = provider === 'grokbot' ? ['sand-client-persistence']
        : provider === 'codex' ? ['sessions','archived_sessions'] : ['sessions'];
      return markers.some(name => { try { return isRealDir(join(root,name)); } catch { return false; } }) ? root : null;
    } catch { return null; }
  }

  enabled(): SourceConfig[] {
    return this.db.prepare('SELECT provider,profile,root FROM approved_source WHERE enabled=1 ORDER BY provider')
      .all().map((row) => ({ provider: getProvider(row.provider), profile: String(row.profile), root: String(row.root) }));
  }
  private view(draft: SourceDraft | null = null): SourcePermissionsResult {
    return { enabled: this.enabled().map((s) => ({ provider: s.provider, directory: s.root })), draft };
  }
  async execute(value: unknown, refresh: RefreshControl, pick: (provider: Provider) => Promise<string | null>) {
    const input = record(value);
    if (input?.op === 'list') return this.view();
    if (input?.op === 'discover-defaults') {
      if (Object.keys(input).length !== 1) throw new Error('Unexpected source arguments');
      const view = this.view();
      const defaults: SourcePermission[] = [];
      for (const provider of providers) {
        if (view.enabled.some(s => s.provider === provider)) continue;
        const directory = this.availableDefault(provider);
        if (directory) defaults.push({ provider, directory });
      }
      return { ...view, defaults };
    }
    if (!input || this.changing) throw new Error('Source operation unavailable; try again');
    const provider = getProvider(input.provider);
    this.changing = true;
    try {
      if (input.op === 'pick' || input.op === 'prepare-default') {
        this.drafts.delete(provider);
        const fromDefault = input.op === 'prepare-default';
        if (fromDefault && (Object.keys(input).length!==2 || this.enabled().some(s => s.provider===provider))) {
          throw new Error('Default source is not available for setup');
        }
        const chosen = fromDefault ? this.availableDefault(provider) : await pick(provider);
        if (fromDefault && chosen === null) throw new Error('Default source not found');
        if (chosen === null) return this.view();
        // Merely choosing a path is never consent and does not open its logs.
        const draft = { provider, directory: allowedPath(chosen), token: randomUUID() };
        this.drafts.set(provider, { draft, expires: Date.now() + 10 * 60_000, fromDefault });
        return this.view(draft);
      }
      if (input.op === 'cancel') {
        this.drafts.delete(provider);
        return this.view();
      }
      let selected: string | null = null;
      let fromDefault = false;
      if (input.op === 'enable') {
        const draft = this.drafts.get(provider);
        if (!draft || typeof input.token !== 'string' || draft.draft.token !== input.token || Date.now() > draft.expires) {
          throw new Error('Source selection expired or missing');
        }
        this.drafts.delete(provider);
        fromDefault = draft.fromDefault;
        // Same root rule as the scanner. Metadata only; no log opened by the validator.
        const disk=new ScopedDisk(draft.draft.directory, localIO);
        if(metadataOnly(provider))disk.checkFile(join(disk.root,marker(provider)));
        selected=disk.root;
      } else if (input.op === 'disable') this.drafts.delete(provider);
      else throw new Error('Invalid source operation');

      try {
        await refresh.quiesce();
        if (fromDefault && (selected !== this.availableDefault(provider) || this.enabled().some(s => s.provider === provider))) {
          throw new Error('Default source changed, please review the directory again');
        }
        this.db.exec('BEGIN IMMEDIATE');
        try {
          // Same commit as the permission change. Revocation must survive a crash
          // even when the body learner was never constructed or did not get a tick.
          this.db.prepare('INSERT OR REPLACE INTO workspace_meta(key,value) VALUES(?,?)')
            .run(sourceConsentGenerationKey(provider), randomUUID());
          this.db.prepare(`UPDATE index_source SET enabled=0 WHERE provider=? AND configured_profile IN
            (SELECT profile FROM approved_source WHERE provider=?)`).run(provider, provider);
          this.db.prepare('UPDATE approved_source SET enabled=0 WHERE provider=?').run(provider);
          if (selected) {
            const key = keyOf(selected);
            this.db.prepare(`INSERT INTO approved_source VALUES (?,?,?,?,1)
              ON CONFLICT(provider,root_key) DO UPDATE SET enabled=1,root=excluded.root`).run(
              provider, key, selected, randomUUID());
            this.db.prepare(`UPDATE index_source SET enabled=1 WHERE provider=? AND configured_profile=
              (SELECT profile FROM approved_source WHERE provider=? AND root_key=?)`).run(provider, provider, key);
          }
          this.db.exec('COMMIT');
        } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      } finally {
        refresh.replaceSources(this.enabled());
      }
      if (selected) void refresh.refresh();
      return this.view();
    } finally { this.changing = false; }
  }
}
