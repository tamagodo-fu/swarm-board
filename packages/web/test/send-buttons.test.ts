// A review whose output names a send: two ways to approve, the org's default first, and what each one does.
import type { Store } from "@swarm-board/core";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;
const current = () => h.page.locator(tid("current"));

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

const SEND = "PR #1 の review を comment として submit する";

async function seed(store: Store) {
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const t = await store.createTask(org.id, {
    title: "review",
    state: "Todo",
    attachments: [{ url: "https://example.com/pr/1", title: "PR" }],
    definition: { outcome: "o", acceptance: ["a"], deliverableForm: "f" },
  });
  await store.claimTask(t.id, { agent: "claude-code" });
  await store.submitForReview(t.id, "claude-code", { output: { body: "draft", send: SEND } });
}
const task = async () => (await h.store.listTasks((await h.store.getOrg("EX"))!.id))[0]!;
const state = async () => (await task()).state.name;

async function start(sends: boolean) {
  h = await open(seed, { sendsOnApproval: () => sends });
  await current().waitFor();
}

describe.each([
  [true, "承認して送る", "承認だけ(自分で送る)", "In Progress", "Done"],
  [false, "承認だけ(自分で送る)", "承認して送る", "Done", "In Progress"],
])("the org sends on approval: %s", (sends, main, other, mainState, otherState) => {
  it("the main button follows the setting", async () => {
    await start(sends);
    expect(await current().locator(tid("go")).innerText()).toContain(main);
    expect(await current().locator(tid("go-other")).innerText()).toContain(other);

    await current().locator(tid("go")).click();

    await expect.poll(state).toBe(mainState);
  });

  it("the other button does the opposite", async () => {
    await start(sends);
    await current().locator(tid("go-other")).click();
    await expect.poll(state).toBe(otherState);
  });
});

describe("a Done task nobody sent", () => {
  it("keeps what to send and says to send it yourself", async () => {
    await start(false);
    await current().locator(tid("go")).click();
    await expect.poll(state).toBe("Done");

    await h.page.goto(`${h.server.url}/ex/board?task=${(await task()).identifier}`);

    await expect.poll(() => h.page.locator("body").innerText()).toContain(`自分で送ってください: ${SEND}`);
  });
});
