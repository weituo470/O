import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { SourceFault, faultCode, iso, record, timestamp } from './contracts.mjs';
import type { ScanReport, SessionSummary } from './contracts.mjs';
import { localIO, MAX_CACHE_BYTES, ScopedDisk } from './disk.mjs';
import type { SourceConfig } from './contracts.mjs';

// Format derived from CatchUp's Grok Bot adapter and synthetic tests (MIT).
// Deliberately refuse hash-key .kblob: identifying its namespace requires
// opening it first, which this metadata-only scanner does not do.
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const SLOT = 'sand.client.slice.client-meta.account-slot';
const PREFIX = 'sand.client.slice.account.';
const REPLICAS = 'transcript.replicas.';

function base32(input: Uint8Array) {
  let out = '', bits = 0, acc = 0;
  for (const byte of input) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(acc >>> bits) & 31];
    }
  }
  return bits ? out + BASE32[(acc << (5 - bits)) & 31] : out;
}
export const grokCacheFileName=(key:string)=>base32(Buffer.from(key))+'.blob';

function keyOf(name: string) {
  const encoded = name.replace(/\.blob$/i, '').toLowerCase();
  let acc = 0, bits = 0;
  const bytes: number[] = [];
  for (const char of encoded) {
    const code = BASE32.indexOf(char);
    if (code < 0) return null;
    acc = (acc << 5) | code;
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((acc >>> bits) & 255); }
  }
  const buffer = Buffer.from(bytes);
  return base32(buffer) === encoded ? buffer.toString('utf8') : null;
}

function envelope(bytes: Buffer) {
  let outer;
  try { outer = record(JSON.parse(bytes.toString('utf8'))); }
  catch { throw new SourceFault('grok_invalid_json'); }
  if (outer?.schemaVersion !== 1) throw new SourceFault('grok_unsupported_schema');
  return outer.value;
}

function slotDigest(profile:string, account:string) {
  return createHash('sha256').update(profile).update('\0').update(account).digest('hex');
}
function readSelectedKey(disk:ScopedDisk, path:string, profile:string) {
  const value=envelope(disk.read(path,16*1024).bytes);
  if (typeof value !== 'string' || !value.length || value.length>512) throw new SourceFault('grok_invalid_account_marker');
  return slotDigest(profile,value);
}
// Right before dispatch: consult just the documented local account marker.
// Do not enumerate replica files, open any chat, or trust the previous scan.
export function activeGrokProfile(source:SourceConfig, expected:string) {
  if(source.provider!=='grokbot')return false;
  try {
    const disk=new ScopedDisk(source.root,localIO);
    const key=readSelectedKey(disk,join(disk.root,'sand-client-persistence',base32(Buffer.from(SLOT))+'.blob'),source.profile);
    return expected===source.profile+':'+key.slice(0,32);
  } catch {return false;}
}

export function scanGrokBot(disk: ScopedDisk, report: ScanReport): SessionSummary[] {
  const folder = join(disk.root, 'sand-client-persistence');
  const marker = base32(Buffer.from(SLOT)) + '.blob';
  const accountKey = (value: string) => slotDigest(report.config.profile,value);
  let files, slotKey: string;
  try {
    files = disk.list(folder);
    const path = join(folder, marker);
    slotKey = disk.project(path, 'grok-account-1', () => {
      return readSelectedKey(disk,path,report.config.profile); // don't persist the account identifier
    });
  } catch (err) {
    report.unavailable(faultCode(err));
    return [];
  }
  report.note('grok_cloud_history_unknown');
  const profile = report.config.profile + ':' + slotKey.slice(0, 32);
  report.activeProfile = profile;
  const rows = new Map<string, SessionSummary>();
  for (const file of files) {
    if (file.name === marker) continue;
    if (file.isSymbolicLink()) { report.note('linked_path', true); continue; }
    if (!file.isFile()) continue;
    if (/\.kblob$/i.test(file.name)) { report.file('skipped', 'grok_hashed_keys_unverified', true); continue; }
    const key = /\.blob$/i.test(file.name) ? keyOf(file.name) : null;
    const suffix = key?.startsWith(PREFIX) ? key.slice(PREFIX.length) : '';
    const dot = suffix.indexOf('.');
    if (dot < 0 || !suffix.slice(dot + 1).startsWith(REPLICAS)) {
      report.file('skipped', 'not_grok_replica');
      continue;
    }
    let account: string;
    try { account = decodeURIComponent(suffix.slice(0, dot)); }
    catch { report.file('skipped', 'grok_unknown_cache_key', true); continue; }
    if (accountKey(account) !== slotKey) { report.file('skipped', 'other_grok_account'); continue; }
    const nativeId = suffix.slice(dot + 1 + REPLICAS.length);
    if (!/^[a-zA-Z0-9_-]{1,180}$/.test(nativeId)) {
      report.file('skipped', 'grok_unknown_replica_id', true); continue;
    }
    try {
      const path = join(folder, file.name);
      const { at, partial } = disk.project(path, 'grok-replica-1', () => {
        const value = record(envelope(disk.read(path, MAX_CACHE_BYTES).bytes));
        if (!Array.isArray(value?.entries)) throw new SourceFault('grok_invalid_replica');
        let at = 0;
        for (const entry of value.entries) at = Math.max(at, timestamp(record(entry)?.timestampMs));
        return { at, partial: timestamp(value.precedingTimestampMs) > 0, nativeId, profile };
      });
      report.file('parsed', partial ? 'grok_earlier_messages_truncated' : undefined, partial);
      const existing = rows.get(nativeId);
      if (!existing || at > timestamp(existing.updatedAt)) rows.set(nativeId, {
        provider: 'grokbot', profile, nativeId, title: null, cwd: null, updatedAt: iso(at),
        archived: false, compressed: false, visibility: partial ? 'local-partial' : 'local-visible', resume: 'reference-only',
      });
    } catch (error) {
      const code = faultCode(error);
      report.file(code === 'forgotten' ? 'skipped' : 'failed', code);
    }
  }
  return [...rows.values()];
}
