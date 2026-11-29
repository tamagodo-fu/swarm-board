// The output's artifacts shown in place, and the comments you write with a decision kept in the history.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Store } from "@swarm-board/core";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const DEF = { outcome: "o", acceptance: ["c"], deliverableForm: "f" };

let h: Harness;
let dir: string;
let taskId: string;
const tid = (id: string) => `[data-testid="${id}"]`;

async function seed(store: Store) {
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const t = await store.createTask(org.id, { title: "LP の改修", definition: DEF, state: "Todo", attachments: [{ url: "https://example.com/a", title: "a" }] });
  taskId = t.id;
  await store.claimTask(t.id, { agent: "claude-code" });
  mkdirSync(join(dir, "artifacts", t.id), { recursive: true });
  writeFileSync(join(dir, "artifacts", t.id, "r1-shot.png"), PNG);
  writeFileSync(join(dir, "artifacts", t.id, "r1-report.html"), "<h1 id=x>report</h1><script>document.getElementById('x').textContent = 'ran: ' + (function(){try{return localStorage.length}catch(e){return 'no storage'}})()</script>");
  await store.submitForReview(t.id, "claude-code", {
    output: {
      body: "## 変えたところ\n- ヒーローの画像",
      artifacts: [{ file: "r1-shot.png", title: "shot.png" }, { file: "r1-report.html", title: "report.html" }, { url: "https://example.com/pr/1", title: "PR" }],
    },
  });
  await store.comment(t.id, "最終出力(提出) · run 0123abcd\n\n## 変えたところ\n- ヒーローの画像", { kind: "agent", name: "claude-code" });
}

const start = async () => {
  dir = mkdtempSync(join(tmpdir(), "sb-web-art-"));
  h = await open(seed, { artifactsDir: join(dir, "artifacts") });
  return h.page;
};

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
  rmSync(dir, { recursive: true, force: true });
});
afterAll(closeBrowser);

describe("the output's artifacts", () => {
  it("shows the screenshot (enlarges on click), the HTML in a sandboxed frame, the link, and the body formatted", async () => {
    const page = await start();
    const card = page.locator(tid("current"));
    await card.locator(tid("artifacts")).waitFor();

    const img = card.locator(`${tid("artifact-image")} img`);
    await expect.poll(() => img.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth)).toBe(1);
    const frame = card.locator(tid("artifact-html"));
    expect(await frame.getAttribute("sandbox")).toBe("allow-scripts");
    // its script runs, but in a sandbox with no access to the board's storage
    await expect.poll(() => page.frameLocator(tid("artifact-html")).locator("#x").textContent()).toBe("ran: no storage");
    expect(await card.locator(tid("artifact-link")).getAttribute("href")).toBe("https://example.com/pr/1");
    // the heading that opens the body is the first point of the decision, the list under it stays formatted
    expect(await card.locator(tid("decision")).innerText()).toContain("変えたところ");
    expect(await card.getByRole("listitem").filter({ hasText: "ヒーローの画像" }).count()).toBe(1);

    await card.locator(tid("artifact-image")).click();
    await expect.poll(() => page.getByRole("dialog").count()).toBeGreaterThan(0);
  });

  it("the history shows the agent's final output under its run", async () => {
    const page = await start();
    await page.locator(tid("current")).getByText("経緯を開く").click();
    const line = page.locator(tid("history-line")).filter({ hasText: "run 0123abcd" });
    await line.waitFor();
    expect(await line.locator("h1, h2, h3, h4").filter({ hasText: "変えたところ" }).count()).toBe(1);
    // the task's detail shows the artifacts too
    const detail = page.locator(tid("detail"));
    expect(await detail.locator(tid("artifact-image")).count()).toBe(1);
    expect(await detail.locator(tid("artifact-html")).count()).toBe(1);
  });
});

describe("a decision's comment", () => {
  it("棄却 with a comment keeps it in the task's history", async () => {
    const page = await start();
    const card = page.locator(tid("current"));
    await card.getByPlaceholder("コメント(任意)").fill("画像が古い");
    await card.getByRole("button", { name: "棄却" }).click();

    await expect.poll(async () => (await h.store.listEvents(taskId)).filter((e) => e.type === "comment" && e.actor.kind === "human").map((e) => e.body)).toEqual(["画像が古い"]);
    await page.locator(tid("task-row")).first().click();
    await expect.poll(() => page.locator(tid("history-line")).filter({ hasText: "画像が古い" }).count()).toBe(1);
  });
});
