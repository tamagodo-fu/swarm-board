// Files the person hands the Chief of Staff in the conversation, and `sb chief-of-staff attach` that copies one onto a task.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addChatFile, chatOrgDir, listChatFiles, listTaskFiles, moveChatFiles, readTaskFile } from "../src/index.ts";
import { board } from "./support.ts";

const MESSAGE = "0b8f5c1e-6a2d-4f43-9a51-2d1f3c4b5a60";
let stateDir: string;
beforeEach(() => void (stateDir = mkdtempSync(join(tmpdir(), "sb-chat-files-"))));
afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true });
  rmSync(`${stateDir}-chat-files`, { recursive: true, force: true });
});

async function chiefOfStaff(said: string) {
  const call = mkdtempSync(join(tmpdir(), "sb-chief-of-staff-call-"));
  writeFileSync(join(call, "said.txt"), said);
  const w = await board({ SWARM_BOARD_CHIEF_OF_STAFF_CALL: call, SWARM_BOARD_STATE_DIR: stateDir });
  const task = await w.store.createTask(w.org.id, { title: "t" });
  return { ...w, task };
}
const given = (orgId: string, name: string, body: string) => {
  addChatFile(stateDir, orgId, MESSAGE, name, new TextEncoder().encode(body));
  return listChatFiles(stateDir, orgId, MESSAGE).at(-1)!;
};

describe("chat files", () => {
  it("keeps a message's files under the names they were given, and refuses an id that is not a message id", () => {
    const f = given("org1", "見積 v2.xlsx", "xlsx");
    expect(f).toMatchObject({ title: "見積 v2.xlsx", size: 4 });
    // outside the state folder: the Chief of Staff works there, and must not reach another org's files
    expect(f.path.startsWith(join(`${stateDir}-chat-files`, "org1", MESSAGE))).toBe(true);
    expect(() => addChatFile(stateDir, "org1", "../../escape", "a.txt", new Uint8Array([1]))).toThrow(/message id/);
    expect(listChatFiles(stateDir, "org1", "../..")).toEqual([]);
  });
});

describe("moving the chat files out of the state folder", () => {
  /** As they were kept at first: <stateDir>/chat-files/<org id>/<message id>/. */
  const before = (orgId: string) => {
    given(orgId, "a.txt", orgId);
    mkdirSync(join(stateDir, "chat-files", orgId), { recursive: true });
    renameSync(join(chatOrgDir(stateDir, orgId), MESSAGE), join(stateDir, "chat-files", orgId, MESSAGE));
  };

  it("moves each org's files to its own folder, and does nothing the next time", () => {
    before("org1");
    before("org2");

    moveChatFiles(stateDir);
    moveChatFiles(stateDir);

    for (const org of ["org1", "org2"]) {
      const [f] = listChatFiles(stateDir, org, MESSAGE);
      expect(f).toMatchObject({ title: "a.txt" });
      expect(readFileSync(f!.path, "utf8")).toBe(org);
    }
    expect(existsSync(join(stateDir, "chat-files"))).toBe(false);
  });

  it("keeps both where a message already has files in the new place", () => {
    before("org1");
    given("org1", "later.txt", "later");

    moveChatFiles(stateDir);

    expect(listChatFiles(stateDir, "org1", MESSAGE).map((f) => f.title)).toEqual(["later.txt"]);
    expect(existsSync(join(stateDir, "chat-files", "org1", MESSAGE, "index.json"))).toBe(true);
  });
});

describe("sb chief-of-staff attach", () => {
  it("copies a chat file onto the task under its given name, marked as said through the Chief of Staff", async () => {
    const w = await chiefOfStaff("これ EX-1 に使って");
    const f = given(w.org.id, "要件.md", "# 要件");

    const r = await w.sb(["chief-of-staff", "attach", "EX-1", f.path, "--said", "これ EX-1 に使って"]);

    expect(r.code, r.stderr).toBe(0);
    const [kept] = listTaskFiles(stateDir, w.task.id);
    expect(kept!.title).toBe("要件.md");
    expect(readTaskFile(stateDir, w.task.id, kept!.name)!.body.toString()).toBe("# 要件");
    const comment = (await w.store.listEvents(w.task.id)).filter((e) => e.type === "comment").at(-1)!;
    expect(comment.actor).toMatchObject({ kind: "human", name: "you" });
    expect(comment.body).toContain("要件.md");
    expect(comment.body).toContain("Chief of Staff 経由");
  });

  it("copies only files given in this org's conversation: no other path, link or org", async () => {
    const w = await chiefOfStaff("これ EX-1 に使って");
    const f = given(w.org.id, "a.txt", "a");
    const outside = join(stateDir, "secret.txt");
    writeFileSync(outside, "secret");
    const link = join(f.path, "..", "zz-link.txt");
    symlinkSync(outside, link);
    const other = given("another-org", "b.txt", "b");

    for (const path of [outside, link, other.path, join(f.path, "..", "index.json"), join(f.path, "..", "..", "..", "..", "secret.txt")]) {
      const r = await w.sb(["chief-of-staff", "attach", "EX-1", path, "--said", "これ EX-1 に使って"]);
      expect(r.code, path).toBe(1);
    }
    expect(listTaskFiles(stateDir, w.task.id)).toEqual([]);
  });

  it("needs the human's words, as every write of the Chief of Staff does", async () => {
    const w = await chiefOfStaff("これ EX-1 に使って");
    const f = given(w.org.id, "a.txt", "a");

    const r = await w.sb(["chief-of-staff", "attach", "EX-1", f.path, "--said", "送って"]);

    expect(r.code).toBe(1);
    expect(listTaskFiles(stateDir, w.task.id)).toEqual([]);
  });
});
