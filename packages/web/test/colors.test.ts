// Status and priority have a Linear-like icon and colour, in light and dark; the words stay.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";
import { seed, type Seeded } from "./seed.ts";

let h: Harness;
let s: Seeded;
const start = async (colorScheme: "light" | "dark" = "light") => {
  h = await open(async (store) => (s = await seed(store)), { colorScheme });
  await h.page.locator(tid("nav-board")).click();
  return h.page;
};
const tid = (id: string) => `[data-testid="${id}"]`;
const card = (key: string) => h.page.locator(`${tid("card")}[data-key="${key}"]`);
const lane = (col: string) => h.page.locator(`${tid("lane")}[data-col="${col}"]`);
const colorOf = (selector: string) => h.page.locator(selector).first().evaluate((e) => getComputedStyle(e).color);
const laneColor = (col: string) => colorOf(`${tid("lane")}[data-col="${col}"] ${tid("status-icon")}`);

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe.each(["light", "dark"] as const)("status colours (%s)", (scheme) => {
  it("gives each state its own icon; In Progress, In Review and Done are coloured apart from the greys", async () => {
    await start(scheme);
    await card(s.def2).waitFor();
    const colors = await Promise.all(["doing", "review", "done", "todo"].map(laneColor));
    expect(new Set(colors).size).toBe(4);
    const shapes = await Promise.all(
      ["define", "backlog", "todo", "doing", "review", "done", "archive"].map((col) => lane(col).locator(tid("status-icon")).first().innerHTML()),
    );
    expect(new Set(shapes).size).toBe(7);
  });
});

describe.each(["light", "dark"] as const)("the Inbox says the state as the board does (%s)", (scheme) => {
  it("shows the board's label and colour on each row and card, and Draft stands apart from the greys", async () => {
    let working = "";
    h = await open(async (store) => {
      s = await seed(store);
      const t = await store.createTask(s.orgId, { title: "作業中のタスク", delegate: "codex", state: "Todo" });
      await store.claimTask(t.id, { agent: "codex" });
      working = t.identifier;
    }, { colorScheme: scheme });
    const page = h.page;
    await page.locator(tid("nav-board")).click();
    await card(working).waitFor();
    const board = Object.fromEntries(await Promise.all(["define", "doing", "review", "todo", "backlog", "archive"].map(async (c) => [c, await laneColor(c)])));
    expect([board.todo, board.backlog, board.archive, board.doing, board.review]).not.toContain(board.define);

    const bg = (key: string) => card(key).getByRole("img", { name: /In Progress|あなた待ち/ }).evaluate((e) => getComputedStyle(e).backgroundColor);
    expect(await bg(working)).toBe(board.doing);
    expect(await bg(s.ask)).not.toBe(board.doing);

    await page.locator(tid("nav-queue")).click();
    for (const [testid, key, col, label] of [
      ["inbox-row", s.def2, "define", "Draft"],
      ["inbox-row", s.ask, "doing", "In Progress"],
      ["inbox-row", s.review, "review", "In Review"],
      ["task-row", working, "doing", "In Progress"],
    ] as const) {
      const badge = page.locator(tid(testid), { hasText: key }).locator(tid("state-label"));
      expect(await badge.textContent()).toBe(label);
      expect(await badge.locator(tid("status-icon")).evaluate((e) => getComputedStyle(e).color)).toBe(board[col]);
    }
  });
});

describe("priority", () => {
  it("shows a bar icon on the card named by its priority, and Urgent stands out in orange", async () => {
    await start();
    const medium = card(s.def2).locator(tid("priority-icon"));
    expect(await medium.getAttribute("aria-label")).toBe("優先度: 中");
    const urgent = card(s.ask).locator(tid("priority-icon"));
    expect(await urgent.getAttribute("aria-label")).toBe("優先度: 緊急");
    const color = (l: typeof medium) => l.evaluate((e) => getComputedStyle(e).color);
    expect(await color(urgent)).not.toBe(await color(medium));
    expect(await urgent.innerHTML()).not.toBe(await medium.innerHTML());
  });

  it("keeps the words next to the icons in the task's detail", async () => {
    const page = await start();
    await card(s.def2).click();
    const detail = page.locator(tid("detail"));
    await detail.waitFor();
    expect(await detail.textContent()).toContain("中");
    expect(await detail.textContent()).toContain("Draft");
    expect(await detail.locator(tid("priority-icon")).count()).toBe(1);
    expect(await detail.locator(`${tid("status-icon")}[data-state="define"]`).count()).toBe(1);
  });

  it("shows status and priority icons on the List's rows", async () => {
    const page = await start();
    await page.getByRole("radio", { name: "List" }).click();
    const row = page.locator(`${tid("row")}[data-key="${s.review}"]`);
    await row.waitFor();
    expect(await row.locator(`${tid("status-icon")}[data-state="review"]`).count()).toBe(1);
    expect(await row.locator(tid("priority-icon")).getAttribute("aria-label")).toBe("優先度: 高");
  });
});
