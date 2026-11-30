// Files handed to the Chief of Staff with a line of the conversation: sent first under the message's id, so they are
// in place when the line appears, then listed with it and handed back as task files are.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeApp } from "./support.ts";

const MESSAGE = "0b8f5c1e-6a2d-4f43-9a51-2d1f3c4b5a60";
let t: Awaited<ReturnType<typeof makeApp>>;
let stateDir: string;
beforeEach(async () => {
  stateDir = mkdtempSync(join(tmpdir(), "sb-chat-files-"));
  t = await makeApp({ stateDir });
  await t.store.createOrg({ key: "EX", name: "Example" });
});
afterEach(async () => {
  await t.cleanup();
  rmSync(stateDir, { recursive: true, force: true });
  rmSync(`${stateDir}-chat-files`, { recursive: true, force: true });
});

const upload = (message: string, name: string, body: string, headers: Record<string, string> = {}) =>
  t.app.request(`/api/orgs/EX/chat-files/${message}`, { method: "POST", headers: { "x-file-name": encodeURIComponent(name), ...headers }, body });
const conversation = async () => (await t.call("GET", "/api/orgs/EX/conversation")).body;

describe("files in the conversation with the Chief of Staff", () => {
  it("are listed with the line they were sent with, without where they are on disk", async () => {
    expect((await upload(MESSAGE, "売上.csv", "a,b")).status).toBe(200);

    const sent = await t.call("POST", "/api/messages", { org: "EX", body: "これを見て", id: MESSAGE });

    expect(sent.status).toBe(202);
    const [line] = await conversation();
    expect(line).toMatchObject({ id: MESSAGE, body: "これを見て", files: [{ title: "売上.csv", size: 3 }] });
    expect(line.files[0].path).toBeUndefined();

    const res = await t.app.request(`/api/orgs/EX/chat-files/${MESSAGE}/${line.files[0].name}`);
    expect(await res.text()).toBe("a,b");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
  });

  it("go without any words too, and never run as a page", async () => {
    await upload(MESSAGE, "p.html", "<script>alert(1)</script>");
    expect((await t.call("POST", "/api/messages", { org: "EX", body: "", id: MESSAGE })).status).toBe(202);

    const [line] = await conversation();
    expect(line.body).toBe("ファイルを添付しました");
    const res = await t.app.request(`/api/orgs/EX/chat-files/${MESSAGE}/${line.files[0].name}`);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("keeps the local guards: no foreign origin, no id that is a path, no empty line without files", async () => {
    expect((await upload(MESSAGE, "a.txt", "a", { origin: "https://evil.example" })).status).toBe(403);
    expect((await upload("..%2F..", "a.txt", "a")).status).toBe(400);
    expect((await t.call("POST", "/api/messages", { org: "EX", body: "x", id: "../x" })).status).toBe(400);
    expect((await t.call("POST", "/api/messages", { org: "EX", body: "", id: MESSAGE })).status).toBe(400);
    expect(await conversation()).toEqual([]);
  });
});
