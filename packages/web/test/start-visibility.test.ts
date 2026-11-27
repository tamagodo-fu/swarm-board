// After a go, the Inbox line under your decision says whether the task started or where it waits (the
// runner's line file), and follows it live. 今すぐ進める is offered in the peek, and under a go that asked for haste.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { writeStartQueue } from "@swarm-board/cli";
import type { Store, Task } from "@swarm-board/core";
import { closeBrowser, open, type Harness } from "./harness.ts";

/** One org with one definition waiting for your go. */
async function seed(store: Store): Promise<void> {
  const ex = await store.createOrg({ key: "EX", name: "Example" });
  await store.createTask(ex.id, {
    title: "請求の基盤の定義",
    project: "example-hub",
    attachments: [{ url: "https://example.com/src", title: "src" }],
    definition: { outcome: "o", acceptance: ["c"], deliverableForm: "f" },
  });
}

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;
afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

const later = () => new Date(Date.now() + 60_000).toISOString();

/** Opens the Inbox and goes on the current definition with `comment`. Returns the task. */
async function goOnCurrent(stateDir: string, comment: string): Promise<Task> {
  h = await open(seed, { stateDir });
  const page = h.page;
  const ref = await page.locator(tid("ref")).textContent();
  const task = (await h.store.getTask(ref!.split(" ")[0]!))!;
  await page.locator(tid("current")).getByRole("textbox", { name: "コメント" }).fill(comment);
  await page.locator(tid("current")).locator(tid("go")).click();
  await page.locator(tid("done-line"), { hasText: task.identifier }).waitFor();
  return task;
}

describe("start visibility in the Inbox", () => {
  it("shows 「起動待ち: N 番目」 under the go, then 「起動しました」 once the runner starts it", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "sb-web-state-"));
    const task = await goOnCurrent(stateDir, "進めて");
    const line = h.page.locator(tid("done-line"), { hasText: task.identifier }).locator(tid("start-line"));
    await expect.poll(() => line.textContent()).toContain("runner の次の確認");

    writeStartQueue(stateDir, {
      org: "EX", at: later(), maxConcurrent: 4,
      running: ["EX-91", "EX-92", "EX-93", "EX-94"].map((identifier, i) => ({ taskId: `x${i}`, identifier, agent: "claude-code", tab: null, workspace: null })),
      waiting: [{ taskId: "other", identifier: "EX-90", position: 1, reason: "capacity" }, { taskId: task.id, identifier: task.identifier, position: 2, reason: "capacity" }],
    });
    await expect.poll(() => line.textContent()).toContain("起動待ち: 2 番目(同時 4 本が動作中: EX-91, EX-92, EX-93, EX-94)");
    // a plain go does not offer 今すぐ in the chat
    expect(await line.locator(tid("start-now")).count()).toBe(0);

    await h.store.claimTask(task.id, { agent: "codex" });
    writeStartQueue(stateDir, { org: "EX", at: later(), maxConcurrent: 4, running: [{ taskId: task.id, identifier: task.identifier, agent: "codex", tab: "w9:t5", workspace: "w9" }], waiting: [] });
    await expect.poll(() => line.textContent()).toContain("起動しました(herdr の tab w9:t5 · codex)");
  });

  it("offers 今すぐ進める (one click) under a go whose comment asks for haste; the click puts the task first", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "sb-web-state-"));
    const task = await goOnCurrent(stateDir, "これかなり急ぎで進めたい");
    const line = h.page.locator(tid("done-line"), { hasText: task.identifier }).locator(tid("start-line"));
    // nothing changes on its own
    expect((await h.store.getTask(task.id))!.labels).not.toContain("今すぐ");

    await line.locator(tid("start-now")).waitFor();
    if (process.env.SB_SHOTS) await h.page.screenshot({ path: join(process.env.SB_SHOTS, "haste.png") });
    await line.locator(tid("start-now")).click();

    await expect.poll(async () => (await h.store.getTask(task.id))!.labels).toContain("今すぐ");
    expect((await h.store.getTask(task.id))!.priority).toBe(1);
    await expect.poll(() => line.locator(tid("start-now")).count()).toBe(0);
  });

  it("shows the start line and 今すぐ進める in the task's peek (board)", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "sb-web-state-"));
    const task = await goOnCurrent(stateDir, "");
    writeStartQueue(stateDir, { org: "EX", at: later(), maxConcurrent: 1, running: [{ taskId: "x", identifier: "EX-90", agent: "codex", tab: null, workspace: null }], waiting: [{ taskId: task.id, identifier: task.identifier, position: 1, reason: "capacity" }] });
    await h.page.locator(tid("nav-board")).click();
    await h.page.locator(`${tid("card")}[data-key="${task.identifier}"]`).click();
    const line = h.page.locator(tid("detail")).locator(tid("start-line"));
    await expect.poll(() => line.textContent()).toContain("起動待ち: 1 番目(同時 1 本が動作中: EX-90)");
    if (process.env.SB_SHOTS) await h.page.screenshot({ path: join(process.env.SB_SHOTS, "peek.png") });

    await line.locator(tid("start-now")).click();

    await expect.poll(async () => (await h.store.getTask(task.id))!.labels).toContain("今すぐ");
  });
});
