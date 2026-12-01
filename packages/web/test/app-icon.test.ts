// The built screen names its icons and the server serves each of them as an image, not as the page itself.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteStore } from "@swarm-board/core";
import { startServer } from "@swarm-board/server";
import { describe, expect, it } from "vitest";
import { DIST } from "./harness.ts";

describe("app icon", () => {
  it("serves the favicon and the home screen icon the page links to", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-web-icon-"));
    const store = await openSqliteStore(join(dir, "board.db"));
    const server = await startServer({ store, port: 0, staticDir: DIST });
    try {
      const html = readFileSync(join(DIST, "index.html"), "utf8");
      for (const rel of ["icon", "apple-touch-icon"]) {
        const href = html.match(new RegExp(`<link rel="${rel}"[^>]*href="([^"]+)"`))?.[1];
        expect(href, rel).toBeTruthy();
        const res = await fetch(new URL(href!, server.url));
        expect(res.headers.get("content-type"), rel).toBe("image/png");
        expect(Buffer.from(await res.arrayBuffer()).subarray(1, 4).toString()).toBe("PNG");
      }
    } finally {
      await server.close();
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
