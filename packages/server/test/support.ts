import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteStore, type Store } from "@swarm-board/core";
import { createApp, type AppOptions } from "../src/index.ts";

export const DEF = { outcome: "一覧がある", acceptance: ["全部署を確認"], deliverableForm: "スプレッドシート" };
export const SRC = [{ url: "https://example.slack.com/archives/C1/p1", title: "Slack #x", quote: "お願いします" }];

/** A real app on a temp SQLite file. */
export async function makeApp(opts: Partial<AppOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sb-server-"));
  const store: Store = await openSqliteStore(join(dir, "board.db"), { landingDelayMs: 0 });
  const app = createApp({ store, ...opts });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const cleanup = async () => {
    app.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { app, store, call, cleanup };
}
