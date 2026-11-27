import { SHORTCUTS } from '../shared/desktop.js';
import type { Shortcut, ShortcutStatus } from '../shared/desktop.js';
import type { DatabaseSync } from 'node:sqlite';

export type ShortcutPort = {
  register: (shortcut: string, handler: () => void) => boolean;
  unregister: (shortcut: string) => void;
};

export function isShortcut(input: unknown): input is Shortcut {
  return typeof input === 'string' && SHORTCUTS.some((key) => key === input);
}

export class HandShortcut {
  private active: Shortcut | null = null;
  private preferred: Shortcut;
  private conflict = false;
  constructor(private db: DatabaseSync, private port: ShortcutPort, private open: () => void) {
    const saved = db.prepare("SELECT value FROM workspace_meta WHERE key='hand-shortcut'").get()?.value;
    this.preferred = isShortcut(saved) ? saved : SHORTCUTS[0];
    this.trySet(this.preferred, false);
  }
  status(): ShortcutStatus {
    return { active: this.active, preferred: this.preferred, conflict: this.conflict };
  }
  trySet(next: Shortcut, persist = true) {
    this.preferred = next;
    if (next !== this.active) {
      try { this.conflict = !this.port.register(next, this.open); }
      catch { this.conflict = true; }
      if (this.conflict) return this.status();
      if (this.active) this.port.unregister(this.active);
      this.active = next;
    }
    this.conflict = false;
    if (persist) this.db.prepare("INSERT INTO workspace_meta VALUES ('hand-shortcut',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(next);
    return this.status();
  }
  stop() { if (this.active) this.port.unregister(this.active); }
}
