// A permission request is the same card in the Inbox and in the task's view, and one answer takes it off both.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { Store } from "@swarm-board/core";
import { closeBrowser, open, type Harness } from "./harness.ts";

let h: Harness;
let taskId = "";
let askId = "";
const tid = (id: string) => `[data-testid="${id}"]`;

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

async function seed(store: Store) {
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const t = await store.createTask(org.id, {
    title: "お礼を送る",
    state: "Todo",
    initiative: "room/KR1-1",
    definition: { outcome: "送った", acceptance: ["届く"], deliverableForm: "Slack" },
    attachments: [{ url: "https://example.com/source", title: "source" }],
  });
  await store.claimTask(t.id, { agent: "claude-code" });
  const payload = { tool_name: "mcp__slack__slack_send_message", tool_input: { channel_id: "C1", message: "送る本文です" } };
  askId = (await store.openAsk(t.id, { agent: "claude-code", kind: "permission", payload })).id;
  taskId = t.id;
}

async function start() {
  h = await open(seed);
  await h.page.locator(tid("current")).waitFor();
  return h.page;
}

async function openTaskView() {
  await h.page.locator(tid("nav-board")).click();
  await h.page.locator(tid("card")).filter({ hasText: "お礼を送る" }).click();
  const detail = h.page.locator(tid("detail"));
  await detail.locator(tid("decision")).waitFor();
  return detail;
}

describe("a permission request on the screen", () => {
  it("shows what would be sent in the task's view, with allow and don't allow", async () => {
    await start();
    const detail = await openTaskView();
    const card = await detail.locator(tid("decision")).textContent();
    expect(card).toContain("C1");
    expect(card).toContain("送る本文です");
    expect(await detail.getByRole("button", { name: "許可する" }).count()).toBe(1);
    expect(await detail.getByRole("button", { name: "許可しない" }).count()).toBe(1);
  });

  it("allowed in the task's view: gone there and in the Inbox", async () => {
    const page = await start();
    const detail = await openTaskView();
    await detail.getByRole("button", { name: "許可する" }).click();
    await expect.poll(async () => (await h.store.getAsk(askId))!.status).toBe("allowed");
    await expect.poll(() => detail.locator(tid("decision")).count()).toBe(0);
    await page.locator(tid("nav-queue")).click();
    await expect.poll(() => page.locator(tid("current")).count()).toBe(0);
  });

  it("answered in the agent's pane: gone from the task's view without a reload", async () => {
    await start();
    const detail = await openTaskView();
    await h.store.closeAskFromPane(askId, "denied");
    await expect.poll(() => detail.locator(tid("decision")).count()).toBe(0);
    expect((await h.store.getTask(taskId))!.asks[0]!.status).toBe("denied");
  });
});
