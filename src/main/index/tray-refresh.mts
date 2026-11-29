import type { DatabaseSync } from 'node:sqlite';
import { record } from '../sources/contracts.mjs';

/** This is a scheduling preference, not a grant. The worker's approved source list stays authoritative. */
export class TrayRefresh {
  constructor(private db: DatabaseSync) {}
  enabled() {
    return this.db.prepare("SELECT value FROM workspace_meta WHERE key='tray-index-refresh'").get()?.value==='1';
  }
  mayTick(mainWindowVisible: boolean) {
    return mainWindowVisible || this.enabled();
  }
  set(command: unknown) {
    const input=record(command);
    if(input?.op!=='set-tray-refresh'||typeof input.enabled!=='boolean'||Object.keys(input).length!==2)
      throw new Error('Invalid tray index preference');
    this.db.prepare("INSERT INTO workspace_meta VALUES('tray-index-refresh',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(input.enabled?'1':'0');
  }
}
