// Change feed for the screen. Each watched org is polled for its latest event number (`latestSeq`), which the
// core moves on every change in the org. This catches writes from the CLI, runner, Chief of Staff and other servers.
// `extra` adds what changes outside the ledger (the runner's start line file).
import type { Store } from "@swarm-board/core";

type Listener = () => void;

interface Watch {
  listeners: Set<Listener>;
  last: string | null;
  timer: NodeJS.Timeout;
}

export class Live {
  private readonly watches = new Map<string, Watch>();
  private readonly store: Store;
  private readonly pollMs: number;
  private readonly extra: (orgId: string) => Promise<string>;
  constructor(store: Store, pollMs: number, extra: (orgId: string) => Promise<string> = async () => "") {
    this.store = store;
    this.pollMs = pollMs;
    this.extra = extra;
  }

  private async version(orgId: string): Promise<string> {
    return `${await this.store.latestSeq(orgId)}|${await this.extra(orgId)}`;
  }

  /** Compare with the last event number and notify on change. */
  async check(orgId: string): Promise<void> {
    const w = this.watches.get(orgId);
    if (!w) return;
    const seq = await this.version(orgId).catch(() => w.last);
    if (seq === w.last) return;
    w.last = seq;
    for (const l of w.listeners) l();
  }

  async checkAll(): Promise<void> {
    await Promise.all([...this.watches.keys()].map((id) => this.check(id)));
  }

  async subscribe(orgId: string, listener: Listener): Promise<() => void> {
    let w = this.watches.get(orgId);
    if (!w) {
      const fresh: Watch = { listeners: new Set(), last: null, timer: setInterval(() => void this.check(orgId), this.pollMs) };
      this.watches.set(orgId, fresh);
      fresh.last = await this.version(orgId);
      w = fresh;
    }
    w.listeners.add(listener);
    return () => {
      const cur = this.watches.get(orgId);
      if (!cur) return;
      cur.listeners.delete(listener);
      if (cur.listeners.size === 0) {
        clearInterval(cur.timer);
        this.watches.delete(orgId);
      }
    };
  }

  close(): void {
    for (const w of this.watches.values()) clearInterval(w.timer);
    this.watches.clear();
  }
}
