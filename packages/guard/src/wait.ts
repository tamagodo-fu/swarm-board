import type { Ask, Store } from "@swarm-board/core";

/** Polls the ledger until the human answers `askId`. Null when `timeoutMs` passes first, or `stop` turns true. */
export async function waitForAnswer(store: Store, askId: string, pollMs: number, timeoutMs: number, stop: () => boolean = () => false): Promise<Ask | null> {
  const deadline = Date.now() + timeoutMs;
  while (!stop()) {
    const ask = await store.getAsk(askId);
    if (ask && ask.status !== "open") return ask;
    if (Date.now() >= deadline) return null;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return null;
}
