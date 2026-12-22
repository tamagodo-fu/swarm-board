// Every org at once on screen: one Inbox, each item marked with its org, each write in the org it is for.
import type { Store } from "@swarm-board/core";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";

const tid = (id: string) => `[data-testid="${id}"]`;
const DEF = { outcome: "一覧がある", acceptance: ["全部署を確認"], deliverableForm: "表" };
const SRC = [{ url: "https://example.com/a", title: "依頼" }];

let h: Harness;
const orgs: Record<string, string> = {};

/** A review waits in each org, and each has an initiative with the same key. */
async function seed(store: Store) {
  for (const key of ["EX", "FX"]) {
    const org = await store.createOrg({ key, name: key === "EX" ? "Example" : "Fixture" });
    orgs[key] = org.id;
    await store.ensureProject(org.id, `${key.toLowerCase()}-app`);
    await store.createInitiative(org.id, { name: `${key} の目標` });
    const t = await store.createTask(org.id, { title: `${key} の報告を出す`, definition: DEF, state: "Todo", attachments: SRC, initiative: "IN-1" });
    await store.claimTask(t.id, { agent: "codex" });
    await store.submitForReview(t.id, "codex", { output: { body: `${key} の報告です` } });
  }
}

beforeEach(async () => {
  h = await open(seed, { joined: true, landingDelayMs: 0 });
});
afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

const path = () => new URL(h.page.url()).pathname;
const marks = (scope: string) => h.page.locator(`${scope} ${tid("org-mark")}`).evaluateAll((els) => els.map((e) => e.getAttribute("data-org")));

describe("every org at once", () => {
  it("opens on one Inbox over all of them, each item with its org", async () => {
    await expect.poll(path).toBe("/all/inbox");
    await expect.poll(() => h.page.locator(tid("inbox-row")).count()).toBe(2);
    expect(await marks(tid("inbox-row"))).toEqual(["EX", "FX"]);
    expect(await marks(tid("current"))).toEqual(["EX"]);
    expect(await h.page.locator(tid("nav-queue")).textContent()).toContain("2");
  });

  it("decides on an item in its own org, then brings the next org's", async () => {
    await h.page.locator(`${tid("current")} ${tid("go")}`).click();
    await expect.poll(() => marks(tid("current"))).toEqual(["FX"]);
    expect((await h.store.getTask("EX-1"))!.state.name).toBe("Done");
    expect((await h.store.getTask("FX-1"))!.state.name).toBe("In Review");
  });

  it("shows one org alone when it is picked, without marks", async () => {
    await h.page.locator(`${tid("org-switch")} button`).click();
    await h.page.getByRole("menuitem", { name: /Fixture/ }).click();
    await expect.poll(path).toBe("/fx/inbox");
    await expect.poll(() => h.page.locator(tid("inbox-row")).count()).toBe(1);
    expect(await h.page.locator(tid("org-mark")).count()).toBe(0);
  });

  it("adds a task only once its org is picked", async () => {
    await h.page.locator(tid("nav-board")).click();
    await h.page.locator(`${tid("lane")}[data-col="define"] ${tid("add")}`).click();
    const form = h.page.locator(tid("add-form"));
    await form.getByPlaceholder("タイトル(何を作るか)").fill("新しい件");
    await form.getByPlaceholder("根拠の URL(Slack・議事録など)").fill("https://example.com/b");
    await h.page.locator(tid("add-ok")).click();
    expect(await h.store.getTask("FX-2")).toBeNull();
    await form.getByRole("combobox", { name: "Org" }).click();
    await h.page.getByRole("option", { name: "Fixture" }).click();
    await h.page.locator(tid("add-ok")).click();
    await expect.poll(async () => (await h.store.getTask("FX-2"))?.title).toBe("新しい件");
    expect((await h.store.getTask("FX-2"))!.project).toBe("fx-app");
    expect(await h.store.getTask("EX-2")).toBeNull();
  });

  it("tells apart initiatives that have the same key in two orgs", async () => {
    await h.page.locator(tid("nav-initiatives")).click();
    await expect.poll(() => h.page.locator(tid("initiative-row")).count()).toBe(2);
    await h.page.locator(tid("initiative-row")).getByText("FX の目標").click();
    await expect.poll(path).toBe("/all/initiatives/FX/IN-1");
    expect(await h.page.locator(tid("initiative-page")).textContent()).toContain("FX-1");
    expect(await h.page.locator(tid("initiative-page")).textContent()).not.toContain("EX-1");
    await h.page.locator(tid("update-add")).click();
    await h.page.locator(tid("update-form")).getByRole("textbox").fill("進んでいます");
    await h.page.locator(tid("update-save")).click();
    await expect.poll(async () => (await h.store.listInitiativeUpdates(orgs.FX!)).length).toBe(1);
    expect(await h.store.listInitiativeUpdates(orgs.EX!)).toEqual([]);
    await h.page.reload();
    await expect.poll(() => h.page.locator(tid("initiative-page")).textContent()).toContain("進んでいます");
  });
});
