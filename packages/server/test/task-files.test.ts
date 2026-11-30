// Files the person attaches to a task through the screen: kept in <stateDir>/files/<task id>/, apart from the
// task's attachments (its sources), and handed back without ever running as a page of the board.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEF, SRC, makeApp } from "./support.ts";

let t: Awaited<ReturnType<typeof makeApp>>;
let stateDir: string;
beforeEach(async () => {
  stateDir = mkdtempSync(join(tmpdir(), "sb-task-files-"));
  t = await makeApp({ stateDir });
});
afterEach(async () => {
  await t.cleanup();
  rmSync(stateDir, { recursive: true, force: true });
});

async function aTask() {
  const ex = (await t.store.getOrg("EX")) ?? (await t.store.createOrg({ key: "EX", name: "Example" }));
  return t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF });
}
const upload = (id: string, name: string, body: string, headers: Record<string, string> = {}) =>
  t.app.request(`/api/tasks/${id}/files`, { method: "POST", headers: { "x-file-name": encodeURIComponent(name), ...headers }, body });

describe("files attached to a task through the screen", () => {
  it("keeps the file, lists it under the name it was given, and leaves the task's sources alone", async () => {
    const task = await aTask();

    const res = await upload(task.id, "売上 2026Q3.xlsx", "xlsx-bytes");
    expect(res.status).toBe(200);
    const kept = (await res.json()) as { name: string; title: string; size: number };
    expect(kept).toMatchObject({ title: "売上 2026Q3.xlsx", size: 10 });

    const list = await t.call("GET", `/api/tasks/${task.id}/files`);
    expect(list.body).toEqual([expect.objectContaining({ name: kept.name, title: "売上 2026Q3.xlsx", size: 10 })]);
    expect(list.body[0].path).toBeUndefined(); // where it is on disk stays on the server
    expect((await t.store.getTask(task.id))!.attachments).toEqual(SRC);
  });

  it("hands an image back to show, and any other kind as a download under its given name", async () => {
    const task = await aTask();
    const png = (await (await upload(task.id, "shot.png", "png")).json()) as { name: string };
    const html = (await (await upload(task.id, "ページ.html", "<script>alert(1)</script>")).json()) as { name: string };

    const image = await t.app.request(`/api/tasks/${task.id}/files/${png.name}`);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("content-disposition")).toMatch(/^inline/);
    expect(await image.text()).toBe("png");

    const page = await t.app.request(`/api/tasks/${task.id}/files/${html.name}`);
    expect(page.headers.get("content-type")).toBe("application/octet-stream");
    expect(page.headers.get("content-disposition")).toBe(`attachment; filename*=UTF-8''${encodeURIComponent("ページ.html")}`);
    expect(page.headers.get("content-security-policy")).toMatch(/^sandbox/);
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("removes a file", async () => {
    const task = await aTask();
    const kept = (await (await upload(task.id, "a.txt", "a")).json()) as { name: string };

    expect((await t.call("DELETE", `/api/tasks/${task.id}/files/${kept.name}`)).status).toBe(200);
    expect((await t.call("GET", `/api/tasks/${task.id}/files`)).body).toEqual([]);
    expect((await t.call("DELETE", `/api/tasks/${task.id}/files/${kept.name}`)).status).toBe(404);
  });

  it("refuses a file without a name, an empty one, and another site's page", async () => {
    const task = await aTask();

    expect((await t.app.request(`/api/tasks/${task.id}/files`, { method: "POST", body: "x" })).status).toBe(400);
    expect((await upload(task.id, "a.txt", "")).status).toBe(400);
    expect((await upload(task.id, "a.txt", "x", { origin: "https://evil.example" })).status).toBe(403);
    expect((await t.call("GET", `/api/tasks/${task.id}/files`)).body).toEqual([]);
  });

  it("finds no file of another task, and no file for a task that does not exist", async () => {
    const a = await aTask();
    const b = await aTask();
    const kept = (await (await upload(a.id, "a.txt", "a")).json()) as { name: string };

    expect((await t.app.request(`/api/tasks/${b.id}/files/${kept.name}`)).status).toBe(404);
    expect((await upload("no-such-task", "a.txt", "a")).status).toBe(404);
  });
});
