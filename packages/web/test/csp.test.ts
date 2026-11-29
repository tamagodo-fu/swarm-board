// Text and files an agent wrote must not make the person's browser call out: no outside image in the output, and
// an attached HTML report cannot fetch or navigate its frame elsewhere.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";

let h: Harness;
let outside: Server;
let dir: string;
const hits: string[] = [];

afterAll(async () => {
  await h?.close();
  await closeBrowser();
  outside?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("what an agent wrote cannot call out from the screen", () => {
  it("loads no outside image, and lets an attached report run its own script without reaching anyone", async () => {
    dir = mkdtempSync(join(tmpdir(), "sb-web-csp-"));
    outside = createServer((req, res) => (hits.push(req.url ?? ""), res.end("ok")));
    await new Promise<void>((r) => outside.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
    h = await open(
      async (store) => {
        const org = await store.createOrg({ key: "EX", name: "Example" });
        const t = await store.createTask(org.id, { title: "x", definition: { outcome: "o", acceptance: ["c"], deliverableForm: "f" }, state: "Todo", attachments: [{ url: "https://example.com/a", title: "a" }] });
        await store.claimTask(t.id, { agent: "claude-code" });
        mkdirSync(join(dir, t.id), { recursive: true });
        writeFileSync(
          join(dir, t.id, "r.html"),
          `<h1 id=x>report</h1><img src="${url}/img-in-html"><script>fetch("${url}/fetch").catch(()=>{});document.getElementById("x").textContent="ran";setTimeout(()=>{location="${url}/navigate"},50)</script>`,
        );
        await store.submitForReview(t.id, "claude-code", { output: { body: `![d](${url}/img-in-markdown)\n\n本文`, artifacts: [{ file: "r.html", title: "r.html" }] } });
      },
      { artifactsDir: dir },
    );
    await h.page.locator('[data-testid="current"] [data-testid="artifact-html"]').waitFor();
    // Long enough for the script's delayed navigation to be tried.
    await h.page.waitForTimeout(800);

    expect(hits).toEqual([]);
    expect(h.errors.join("\n")).toContain("Content Security Policy");
  });
});
