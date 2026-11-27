import { parentPort, workerData } from 'node:worker_threads';
import { openWorkspace } from '../db/workspace.mjs';
import type { SourceConfig } from '../sources/contracts.mjs';
import { scanIntoIndex } from './store.mjs';

const { path, sources } = workerData as { path: string; sources: SourceConfig[] };
try {
  const db = openWorkspace(path);
  try { scanIntoIndex(db, sources); }
  finally { db.close(); }
  parentPort!.postMessage({ ok: true });
} catch {
  // Don't send filesystem paths/driver error text to renderer or application logs.
  parentPort!.postMessage({ ok: false });
}
