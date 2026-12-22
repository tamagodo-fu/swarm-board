// One org's rows into a ledger file of its own.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { copyOrg, openSqliteStore, orgFacts, orgIds, splitLedger, type Store } from "../src/index.ts";

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(async () => {
  while (stores.length) await stores.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const open = async (path: string) => {
  const s = await openSqliteStore(path);
  stores.push(s);
  return s;
};

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };

/** EX and FX in one ledger, each with tasks (a parent made after its child), a rule, an initiative and a conversation. */
async function shared() {
  const dir = mkdtempSync(join(tmpdir(), "sb-org-copy-"));
  dirs.push(dir);
  const path = join(dir, "board.db");
  const s = await open(path);
  for (const key of ["EX", "FX"]) {
    const org = await s.createOrg({ key, name: `Org ${key}` });
    const child = await s.createTask(org.id, { title: `${key} child`, project: "notes", definition: DEF });
    const parent = await s.createTask(org.id, { title: `${key} parent`, project: "notes", state: "Todo" });
    await s.updateTask(child.id, { parentId: parent.id });
    await s.comment(child.id, `only ${key} says this`);
    await s.addHandoff(org.id, { project: "notes", text: `${key} rule about naming` });
    await s.createInitiative(org.id, { name: `${key} initiative` });
    await s.addOrgMessage(org.id, { author: "you", body: `${key} hello` });
  }
  return { dir, path, s };
}

describe("copyOrg", () => {
  it("takes every row of the org, the same as they were, and nothing of another org", async () => {
    const { dir, path } = await shared();
    const to = join(dir, "ex.db");
    const facts = await copyOrg(path, "EX", to);
    expect(facts).toEqual(orgFacts(path, "EX"));
    expect(facts.states).toEqual({ "EX-1": "Triage", "EX-2": "Todo" });
    expect(existsSync(`${to}-wal`)).toBe(false);
    expect(readFileSync(to).includes("only FX says this")).toBe(false);
    expect(readFileSync(to).includes("Org FX")).toBe(false);

    const copy = await open(to);
    const [org, ...others] = await copy.listOrgs();
    expect(others).toEqual([]);
    expect((await copy.searchRules(org!.id, "naming")).map((r) => r.text)).toEqual(["EX rule about naming"]);
    expect((await copy.createTask(org!.id, { title: "next" })).identifier).toBe("EX-3");
  });

  it("cleans every text on its way, and takes only the conversation lines it is given", async () => {
    const { dir, path, s } = await shared();
    const ex = (await s.getOrg("EX"))!;
    const kept = await s.addOrgMessage(ex.id, { author: "you", body: "the word is hunter2" });
    const to = join(dir, "ex.db");
    await copyOrg(path, "EX", to, { clean: (t) => t.replaceAll("hunter2", "[secret removed]"), lines: [kept.id] });
    expect(readFileSync(to).includes("hunter2")).toBe(false);
    const copy = await open(to);
    expect((await copy.listOrgMessages(ex.id)).map((m) => m.body)).toEqual(["the word is [secret removed]"]);
    expect((await copy.listEvents((await copy.getTask("EX-1"))!.id)).map((e) => e.body)).toContain("only EX says this");
  });

  it("refuses an org that is not there", async () => {
    const { dir, path } = await shared();
    await expect(copyOrg(path, "GX", join(dir, "gx.db"))).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("orgIds", () => {
  it.each([["id", "../../x"], ["identifier", "EX-1/../../x"]])("refuses a ledger with a task %s that is a path", async (column, value) => {
    const { path } = await shared();
    const db = new Database(path);
    db.pragma("foreign_keys = OFF");
    db.prepare(`UPDATE tasks SET ${column} = ? WHERE identifier = 'EX-1'`).run(value);
    db.close();
    expect(() => orgIds(path, "EX")).toThrow(/is not one/);
  });
});

describe("splitLedger", () => {
  it("puts each org in its file, and the old ledger takes no more writes", async () => {
    const { dir, path, s } = await shared();
    const before = { EX: orgFacts(path, "EX"), FX: orgFacts(path, "FX") };
    let used = 0;
    const facts = await splitLedger(path, { EX: join(dir, "ex.db"), FX: join(dir, "fx.db") }, () => void used++);
    expect(facts).toEqual(before);
    expect(used).toBe(1);
    // `s` is a program that was started before the split.
    const task = (await s.getTask("EX-1"))!;
    await expect(s.comment(task.id, "lost?")).rejects.toThrow(/split into one per org/);
    await expect(s.createTask(task.orgId, { title: "lost?" })).rejects.toThrow(/split into one per org/);
    expect(orgFacts(path, "EX")).toEqual(before.EX);
  });

  it("leaves everything as it was when it fails", async () => {
    const { dir, path, s } = await shared();
    const split = splitLedger(path, { EX: join(dir, "ex.db"), FX: join(dir, "fx.db") }, () => {
      throw new Error("no room");
    });
    await expect(split).rejects.toThrow("no room");
    expect([existsSync(join(dir, "ex.db")), existsSync(join(dir, "fx.db"))]).toEqual([false, false]);
    expect((await s.createTask((await s.getOrg("EX"))!.id, { title: "goes on" })).identifier).toBe("EX-3");
  });

  it("never touches a ledger that is there already, which another split may have just made", async () => {
    const { dir, path } = await shared();
    writeFileSync(join(dir, "fx.db"), "made by the other one");
    await expect(splitLedger(path, { EX: join(dir, "ex.db"), FX: join(dir, "fx.db") }, () => undefined)).rejects.toThrow(/already there/);
    expect(readFileSync(join(dir, "fx.db"), "utf8")).toBe("made by the other one");
    expect(existsSync(join(dir, "ex.db"))).toBe(false);
  });
});
