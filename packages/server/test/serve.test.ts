import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteStore } from "@swarm-board/core";
import { describe, expect, it } from "vitest";
import { startServer } from "../src/index.ts";

describe("startServer", () => {
  it("listens on 127.0.0.1 only, serves the API and the built web (with SPA fallback)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-serve-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>swarm-board</title>");
    const store = await openSqliteStore(join(dir, "board.db"));
    await store.createOrg({ key: "EX", name: "Example" });
    const server = await startServer({ store, port: 0, staticDir: dir });
    try {
      expect(server.host).toBe("127.0.0.1");
      const api = await fetch(`${server.url}/api/orgs`);
      expect(((await api.json()) as Array<{ key: string }>).map((o: { key: string }) => o.key)).toEqual(["EX"]);
      const page = await fetch(`${server.url}/board`);
      expect(await page.text()).toContain("<title>swarm-board</title>");
      expect(page.headers.get("content-security-policy")).toContain("img-src 'self' data:");
      expect((await fetch(`${server.url}/api/nope`)).status).toBe(404);
    } finally {
      await server.close();
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
