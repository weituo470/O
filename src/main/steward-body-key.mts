import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import type {SourceConfig} from './sources/contracts.mjs';
import {DISCOVERY_REVISION} from './steward-discovery.mjs';
export const bodyHash=(...parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const bodySourceKey=(s:SourceConfig,generation:unknown)=>bodyHash('body-source-v2',s.provider,s.profile,process.platform==='win32'?resolve(s.root).toLowerCase():resolve(s.root),generation??null);
export const bodyRevision=(r:Record<string,unknown>)=>JSON.stringify([DISCOVERY_REVISION,r.updated_at??'',r.compressed??0,r.archived??0,r.visibility??'']);
