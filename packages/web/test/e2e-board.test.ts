import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";
import { seed, type Seeded } from "./seed.ts";

let h: Harness;
let s: Seeded;
const start = async () => {
  h = await open(async (store) => (s = await seed(store)));
  return h.page;
};
const stateOf = async (identifier: string) => (await h.store.getTask(identifier))!.state.name;
const tid = (id: string) => `[data-testid="${id}"]`;
const card = (key: string) => h.page.locator(`${tid("card")}[data-key="${key}"]`);
const lane = (col: string) => h.page.locator(`${tid("lane")}[data-col="${col}"]`);
const go = (v: "board" | "initiatives" | "pulse" | "queue") => h.page.locator(tid(`nav-${v}`)).click();

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe("Board", () => {
  it("dragging a card changes its state in the ledger", async () => {
    const page = await start();
    await go("board");
    await card(s.def1).waitFor();

    await card(s.def1).dragTo(lane("backlog"));

    await expect.poll(() => stateOf(s.def1)).toBe("Backlog");
    await expect.poll(() => lane("backlog").locator(`${tid("card")}[data-key="${s.def1}"]`).count()).toBe(1);
    void page;
  });

  it("the state button on a card moves it, and z undoes the move", async () => {
    const page = await start();
    await go("board");
    await card(s.def1).getByRole("button", { name: "Draft" }).click();
    await page.getByRole("menuitem", { name: "On Hold" }).click();

    await expect.poll(() => stateOf(s.def1)).toBe("Backlog");
    await expect.poll(() => lane("backlog").locator(`${tid("card")}[data-key="${s.def1}"]`).count()).toBe(1);
    expect(await page.locator(tid("detail")).count()).toBe(0); // picking a state does not open the card

    await page.keyboard.press("z");
    await expect.poll(() => stateOf(s.def1)).toBe("Triage");
  });

  it("the state button works from the keyboard", async () => {
    const page = await start();
    await go("board");
    await card(s.def2).getByRole("button", { name: "Draft" }).focus();
    await page.keyboard.press("Enter");
    // the menu moves focus to its first item a frame after it opens; a key pressed before that goes to the button
    const todo = page.getByRole("menuitem", { name: "Todo" });
    await expect.poll(() => todo.evaluate((el) => el === document.activeElement)).toBe(true);
    await page.keyboard.press("End"); // the usual three, then In Progress, In Review, Done: the last one
    await page.keyboard.press("Enter");

    await expect.poll(() => stateOf(s.def2)).toBe("Done");
  });

  it("a drop off the usual route moves the card: In Progress placed by hand starts no agent", async () => {
    const page = await start();
    await go("board");
    await card(s.def1).dragTo(lane("doing"));

    await expect.poll(() => stateOf(s.def1)).toBe("In Progress");
    await expect.poll(() => lane("doing").locator(`${tid("card")}[data-key="${s.def1}"]`).count()).toBe(1);
    await expect.poll(() => page.getByText("agent は起こしません").count()).toBe(1);
    expect((await h.store.listClaimable(s.orgId)).map((t) => t.identifier)).not.toContain(s.def1);
  });

  it("a running card dragged away is taken from its agent", async () => {
    const page = await start();
    await go("board");
    await card(s.ask).dragTo(lane("backlog"));

    await expect.poll(() => stateOf(s.ask)).toBe("Backlog");
    expect((await h.store.getTask(s.ask))!.lease).toBeNull();
    await expect.poll(() => page.getByText("agent は止めました").count()).toBe(1);
  });

  it("a card in review dragged to In Progress is sent back without asking for a comment", async () => {
    const page = await start();
    await go("board");
    await card(s.review).dragTo(lane("doing"));

    await expect.poll(() => stateOf(s.review)).toBe("In Progress");
    await expect.poll(() => page.getByText("差し戻しました").count()).toBe(1);
  });

  it("a task without a definition goes to Todo, and one put in review without an output says so", async () => {
    const page = await start();
    await go("board");
    const c = page.locator(tid("card"), { hasText: "顧客データの権限方針" }); // Triage, no definition yet
    const key = (await c.getAttribute("data-key"))!;
    await c.getByRole("button", { name: "Draft" }).click();
    await page.getByRole("menuitem", { name: "Todo" }).click();
    await expect.poll(() => stateOf(key)).toBe("Todo");

    await card(key).dragTo(lane("review"));
    await expect.poll(() => stateOf(key)).toBe("In Review");
    await card(key).click();
    await expect.poll(() => page.locator(tid("detail")).getByText("output はありません").count()).toBeGreaterThan(0);
  });

  it("a Done card dragged back to Todo is Todo again", async () => {
    const page = await start();
    await go("board");
    const done = lane("done").locator(tid("card")).first();
    const key = (await done.getAttribute("data-key"))!;
    expect(await stateOf(key)).toBe("Done");

    await done.dragTo(lane("todo"));

    await expect.poll(() => stateOf(key)).toBe("Todo");
    await expect.poll(() => page.getByText("完了を取り消して Todo に戻しました").count()).toBe(1);
  });

  it("the peek's Status is the same state button", async () => {
    const page = await start();
    await go("board");
    await card(s.def1).click();
    const detail = page.locator(tid("detail"));
    await detail.getByRole("button", { name: "Draft" }).click();
    await page.getByRole("menuitem", { name: "Todo" }).click();

    await expect.poll(() => stateOf(s.def1)).toBe("Todo");
  });

  it("a card shows ID, priority and title, with only the initiative and the agent below; the rest is in the peek", async () => {
    const page = await start();
    await go("board");
    const c = card(s.def1);
    await c.waitFor();

    expect(await c.textContent()).toContain(s.def1);
    expect(await c.locator(tid("card-title")).textContent()).toBe("契約書の確認支援: 最初のチームの担当者との初回打ち合わせを設定する");
    expect(await c.textContent()).not.toContain("法務の A さんから");

    await c.click();
    const detail = page.locator(tid("detail"));
    await expect.poll(() => detail.textContent()).toContain("法務の A さんから");
  });

  it("Canceled is folded to a count in the Board", async () => {
    const page = await start();
    await h.store.act((await h.store.getTask(s.def2))!.id, "archive");
    await go("board");

    await expect.poll(() => page.locator(tid("canceled-count")).textContent()).toContain("1");
    expect(await card(s.def2).count()).toBe(0);
    await expect.poll(() => lane("done").locator(tid("card")).count()).toBe(2);
  });

  it("a long On Hold lane shows 10 and the full count, and opens the rest on request", async () => {
    const page = await start();
    for (let i = 0; i < 12; i++) await h.store.createTask(s.orgId, { title: `寝かせたタスク ${i}`, state: "Backlog" });
    const total = (await h.store.listTasks(s.orgId)).filter((t) => t.state.name === "Backlog").length;
    await go("board");
    const cards = lane("backlog").locator(tid("card"));

    await expect.poll(() => cards.count()).toBe(10);
    await lane("backlog").locator(tid("more")).click();
    await expect.poll(() => cards.count()).toBe(total);
    await lane("backlog").locator(tid("more")).click();
    await expect.poll(() => cards.count()).toBe(10);
  });

  it("List shows the same tasks as rows grouped by state, and opens the same peek", async () => {
    const page = await start();
    await go("board");
    await page.locator(tid("layout-list")).click();

    const group = page.locator(`${tid("group")}[data-col="define"]`);
    await expect.poll(() => group.locator(tid("row")).count()).toBe(3);
    await group.locator(`${tid("row")}[data-key="${s.def1}"]`).click();
    await expect.poll(() => page.locator(tid("detail")).textContent()).toContain(s.def1);
  });

  it("+ adds a task without an initiative (chores have none)", async () => {
    const page = await start();
    await go("board");
    const before = (await h.store.listTasks(s.orgId)).length;
    await lane("define").locator(tid("add")).click();
    const form = page.locator(tid("add-form"));
    await form.getByRole("textbox", { name: "タイトル" }).fill("新しいタスク");
    await form.getByRole("textbox", { name: "根拠の URL" }).fill("https://example.slack.com/archives/C9/p9");

    await form.locator(tid("add-ok")).click();
    await expect.poll(async () => (await h.store.listTasks(s.orgId)).length).toBe(before + 1);
    await expect.poll(() => lane("define").locator(tid("card"), { hasText: "新しいタスク" }).count()).toBe(1);
  });

  it("shows changes made outside the screen (CLI, runner) without reloading", async () => {
    await start();
    await go("board");
    await card(s.def2).waitFor();

    await h.store.move(s.def2, "Backlog");

    await expect.poll(() => lane("backlog").locator(`${tid("card")}[data-key="${s.def2}"]`).count()).toBe(1);
  });

  it("says when an instruction became the answer to a question the agent asked meanwhile", async () => {
    const page = await start();
    await go("board");
    const c = page.locator(tid("card"), { hasText: "3 チームの試行" });
    await c.click();
    const detail = page.locator(tid("detail"));
    await detail.getByRole("textbox", { name: "指示" }).fill("3 チームの返事を待たずに始めて");
    // The server answers as it does when an ask opened after the panel was drawn.
    await page.route("**/api/messages", (r) => r.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ delivered: "ask", notice: "止まっていた許可・質問への答えとして渡しました" }) }));
    await detail.locator(tid("say")).click();

    await page.getByText("止まっていた許可・質問への答えとして渡しました").first().waitFor();
  });

  it("keeps a peek instruction on reload and discards it on switch, close, or a new turn", async () => {
    const page = await start();
    const other = await h.store.createTask(s.orgId, { title: "別のタスク", state: "Backlog" });
    await go("board");
    const first = page.locator(tid("card"), { hasText: "3 チームの試行" });
    const second = page.locator(tid("card"), { hasText: other.title });
    const detail = page.locator(tid("detail"));
    const box = detail.getByRole("textbox", { name: "指示" });
    await first.click();
    await box.fill("このタスクだけの指示");
    await page.reload();
    await expect.poll(() => box.inputValue()).toBe("このタスクだけの指示");

    await second.click();
    await detail.getByRole("heading", { name: other.title }).waitFor();
    expect(await box.inputValue()).toBe("");
    await first.click();
    await detail.getByRole("heading", { name: /3 チームの試行/ }).waitFor();
    expect(await box.inputValue()).toBe("");

    await box.fill("閉じたタスクへの指示");
    await detail.getByRole("button", { name: "閉じる" }).click();
    await detail.waitFor({ state: "hidden" });
    await first.click();
    expect(await box.inputValue()).toBe("");

    await second.click();
    await detail.getByRole("heading", { name: other.title }).waitFor();
    await h.store.move(other.id, "Todo");
    await lane("todo").locator(tid("card"), { hasText: other.title }).waitFor();
    await box.fill("開始待ちのタスクへの指示");
    await h.store.claimTask(other.id, { agent: "codex" });
    await lane("doing").locator(tid("card"), { hasText: other.title }).waitFor();
    expect(await box.inputValue()).toBe("");
  });

  it("retries a failed peek instruction and clears it after it is sent to the task", async () => {
    const page = await start();
    await go("board");
    const c = page.locator(tid("card"), { hasText: "3 チームの試行" }); // Backlog: does not wait on you
    const key = (await c.getAttribute("data-key"))!;
    await c.click();
    const detail = page.locator(tid("detail"));
    const box = detail.getByRole("textbox", { name: "指示" });
    await page.route("**/api/messages", (r) => r.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "rejected", message: "指示を送れませんでした" }) }));
    await box.fill("3 チームの返事を待たずに始めて");
    await detail.locator(tid("say")).click();
    await page.getByText("指示を送れませんでした").first().waitFor();
    h.errors.splice(0, h.errors.length, ...h.errors.filter((e) => !e.includes("400")));
    expect(await box.inputValue()).toBe("3 チームの返事を待たずに始めて");

    await page.unroute("**/api/messages");
    await detail.locator(tid("say")).click();

    // the instruction is on the task; a task On Hold that gets one goes back to Todo (server/src/app.ts)
    await expect.poll(async () => (await h.store.listEvents((await h.store.getTask(key))!.id)).filter((e) => e.type === "comment").at(-1)?.body).toBe("3 チームの返事を待たずに始めて");
    await expect.poll(async () => (await h.store.getTask(key))!.state.name).toBe("Todo");
    await expect.poll(() => box.inputValue()).toBe("");
  });
});

