import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

const DEFINE = ["--outcome", "返信の下書きがある", "--acceptance", "agent が確かめる: 元の依頼の 3 点に答えている", "--form", "Gmail の下書き"];

describe("sb judgment rules — the rules a skill reads", () => {
  it("prints the org's own file where there is one, else the template's, and says which", async () => {
    const orgs = mkdtempSync(join(tmpdir(), "orgs-"));
    mkdirSync(join(orgs, "ex", "judgment"), { recursive: true });
    writeFileSync(join(orgs, "ex", "judgment", "priority.md"), "---\nname: priority\n---\n\nOWN RULE\n");
    const { sb } = await board({ SWARM_BOARD_ORGS_DIR: orgs });

    const r = await sb(["judgment", "rules", "definition", "priority", "--json"]);

    expect(r.code).toBe(0);
    const [definition, priority] = r.json().rules;
    expect(priority).toEqual({ name: "priority", file: join(orgs, "ex", "judgment", "priority.md"), body: "OWN RULE" });
    expect(definition.file).toMatch(/agents\/judgment\/definition\.md$/);
    expect(definition.body).not.toContain("used-by:");
  });

  it("warns when the orgs folder is unknown, because the org's own rules cannot be seen", async () => {
    const { sb } = await board();
    expect((await sb(["judgment", "rules", "priority"])).stdout).toContain("SWARM_BOARD_ORGS_DIR");
  });

  it("refuses a name that is not a judgement file", async () => {
    const { sb } = await board();
    for (const name of ["nothing", "README", "../judgment/priority"]) expect((await sb(["judgment", "rules", name])).code, name).toBe(1);
  });
});

describe("sb tasks define — a definition draft the person approves", () => {
  it("writes the draft as the agent's and puts it in the Inbox without approving it", async () => {
    const b = await board();
    await b.store.createTask(b.org.id, { title: "t", attachments: ATT });

    const r = await b.sb(["tasks", "define", "EX-1", ...DEFINE, "--reason", "依頼のメールを読んだ"]);

    expect(r.code, r.stderr).toBe(0);
    const t = (await b.store.listTasks(b.org.id))[0]!;
    expect(t.state.name).toBe("Triage");
    expect(t.definition).toEqual({ outcome: "返信の下書きがある", acceptance: ["agent が確かめる: 元の依頼の 3 点に答えている"], deliverableForm: "Gmail の下書き" });
    expect(await b.store.nextInboxItem(b.org.id)).toMatchObject({ kind: "definition" });
    const events = await b.store.listEvents(t.id);
    expect(events.filter((e) => e.actor.kind === "human" && e.type !== "created")).toEqual([]);
    expect(events.at(-1)!.body).toContain("依頼のメールを読んだ");
  });

  it("refuses a task whose definition is already in force", async () => {
    const b = await board();
    await b.store.createTask(b.org.id, { title: "t", definition: DEF, attachments: ATT, state: "Todo" });
    const r = await b.sb(["tasks", "define", "EX-1", ...DEFINE]);
    expect(r.code).toBe(1);
    expect((await b.store.listTasks(b.org.id))[0]!.definition).toEqual(DEF);
  });

  it("needs all of outcome, acceptance and form", async () => {
    const b = await board();
    await b.store.createTask(b.org.id, { title: "t", attachments: ATT });
    expect((await b.sb(["tasks", "define", "EX-1", "--outcome", "x"])).code).toBe(1);
  });
});

describe("sb tasks priority", () => {
  it("sets the priority as the agent's judgement, not the person's, and keeps the reason", async () => {
    const b = await board();
    await b.store.createTask(b.org.id, { title: "t", attachments: ATT });

    const r = await b.sb(["tasks", "priority", "EX-1", "2", "--reason", "期日が 2 日後"]);

    expect(r.code, r.stderr).toBe(0);
    const t = (await b.store.listTasks(b.org.id))[0]!;
    expect(t.priority).toBe(2);
    const events = await b.store.listEvents(t.id);
    expect(events.find((e) => e.type === "updated")!.actor).toEqual({ kind: "agent", name: "claude-code" });
    expect(events.at(-1)!.body).toContain("期日が 2 日後");
  });

  it("needs a reason and a priority from 1 to 4", async () => {
    const b = await board();
    await b.store.createTask(b.org.id, { title: "t", attachments: ATT });
    expect((await b.sb(["tasks", "priority", "EX-1", "2"])).code).toBe(1);
    expect((await b.sb(["tasks", "priority", "EX-1", "0", "--reason", "r"])).code).toBe(1);
    expect((await b.sb(["tasks", "priority", "EX-1", "high", "--reason", "r"])).code).toBe(1);
  });
});
