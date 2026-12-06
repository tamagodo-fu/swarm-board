// Files you attach to a task on the screen, as an issue tracker does: the paper clip beside the comment box, or a
// drop anywhere on the task; the attached files are listed on it. Kept on the server for the task's agent.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";
import { seed, type Seeded } from "./seed.ts";

let h: Harness;
let s: Seeded;
let stateDir: string;
const start = async () => {
  stateDir = mkdtempSync(join(tmpdir(), "sb-web-files-"));
  h = await open(async (store) => (s = await seed(store)), { stateDir });
  return h.page;
};
const tid = (id: string) => `[data-testid="${id}"]`;
const card = (key: string) => h.page.locator(`${tid("card")}[data-key="${key}"]`);
const go = (v: "board" | "queue") => h.page.locator(tid(`nav-${v}`)).click();
const idOf = async (identifier: string) => (await h.store.getTask(identifier))!.id;
const kept = async (identifier: string) => {
  try {
    return readdirSync(join(stateDir, "files", await idOf(identifier))).filter((n) => n !== "index.json");
  } catch {
    return [];
  }
};

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
  rmSync(stateDir, { recursive: true, force: true });
});
afterAll(closeBrowser);

describe("files attached to a task", () => {
  it("on the board's panel: picked with the clip, listed, opened from the link, and taken off again", async () => {
    const page = await start();
    await go("board");
    await card(s.def1).click();
    const box = page.locator(`${tid("detail")} ${tid("task-files")}`);
    await page.locator(`${tid("detail")} ${tid("file-add")}`).waitFor();
    expect(await box.count()).toBe(0); // no list while nothing is attached

    await page.locator(`${tid("detail")} ${tid("file-input")}`).setInputFiles([
      { name: "売上 2026Q3.csv", mimeType: "text/csv", buffer: Buffer.from("a,b\n1,2\n") },
      { name: "deck.pptx", mimeType: "application/octet-stream", buffer: Buffer.from("pptx") },
    ]);

    await expect.poll(() => box.locator(tid("task-file")).count()).toBe(2);
    expect(await box.locator(tid("task-file")).first().textContent()).toContain("売上 2026Q3.csv");
    expect(await kept(s.def1)).toHaveLength(2);
    const href = (await box.locator(`${tid("task-file")} a`).first().getAttribute("href"))!;
    expect(await page.evaluate(async (u) => (await fetch(u)).text(), href)).toBe("a,b\n1,2\n");

    await box.locator(tid("file-remove")).first().click();
    await expect.poll(() => box.locator(tid("task-file")).count()).toBe(1);
    expect(await kept(s.def1)).toHaveLength(1);
  });

  it("on the board's panel: dropped anywhere on it", async () => {
    const page = await start();
    await go("board");
    await card(s.def1).click();
    const box = page.locator(`${tid("detail")} ${tid("task-files")}`);
    const heading = page.locator(`${tid("detail")} h2`);
    await heading.waitFor();

    await heading.evaluate((el) => {
      const dt = new DataTransfer();
      dt.items.add(new File(["memo"], "memo.txt", { type: "text/plain" }));
      el.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true, cancelable: true }));
      el.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    });

    await expect.poll(() => box.locator(tid("task-file")).count()).toBe(1);
    const [name] = await kept(s.def1);
    expect(readFileSync(join(stateDir, "files", await idOf(s.def1), name!), "utf8")).toBe("memo");
  });

  it("on the Inbox card: attached to the task you are deciding on", async () => {
    const page = await start();
    const current = page.locator(tid("current"));
    await expect.poll(() => current.textContent()).toContain(s.ask);

    await current.locator(tid("file-input")).setInputFiles({ name: "answer.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });

    await expect.poll(() => current.locator(tid("task-file")).count()).toBe(1);
    expect(await kept(s.ask)).toHaveLength(1);
  });

  it("on the card in the conversation with the Chief of Staff", async () => {
    const page = await start();
    await page.locator(tid("current")).waitFor();
    const box = page.getByRole("textbox", { name: "メッセージ" });
    await box.fill(`${s.ask} を見せて`);
    await box.press("ControlOrMeta+Enter");
    await expect.poll(async () => (await h.store.listOrgMessages(s.orgId)).length).toBe(1);
    await h.store.addOrgMessage(s.orgId, { author: "chief-of-staff", body: "判断のカードを下に出します", refs: [s.def2] });
    const inChat = page.locator(`${tid("chat")} ${tid("chat-card")}`).filter({ hasText: s.def2 });
    await inChat.locator(tid("file-add")).waitFor();

    await inChat.locator(tid("file-input")).setInputFiles({ name: "memo.txt", mimeType: "text/plain", buffer: Buffer.from("memo") });

    await expect.poll(() => inChat.locator(tid("task-file")).count()).toBe(1);
    expect(await kept(s.def2)).toHaveLength(1);
  });

  it("does not send a file over 50 MB", async () => {
    const page = await start();
    await go("board");
    await card(s.def1).click();
    const drop = page.locator(`${tid("detail")} ${tid("file-add")}`);
    await drop.waitFor();

    await page.locator(tid("file-drop")).first().evaluate((el) => {
      const input = el.querySelector("input[type=file]") as HTMLInputElement;
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(50 * 1024 * 1024 + 1)], "huge.bin"));
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await expect.poll(() => page.getByText("50 MB を超えるファイルは添付できません").count()).toBeGreaterThan(0);
    expect(await kept(s.def1)).toEqual([]);
  });
});
