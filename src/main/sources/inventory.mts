import { ScanReport, faultCode } from './contracts.mjs';
import type { InventoryReport, SourceConfig } from './contracts.mjs';
import { ScopedDisk, localIO } from './disk.mjs';
import type { ProjectionCache, ScanIO } from './disk.mjs';
import { scanCodex } from './codex.mjs';
import { scanDsh } from './dsh.mjs';
import { scanGrokBot } from './grokbot.mjs';
import { scanAntigravity,scanClaude } from './desktop-chats.mjs';

const scanners = { codex: scanCodex, dsh: scanDsh, grokbot: scanGrokBot, antigravity:scanAntigravity, claude:scanClaude };

export function inventory(sources: readonly SourceConfig[], io: ScanIO = localIO, cache?: ProjectionCache) {
  const seen = new Set<string>();
  for (const { provider, profile } of sources) {
    if (!Object.hasOwn(scanners, provider) || !/^[a-zA-Z0-9_-]{1,64}$/.test(profile)) {
      throw new Error('Inventory expects a known provider and a safe opaque profile identifier');
    }
    const key = `${provider}:${profile}`;
    if (seen.has(key)) throw new Error('Duplicate source configuration');
    seen.add(key);
  }
  const reports = sources.map((config): InventoryReport => {
    const status = new ScanReport(config);
    let root;
    try { root = new ScopedDisk(config.root, io, cache, { provider: config.provider, profile: config.profile }); }
    catch (error) { status.unavailable(faultCode(error)); return status.finish([]); }
    return status.finish(scanners[config.provider](root, status));
  });
  return { schemaVersion: 1, uniqueSessions: reports.reduce((n, r) => n + r.uniqueSessions, 0), reports };
}
