import { Worker } from 'node:worker_threads';
import type { SourceConfig } from '../sources/contracts.mjs';

export class RefreshLoop {
  private pending?: Promise<boolean>;
  private worker?: Worker;
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;
  private paused = false;
  failed = false;
  get busy() { return this.pending !== undefined; }

  constructor(private path: string, private sources: readonly SourceConfig[],private committed?:()=>void) {}

  activate(inForeground: () => boolean, intervalMs = 60_000) {
    if (this.stopped || this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => { if (inForeground()) void this.refresh(); }, intervalMs);
    this.timer.unref();
  }

  refresh(): Promise<boolean> {
    if (this.pending) return this.pending;
    if (this.stopped || this.paused || !this.sources.length) return Promise.resolve(true);
    this.pending = new Promise<boolean>((resolve) => {
      let received = false;
      try {
        const worker = new Worker(new URL('./scan-worker.mjs', import.meta.url), {
          workerData: { path: this.path, sources: this.sources },
        });
        this.worker = worker;
        worker.once('message', (value) => { received = value?.ok === true; });
        worker.once('error', () => resolve(false));
        worker.once('exit', (code) => resolve(code === 0 && received));
      } catch {
        resolve(false);
      }
    }).then((ok) => {
      this.failed = !ok;
      this.pending = undefined;
      this.worker = undefined;
      if(ok&&!this.stopped&&!this.paused)try{this.committed?.();}catch{/* a reminder must never break indexing */}
      return ok;
    });
    return this.pending;
  }

  async quiesce() {
    this.paused = true;
    const flight = this.pending;
    if (this.worker) await this.worker.terminate();
    await flight;
  }
  replaceSources(sources: readonly SourceConfig[]) {
    this.sources = sources;
    this.paused = false;
    this.failed = false;
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.worker) void this.worker.terminate().catch(() => {});
  }
}
