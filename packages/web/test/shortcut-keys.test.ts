// ⌥ + a digit moves between the places of the side bar; ⌃ + a digit picks the n-th task of the Inbox's list,
// and the keys of a decision then act on it. (`Alt` and `Control` are what the browser reports for them.)
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";
import { seed } from "./seed.ts";

let h: Harness;
const tid = (id: string) => `[data-testid="${id}"]`;
const path = () => new URL(h.page.url()).pathname;
const rows = () => h.page.locator(`${tid("inbox-row")}, ${tid("task-row")}`);
const identifiers = async () => (await rows().allInnerTexts()).map((x) => x.match(/EX-\d+/)![0]);
/** The identifiers of the rows marked as chosen. */
const chosen = async () => (await rows().filter({ has: h.page.locator("[aria-current]") }).allInnerTexts()).map((x) => x.match(/EX-\d+/)![0]);
/** The task of the one card that shows the keys (the decision they act on). */
const keyedRef = async () => {
  const card = h.page.locator(`${tid("current")}, ${tid("chat-card")}`).filter({ has: h.page.locator(tid("go")).getByRole("img") });
  return (await card.count()) === 1 ? (await card.locator(tid("ref")).innerText()).split(" ")[0] : null;
};
const stateOf = async (identifier: string) => (await h.store.getTask(identifier))!.state.name;

beforeEach(async () => {
  h = await open(seed);
  await h.page.locator(tid("current")).waitFor();
});
afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
});
afterAll(closeBrowser);

describe("⌥ + a digit", () => {
  it("opens the places of the side bar from the top, and nothing past the last", async () => {
    for (const [key, word] of [["2", "board"], ["3", "initiatives"], ["4", "pulse"], ["1", "inbox"]] as const) {
      await h.page.keyboard.press(`Alt+Digit${key}`);
      await expect.poll(path).toBe(`/ex/${word}`);
    }
    await h.page.keyboard.press("Alt+Digit5");
    expect(path()).toBe("/ex/inbox");
  });

  it("is left to the field while you type, and works once you leave it", async () => {
    const box = h.page.getByRole("textbox", { name: "メッセージ" });
    await box.fill("書きかけ");

    await box.press("Alt+Digit2");
    expect(path()).toBe("/ex/inbox");

    await box.press("Escape");
    await h.page.keyboard.press("Alt+Digit2");
    await expect.poll(path).toBe("/ex/board");
    await h.page.keyboard.press("Alt+Digit1");
    await expect.poll(() => box.inputValue()).toBe("書きかけ");
  });
});

describe("⌃ + a digit in the Inbox", () => {
  it("picks the n-th task of the list, marks it, and numbers the rows", async () => {
    const ids = await identifiers();

    await h.page.keyboard.press("Control+Digit2");

    await expect.poll(chosen).toEqual([ids[1]]);
    await expect.poll(keyedRef).toBe(ids[1]);
    expect(await rows().nth(1).getByRole("img", { name: /Control.*2/i }).count()).toBe(1);
  });

  it("then Enter presses the main button of the picked task, even from a focused row", async () => {
    const ids = await identifiers();
    const review = (await h.store.listTasks((await h.store.getOrg("EX"))!.id)).find((t) => t.state.name === "In Review")!.identifier;
    await rows().nth(0).getByRole("button").first().focus();

    await h.page.keyboard.press(`Control+Digit${ids.indexOf(review) + 1}`);
    await expect.poll(keyedRef).toBe(review);
    await h.page.keyboard.press("Enter");

    await expect.poll(() => stateOf(review)).toBe("Done");
  });

  it("acts on the picked task when the next key follows at once", async () => {
    const ids = await identifiers();

    await h.page.keyboard.press("Control+Digit2");
    await h.page.keyboard.press("x");

    await expect.poll(async () => (await h.store.getTask(ids[1]!))!.archivedAt).not.toBeNull();
    expect((await h.store.getTask(ids[0]!))!.archivedAt).toBeNull();
  });

  it("works from a field too, keeping what was typed", async () => {
    const ids = await identifiers();
    const box = h.page.getByRole("textbox", { name: "メッセージ" });
    await box.fill("書きかけ");

    await box.press("Control+Digit2");

    await expect.poll(chosen).toEqual([ids[1]]);
    expect(await box.inputValue()).toBe("書きかけ");
    expect(await box.evaluate((el) => el === document.activeElement)).toBe(false);
  });

  it("on a task an agent has in hand, the keys of a decision act on no other task", async () => {
    const ids = await identifiers();
    const working = ids.length; // the list ends with what is at work
    const before = await Promise.all(ids.map(stateOf));

    await h.page.keyboard.press(`Control+Digit${working}`);
    await h.page.locator(tid("chat-summary")).waitFor();
    await h.page.keyboard.press("x");
    await h.page.keyboard.press("d");

    expect(await chosen()).toEqual([ids[working - 1]]);
    expect(await keyedRef()).toBeNull();
    expect(await Promise.all(ids.map(stateOf))).toEqual(before);
  });

  it("does nothing past the last task", async () => {
    const before = await chosen();
    expect(await rows().count()).toBeLessThan(9);

    await h.page.keyboard.press("Control+Digit9");

    expect(await chosen()).toEqual(before);
    expect(await h.page.locator(tid("chat-card")).count()).toBe(0);
  });

  it("does nothing under an open dialog", async () => {
    await h.page.keyboard.press("?");
    await h.page.locator(tid("help")).waitFor();

    await h.page.keyboard.press("Control+Digit2");
    await h.page.keyboard.press("Alt+Digit2");

    expect(path()).toBe("/ex/inbox");
    expect(await h.page.locator(tid("chat-card")).count()).toBe(0);
  });
});

describe("what you were writing in a weekly report", () => {
  const draft = () => h.page.locator(tid("draft"));
  const openReport = async () => {
    const org = (await h.store.getOrg("EX"))!;
    await h.store.draftInitiativeUpdate(org.id, "example-company/KR1-1", { health: "onTrack", body: "事例集が進んだ" }, { kind: "agent", name: "chief-of-staff" });
    await h.page.locator(tid("report-row")).click();
    await draft().waitFor();
  };

  it("keeps the reason for a rejection when ⌃ + a digit leaves the report", async () => {
    await openReport();
    const reason = draft().getByRole("textbox", { name: "棄却の理由" });
    await reason.fill("数字が無い");

    await reason.press("Control+Digit2");
    await expect.poll(() => draft().count()).toBe(0);
    await h.page.locator(tid("report-row")).click();

    await expect.poll(() => reason.inputValue()).toBe("数字が無い");
  });

  it("stays on screen while a draft is being corrected", async () => {
    await openReport();
    await draft().locator(tid("draft-edit")).click();
    const body = draft().locator("textarea");
    await body.fill("直している途中");

    await body.press("Control+Digit2");
    await body.press("Escape");
    await h.page.keyboard.press("Control+Digit2");
    await h.page.keyboard.press("Alt+Digit2");

    expect(path()).toBe("/ex/inbox");
    expect(await body.inputValue()).toBe("直している途中");
  });
});
