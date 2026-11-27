import {
  closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync,
} from 'node:fs';
import type { Dirent } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve, sep, join } from 'node:path';
import { SourceFault, faultCode, record } from './contracts.mjs';
import type { ScanReport, SourceConfig } from './contracts.mjs';
import { decodeZstdFrames } from './zstd.mjs';

export type ScanIO = {
  list: (path: string) => Dirent[];
  inspect: (path: string) => { directory: boolean; file: boolean; linked: boolean; mtime: number; fingerprint: string; hardLinked?:boolean };
  canonical: (path: string) => string;
  read: (path: string, maxBytes: number) => Buffer;
  readPrefix?: (path:string,maxBytes:number,fingerprint:string)=>Buffer;
};

const MiB = 1024 * 1024;
export const MAX_LOG_BYTES = 64 * MiB;
export const MAX_DECODED_BYTES = 128 * MiB;
export const MAX_CACHE_BYTES = 8 * MiB;

export const localIO: ScanIO = {
  list: (path) => readdirSync(path, { withFileTypes: true }),
  inspect(path) {
    const s = lstatSync(path, { bigint: true });
    return {
      directory: s.isDirectory(), file: s.isFile(), linked: s.isSymbolicLink(), hardLinked:s.isFile()&&s.nlink!==1n, mtime: Number(s.mtimeMs),
      fingerprint: `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`,
    };
  },
  canonical: realpathSync,
  readPrefix(path,max,expected){
    const fd=openSync(path,'r');try{
      const s=fstatSync(fd,{bigint:true});
      if(!s.isFile()||s.nlink!==1n||[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':')!==expected)throw new SourceFault('changed_during_scan');
      const b=Buffer.alloc(Math.min(max,Number(s.size)));let at=0;
      while(at<b.length){const n=readSync(fd,b,at,b.length-at,at);if(!n)break;at+=n;}return b.subarray(0,at);
    }finally{closeSync(fd);}
  },
  read(path, limit) {
    const fd = openSync(path, 'r');
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) throw new SourceFault('not_regular_file');
      if (stat.size > limit) throw new SourceFault('file_limit');
      const bytes = Buffer.allocUnsafe(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const n = readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!n) break;
        offset += n;
      }
      return bytes.subarray(0, offset);
    } finally {
      closeSync(fd);
    }
  },
};

export type FoundFile = { path: string; name: string };
export type Projection = { ok: true; value: unknown } | { ok: false; code: string };
export type ProjectionOwner = Pick<SourceConfig, 'provider' | 'profile'> & { tag: string };
export type ProjectionCache = {
  get: (key: string, fingerprint: string) => Projection | undefined;
  set: (key: string, fingerprint: string, projection: Projection, owner: ProjectionOwner) => void;
};

function fold(s: string) { return process.platform === 'win32' ? s.toLowerCase() : s; }

/** No home/env fallback. Reject linked files and directories, even in a matching shape. */
export class ScopedDisk {
  readonly root: string;

  constructor(path: string, private readonly io: ScanIO, private readonly cache?: ProjectionCache,
    private readonly scope?: Pick<SourceConfig, 'provider' | 'profile'>) {
    if (!isAbsolute(path)) throw new SourceFault('absolute_root_required');
    const abs = resolve(path);
    if (fold(abs) !== fold(io.canonical(abs)) || !io.inspect(abs).directory) throw new SourceFault('unsafe_root');
    this.root = abs;
  }

  private check(path: string, kind: 'directory' | 'file') {
    const rel = relative(this.root, path);
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new SourceFault('outside_root');
    const info = this.io.inspect(path);
    if (info.linked || fold(resolve(path)) !== fold(this.io.canonical(path))) throw new SourceFault('linked_path');
    if (!info[kind]) throw new SourceFault(kind === 'file' ? 'not_regular_file' : 'not_directory');
    return info;
  }

  list(path: string) {
    this.check(path, 'directory');
    return this.io.list(path).sort((a, b) => a.name.localeCompare(b.name));
  }
  checkFile(path:string){
    const info=this.check(path,'file');
    if(info.hardLinked)throw new SourceFault('linked_path');
    return info;
  }

  read(path: string, maxBytes: number) {
    const { mtime } = this.check(path, 'file');
    return { bytes: this.io.read(path, maxBytes), mtime };
  }
  prefix(path:string,max:number){
    const s=this.check(path,'file');if(!this.io.readPrefix)throw new SourceFault('file_limit');
    const bytes=this.io.readPrefix(path,max,s.fingerprint);
    if(s.fingerprint!==this.check(path,'file').fingerprint)throw new SourceFault('changed_during_scan');
    return {bytes,mtime:s.mtime};
  }

  // Only projectors' allowlisted metadata (never file contents) enters the cache.
  project<T>(path: string, tag: string, parse: () => T): T {
    if (!this.cache || !this.scope) return parse();
    const { fingerprint } = this.check(path, 'file');
    const key = createHash('sha256').update(JSON.stringify([this.scope, tag, fold(path)])).digest('hex');
    const hit = this.cache.get(key, fingerprint);
    if (hit) {
      if (!hit.ok) throw new SourceFault(hit.code);
      return hit.value as T;
    }
    let value: T;
    try { value = parse(); }
    catch (err) {
      if (err instanceof SourceFault && this.check(path, 'file').fingerprint === fingerprint) {
        this.cache.set(key, fingerprint, { ok: false, code: err.code }, { ...this.scope, tag });
      }
      throw err;
    }
    if (this.check(path, 'file').fingerprint !== fingerprint) throw new SourceFault('changed_during_scan');
    this.cache.set(key, fingerprint, { ok: true, value }, { ...this.scope, tag });
    return value;
  }

  walk(path: string, depth: number, report: ScanReport): FoundFile[] {
    const out: FoundFile[] = [];
    for (const entry of this.list(path)) {
      const child = join(path, entry.name);
      if (entry.isSymbolicLink()) {
        report.note('linked_path', true);
      } else if (entry.isFile()) {
        out.push({ path: child, name: entry.name });
      } else if (entry.isDirectory() && depth > 0) {
        try { for (const found of this.walk(child, depth - 1, report)) out.push(found); }
        catch (error) { report.note(faultCode(error), true); }
      } else if (entry.isDirectory()) {
        report.note('directory_depth_limit', true);
      }
    }
    return out;
  }
}

function jsonRecord(line: string) {
  try { return record(JSON.parse(line)); } catch { return null; }
}

/** Feed records synchronously and discard each input object after projection. */
export function readJsonLines(
  disk: ScopedDisk, path: string, apply: (row: Record<string, unknown>) => void,
) {
  const { bytes, mtime } = disk.read(path, MAX_LOG_BYTES);
  const decoded = /\.zstd?$/i.test(path) ? decodeZstdFrames(bytes, MAX_DECODED_BYTES) : { bytes, partial: false };
  let partial = decoded.partial;
  const text = decoded.bytes.toString('utf8');
  let first = 0;
  let last = 0;
  do {
    last = text.indexOf('\n', first);
    const line = (last === -1 ? text.slice(first) : text.slice(first, last)).trim();
    first = last + 1;
    if (!line) continue;
    const item = jsonRecord(line);
    if (item === null) {
      partial = true;
      break; // trust only the valid contiguous prefix
    }
    apply(item);
  } while (last !== -1);
  return { mtime, partial };
}
