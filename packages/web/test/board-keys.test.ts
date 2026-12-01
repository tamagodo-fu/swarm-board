// The keys of a decision: Esc closes the board's peek (what is on top of it first), and the main button shows
// and does what ⌘↵ does.
import type { Store } from "@swarm-board/core";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;
const detail = () => h.page.locator(tid("detail"));
const go = () => detail().locator(tid("go"));
const comment = () => detail().getByRole("textbox", { name: "コメント" });

async function seed(store: Store) {
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const t = await store.createTask(org.id, {
    title: "review",
    state: "Todo",
    definition: { outcome: "o", acceptance: ["a"], deliverableForm: "f" },
  });
  await store.claimTask(t.id, { agent: "claude-code" });
  await store.submitForReview(t.id, "claude-code", { output: { body: "draft" } });
}
const task = async () => (await h.store.listTasks((await h.store.getOrg("EX"))!.id))[0]!;
const state = async () => (await task()).state.name;

beforeEach(async () => {
  h = await open(seed);
  await h.page.goto(`${h.server.url}/ex/board?task=${(await task()).identifier}`);
  await detail().waitFor();
});
afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe("Esc on the board", () => {
  it("closes the task's card", async () => {
    await h.page.keyboard.press("Escape");

    await expect.poll(() => detail().count()).toBe(0);
    expect(new URL(h.page.url()).search).toBe("");
  });

  it("only leaves the comment field first, keeping what was typed", async () => {
    await comment().fill("half typed");
    await comment().press("Escape");

    expect(await comment().inputValue()).toBe("half typed");
    expect(await comment().evaluate((el) => el === document.activeElement)).toBe(false);

    await h.page.keyboard.press("Escape");
    await expect.poll(() => detail().count()).toBe(0);
  });

  it("closes the help over the card, not the card", async () => {
    await h.page.keyboard.press("?");
    await h.page.locator(tid("help")).waitFor();

    await h.page.keyboard.press("Escape");

    await expect.poll(() => h.page.locator(tid("help")).isVisible()).toBe(false);
    expect(await detail().count()).toBe(1);
  });

  it("closes an open menu of the card, not the card", async () => {
    await detail().getByRole("button", { name: "In Review" }).click();
    await h.page.getByRole("menu").waitFor();

    await h.page.keyboard.press("Escape");

    await expect.poll(() => h.page.getByRole("menu").isVisible()).toBe(false);
    expect(await detail().count()).toBe(1);
  });
});

describe("the main button", () => {
  it("shows its shortcut with a short label, which changes with a comment", async () => {
    expect(await go().getByRole("img", { name: /(Command|Control).*Enter/i }).count()).toBe(1);
    expect(await go().innerText()).toContain("完了");

    await comment().fill("直して");

    expect(await go().innerText()).toContain("修正");
  });

  it("⌘↵ does it from outside the comment field too", async () => {
    await h.page.keyboard.press("ControlOrMeta+Enter");

    await expect.poll(state).toBe("Done");
  });

  it.each(["ControlOrMeta+Enter", "Enter"])("%s sends the typed comment after the field is left", async (key) => {
    await comment().fill("直して");
    await comment().press("Escape");

    await h.page.keyboard.press(key);

    await expect.poll(state).toBe("In Progress");
  });
});
