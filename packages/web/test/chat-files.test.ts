// Handing files to the Chief of Staff: the paper clip under the message box, or a drop anywhere on the Inbox that
// is not a task's card. They wait as chips until sent, then show under that line of the conversation.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeBrowser, open, type Harness } from "./harness.ts";
import { seed, type Seeded } from "./seed.ts";

let h: Harness;
let s: Seeded;
let stateDir: string;
const start = async () => {
  stateDir = mkdtempSync(join(tmpdir(), "sb-web-chat-files-"));
  h = await open(async (store) => (s = await seed(store)), { stateDir });
  await h.page.locator(tid("current")).waitFor();
  return h.page;
};
const tid = (id: string) => `[data-testid="${id}"]`;
const chips = () => h.page.locator(tid("chat-chip"));
const lines = () => h.store.listOrgMessages(s.orgId);
const taskFiles = async (identifier: string) => {
  try {
    return readdirSync(join(stateDir, "files", (await h.store.getTask(identifier))!.id)).filter((n) => n !== "index.json");
  } catch {
    return [];
  }
};
const drop = (selector: string, name: string) =>
  h.page.locator(selector).first().evaluate((el, name) => {
    const dt = new DataTransfer();
    dt.items.add(new File(["memo"], name, { type: "text/plain" }));
    for (const type of ["dragenter", "dragover", "drop"]) el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, name);

afterEach(async () => {
  expect(h.errors).toEqual([]);
  await h.close();
  rmSync(stateDir, { recursive: true, force: true });
  rmSync(`${stateDir}-chat-files`, { recursive: true, force: true });
});
afterAll(closeBrowser);

describe("files handed to the Chief of Staff", () => {
  it("picked with the clip: chips that can be taken off, sent with the line and shown under it", async () => {
    const page = await start();
    await page.locator(tid("chat-file-input")).setInputFiles([
      { name: "要件.txt", mimeType: "text/plain", buffer: Buffer.from("req") },
      { name: "extra.bin", mimeType: "application/octet-stream", buffer: Buffer.from("x") },
    ]);
    await expect.poll(() => chips().count()).toBe(2);
    expect(await chips().first().textContent()).toContain("要件.txt");
    expect(await chips().first().textContent()).toContain("3 B");
    await page.getByRole("button", { name: "「extra.bin」を外す" }).click();
    await expect.poll(() => chips().count()).toBe(1);

    const box = page.getByRole("textbox", { name: "メッセージ" });
    await box.fill("これを見て");
    await box.press("ControlOrMeta+Enter");

    await expect.poll(async () => (await lines()).length).toBe(1);
    await expect.poll(() => chips().count()).toBe(0);
    const link = page.locator(`${tid("you-line")} ${tid("chat-file")} a`);
    await link.waitFor();
    expect(await link.textContent()).toBe("要件.txt");
    const href = (await link.getAttribute("href"))!;
    expect(await page.evaluate(async (u) => (await fetch(u)).text(), href)).toBe("req");
  });

  it("goes with the send button and no words", async () => {
    const page = await start();
    await page.locator(tid("chat-file-input")).setInputFiles({ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("a") });
    await chips().first().waitFor();

    await page.getByRole("button", { name: "送る", exact: true }).click();

    await expect.poll(async () => (await lines()).length).toBe(1);
    await page.locator(`${tid("you-line")} ${tid("chat-file")}`).waitFor();
  });

  it("dropped off a task's card: into the message; dropped on the card: onto that task", async () => {
    const page = await start();
    await drop('[role="complementary"]', "side.txt");
    await expect.poll(() => chips().count()).toBe(1);
    expect(await taskFiles(s.ask)).toEqual([]);

    await drop(tid("current"), "card.txt");

    await expect.poll(async () => (await taskFiles(s.ask)).length).toBe(1);
    await page.locator(`${tid("current")} ${tid("task-file")}`).waitFor();
    expect(await chips().count()).toBe(1);
    expect(await page.getByText("ドロップしてチャットに添付").count()).toBe(0);
  });

  it("does not take a file over 50 MB", async () => {
    const page = await start();
    await page.locator(tid("chat-file-input")).evaluate((el) => {
      const input = el as HTMLInputElement;
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(50 * 1024 * 1024 + 1)], "huge.bin"));
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await expect.poll(() => page.getByText("50 MB を超えるファイルは添付できません").count()).toBeGreaterThan(0);
    expect(await chips().count()).toBe(0);
  });
});
