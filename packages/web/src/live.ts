// SSE: re-read the ledger whenever it changes (CLI, runner, another tab).
import { api } from "./api.ts";
import { fail, refresh, S, set } from "./store.ts";

let stream: EventSource | null = null;
let pending: number | undefined;

export function connect(): void {
  stream?.close();
  if (!S.org) return;
  stream = api.stream(S.org.key);
  // re-read on (re)connect too: a change made before the stream opened sends no event
  stream.addEventListener("ready", () => (set({ live: true }), void refresh().catch(fail)));
  stream.addEventListener("change", () => {
    clearTimeout(pending);
    pending = window.setTimeout(() => void refresh().catch(fail), 50);
  });
  stream.onerror = () => set({ live: false });
}
