import type { Provider } from '../../shared/desktop.js';
export type { Provider };

export type SourceConfig = Readonly<{ provider: Provider; profile: string; root: string }>;

export type SessionSummary = Readonly<{
  provider: Provider;
  /** Caller profile; Grok Bot adds an opaque scope for the selected account. */
  profile: string;
  nativeId: string;
  title: string | null;
  cwd: string | null;
  updatedAt: string | null;
  archived: boolean;
  compressed: boolean;
  visibility: 'local-log' | 'local-visible' | 'local-partial';
  resume: 'codex-thread' | 'reference-only';
}>;

export type InventoryReport = {
  provider: Provider;
  configuredProfile: string;
  activeProfile: string | null;
  scope: 'local-log-files' | 'desktop-cache-only' | 'desktop-index' | 'desktop-export';
  status: 'ready' | 'partial' | 'unavailable';
  files: { discovered: number; parsed: number; skipped: number; failed: number };
  uniqueSessions: number;
  issues: { code: string; count: number }[];
  sessions: SessionSummary[];
};

export class SourceFault extends Error {
  constructor(public readonly code: string) { super(code); }
}

export function faultCode(error: unknown) {
  if (error instanceof SourceFault) return error.code;
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'ENOENT': return 'not_found';
    case 'EACCES':
    case 'EPERM': return 'permission_denied';
    default: return 'read_failure';
  }
}

export class ScanReport {
  private readonly codes = new Map<string, number>();
  readonly files = { discovered: 0, parsed: 0, skipped: 0, failed: 0 };
  status: InventoryReport['status'] = 'ready';
  activeProfile: string | null;

  constructor(readonly config: SourceConfig) {
    this.activeProfile = config.provider === 'grokbot' ? null : config.profile;
  }

  file(result: 'parsed' | 'skipped' | 'failed', code?: string, incomplete = false) {
    this.files.discovered++;
    this.files[result]++;
    if (code) this.note(code, incomplete || result === 'failed');
  }

  note(code: string, incomplete = false) {
    this.codes.set(code, (this.codes.get(code) || 0) + 1);
    if (incomplete && this.status === 'ready') this.status = 'partial';
  }

  unavailable(code: string) {
    this.note(code);
    this.status = 'unavailable';
  }

  finish(sessions: SessionSummary[]): InventoryReport {
    return {
      provider: this.config.provider,
      configuredProfile: this.config.profile,
      activeProfile: this.activeProfile,
      scope: this.config.provider === 'grokbot' ? 'desktop-cache-only' :
        this.config.provider === 'antigravity'?'desktop-index':this.config.provider==='claude'?'desktop-export':'local-log-files',
      status: this.status,
      files: this.files,
      uniqueSessions: sessions.length,
      issues: [...this.codes].sort(([a], [b]) => a.localeCompare(b)).map(([code, count]) => ({ code, count })),
      sessions: sessions.sort((a, b) => a.nativeId.localeCompare(b.nativeId)),
    };
  }
}

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export function metadata(value: unknown, limit = 512) {
  return typeof value === 'string' && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value)
    ? value.trim() || null : null;
}

export function timestamp(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : 0;
  return Number.isFinite(n) && n > 0 && n < 8.64e15 ? n : 0;
}

export function iso(time: number) {
  return time ? new Date(time).toISOString() : null;
}