describe("task shaping on the board", () => {
  it("shows the model of the task's next Claude Code pane (Sonnet by default) and lets you switch it", async () => {
    const page = await start();
    await go("board");
    await card(s.def2).click();
    const sel = page.getByRole("combobox", { name: "Model" });
    await sel.waitFor();
    expect(await sel.textContent()).toContain("sonnet");

    await sel.click();
    await page.getByRole("option", { name: "opus" }).click();

    await expect.poll(async () => (await h.store.listEvents((await h.store.getTask(s.def2))!.id)).at(-1)!.body).toBe("pane のモデル: opus");
    await expect.poll(() => page.getByRole("combobox", { name: "Model" }).textContent()).toContain("opus");
  });

  it("shows the effort beside the model and records your choice as a line in the history", async () => {
    const page = await start();
    await go("board");
    await card(s.def2).click();
    const effort = page.getByRole("combobox", { name: "Effort" });
    await effort.waitFor();
    expect(await effort.textContent()).toContain("既定");

    await effort.click();
    expect(await page.getByRole("option").allTextContents()).toEqual(["low", "medium", "high", "xhigh"]);
    await page.getByRole("option", { name: "high", exact: true }).click();

    await expect.poll(async () => (await h.store.listEvents((await h.store.getTask(s.def2))!.id)).at(-1)!.body).toBe("pane の effort: high");
    await expect.poll(() => effort.textContent()).toContain("high");
  });

  it("shows triage's effort, and not an agent's line", async () => {
    const page = await start();
    const id = (await h.store.getTask(s.def2))!.id;
    await h.store.comment(id, "pane の effort: medium — 実装", { kind: "system", name: "triage" });
    await h.store.comment(id, "pane の effort: xhigh", { kind: "agent", name: "codex" });
    await go("board");
    await card(s.def2).click();

    await expect.poll(() => page.getByRole("combobox", { name: "Effort" }).textContent()).toContain("medium");
  });

  it("while a pane runs, both can still be chosen for the next start, and the choice is not an answer to its question", async () => {
    const page = await start();
    await go("board");
    await card(s.ask).click();
    const detail = page.locator(tid("detail"));
    await expect.poll(() => detail.textContent()).toContain("次に起こす時から反映");

    await page.getByRole("combobox", { name: "Model" }).click();
    await page.getByRole("option", { name: "opus" }).click();

    await expect.poll(() => page.getByRole("combobox", { name: "Model" }).textContent()).toContain("opus");
    const task = (await h.store.getTask(s.ask))!;
    expect(task.asks[0]!.status).toBe("open");
    expect((await h.store.listEvents(task.id)).at(-1)!.body).toBe("pane のモデル: opus");
  });
});
