// Runs `sb` in-process against an in-memory SQLite store.
import { afterEach } from "vitest";
import { openSqliteStore, type Store, type StoreOptions } from "@swarm-board/core";
import { runCli } from "../src/index.ts";

const opened: Store[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.close();
});

export async function board(env: Record<string, string> = {}, opts: StoreOptions = {}) {
  const store = await openSqliteStore(":memory:", opts);
  opened.push(store);
  const org = await store.createOrg({ key: "EX", name: "Example" });
  async function sb(argv: string[], opts: { stdin?: string } = {}) {
    let stdout = "";
    let stderr = "";
    const code = await runCli(argv, {
      store,
      env,
      stdout: (s) => (stdout += s),
      stderr: (s) => (stderr += s),
      readStdin: async () => opts.stdin ?? "",
      pollMs: 10,
    });
    return { code, stdout, stderr, json: () => JSON.parse(stdout) };
  }
  return { store, org, sb };
}

export const DEF = { outcome: "a reply", acceptance: ["says yes"], deliverableForm: "slack reply" };
export const ATT = [{ url: "https://example.com/thread", title: "the thread" }];
