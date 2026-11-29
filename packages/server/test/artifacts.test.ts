import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEF, SRC, makeApp } from "./support.ts";

let t: Awaited<ReturnType<typeof makeApp>>;
let root: string;
let artifacts: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "sb-artifacts-"));
  artifacts = join(root, "state", "artifacts");
  t = await makeApp({ artifactsDir: artifacts });
});
afterEach(async () => {
  await t.cleanup();
  rmSync(root, { recursive: true, force: true });
});

async function taskWithFiles(files: Record<string, string>) {
  const ex = (await t.store.getOrg("EX")) ?? (await t.store.createOrg({ key: "EX", name: "Example" }));
  const task = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF });
  mkdirSync(join(artifacts, task.id), { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(artifacts, task.id, name), body);
  return task;
}
const get = (path: string) => t.app.request(path);

describe("artifacts are served from the task's folder only", () => {
  it("serves an image with its type", async () => {
    const task = await taskWithFiles({ "a1-shot.png": "png" });

    const res = await get(`/api/tasks/${task.id}/artifacts/a1-shot.png`);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(await res.text()).toBe("png");
  });

  it.each(["r.html", "r.svg"])("lets %s load nothing from anywhere", async (name) => {
    const task = await taskWithFiles({ [name]: "<svg/>" });

    const res = await get(`/api/tasks/${task.id}/artifacts/${name}`);

    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("serves HTML sandboxed (its scripts never run with the board's rights) and by identifier too", async () => {
    const task = await taskWithFiles({ "r.html": "<script>fetch('/api/orgs')</script>" });

    const res = await get(`/api/tasks/${task.identifier}/artifacts/r.html`);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/html/);
    expect(res.headers.get("content-security-policy")).toMatch(/^sandbox/);
    expect(res.headers.get("content-security-policy")).not.toMatch(/allow-same-origin/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("refuses names that leave the folder", async () => {
    const task = await taskWithFiles({ "ok.png": "x" });
    writeFileSync(join(root, "state", "secret.txt"), "secret");
    writeFileSync(join(artifacts, "other.txt"), "other");

    for (const name of ["..%2F..%2Fsecret.txt", "..%2Fother.txt", "%2E%2E", ".hidden", "a%2Fb.png"]) {
      const res = await get(`/api/tasks/${task.id}/artifacts/${name}`);
      expect(res.status, name).toBe(404);
      expect(await res.text()).not.toContain("secret");
    }
  });

  it("refuses a link that points outside the folder", async () => {
    const task = await taskWithFiles({});
    writeFileSync(join(root, "secret.txt"), "secret");
    symlinkSync(join(root, "secret.txt"), join(artifacts, task.id, "link.txt"));

    const res = await get(`/api/tasks/${task.id}/artifacts/link.txt`);

    expect(res.status).toBe(404);
  });

  it("does not serve another task's file", async () => {
    const a = await taskWithFiles({ "a.png": "a" });
    const b = await taskWithFiles({});

    expect((await get(`/api/tasks/${b.id}/artifacts/a.png`)).status).toBe(404);
    expect((await get(`/api/tasks/${a.id}/artifacts/a.png`)).status).toBe(200);
  });
});
