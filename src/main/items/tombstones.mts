import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export function sessionFingerprinter(db: DatabaseSync) {
  const key = Buffer.from(String(db.prepare("SELECT value FROM workspace_meta WHERE key='forget-key'").get()?.value), 'hex');
  if (key.length !== 32) throw new Error('Missing local forget-key');
  return (origin: string, profile: string, id: string) =>
    createHmac('sha256', key).update(JSON.stringify([origin, profile, id])).digest('hex');
}
