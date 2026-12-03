// A resubmitted output shows what changed since the previous submission; a first one shows no diff.
import type { Store } from "@swarm-board/core";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;
const DEF = { outcome: "o", acceptance: ["c"], deliverableForm: "f" };

const submit = async (store: Store, id: string, body: string) => {
  await store.submitForReview(id, "claude-code", { output: { body } });
  await store.comment(id, `最終出力(提出) · run 0123abcd\n\n${body}`, { kind: "agent", name: "claude-code" });
};

const start = async (submissions: string[]) => {
  h = await open(async (store) => {
    const org = await store.createOrg({ key: "EX", name: "Example" });
    const t = await store.createTask(org.id, { title: "r", definition: DEF, state: "Todo" });
    await store.claimTask(t.id, { agent: "claude-code" });
    for (const [i, body] of submissions.entries()) {
      if (i) {
        await store.act(t.id, "go", { comment: "直して" });
        await store.claimTask(t.id, { agent: "claude-code" });
      }
      await submit(store, t.id, body);
    }
  });
  const task = (await h.store.listTasks((await h.store.getOrg("EX"))!.id))[0]!;
  await h.page.goto(`${h.server.url}/ex/board?task=${task.identifier}`);
  return h.page.locator(tid("detail"));
};

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe("the output's diff from the previous submission", () => {
  it("marks added and removed lines, in words and marks too", async () => {
    const detail = await start(["- 一\n- 二\n- 三", "- 一\n- 二を直した\n- 三\n- 四"]);
    const diff = detail.locator(tid("output-diff"));
    await diff.waitFor();
    const added = await diff.locator('[data-diff="added"]').allInnerTexts();
    const removed = await diff.locator('[data-diff="removed"]').allInnerTexts();
    expect(added.map((s) => s.replace(/\s+/g, " ").trim())).toEqual(["＋ - 二を直した", "＋ - 四"]);
    expect(removed.map((s) => s.replace(/\s+/g, " ").trim())).toEqual(["－ - 二"]);
    expect(await diff.innerText()).toContain("足した 2 行・消した 1 行");
    await diff.getByRole("button", { name: "全文を読む" }).click();
    await expect.poll(() => detail.locator(tid("output-diff")).count()).toBe(0);
  });

  it("shows no diff for a first submission", async () => {
    const detail = await start(["- 一"]);
    await detail.getByText("output(届く形のまま)").waitFor();
    expect(await detail.locator(tid("output-diff")).count()).toBe(0);
  });
});
