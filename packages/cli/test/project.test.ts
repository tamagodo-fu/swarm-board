import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { board } from "./support.ts";

describe("sb tasks project", () => {
  it("lets an agent give a project to a task that has none, but not replace one", async () => {
    const { store, org, sb } = await board({ SWARM_BOARD_AGENT: "claude-code" });
    const t = await store.createTask(org.id, { title: "t" });

    const set = await sb(["tasks", "project", t.identifier, "handbook"]);
    expect(set.code, set.stderr).toBe(0);
    expect((await store.getTask(t.id))!.project).toBe("handbook");

    const replace = await sb(["tasks", "project", t.identifier, "other"]);
    expect(replace.code).toBe(1);
    expect((await store.getTask(t.id))!.project).toBe("handbook");
  });

  it("lets the person replace it, and refuses a name that is not a folder name", async () => {
    const { store, org, sb } = await board();
    const t = await store.createTask(org.id, { title: "t", project: "handbook" });

    expect((await sb(["tasks", "project", t.identifier, "other"])).code).toBe(0);
    expect((await store.getTask(t.id))!.project).toBe("other");
    expect((await sb(["tasks", "project", t.identifier, "../x"])).code).toBe(1);
  });

  it("is something the Chief of Staff can do when the person says so", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-chief-of-staff-call-"));
    const said = "EX-1 の project は handbook にして";
    writeFileSync(join(dir, "said.txt"), said);
    const { store, org, sb } = await board({ SWARM_BOARD_CHIEF_OF_STAFF_CALL: dir });
    const t = await store.createTask(org.id, { title: "t" });

    const r = await sb(["chief-of-staff", "project", "EX-1", "handbook", "--said", said]);

    expect(r.code, r.stderr).toBe(0);
    expect((await store.getTask(t.id))!.project).toBe("handbook");
  });
});
