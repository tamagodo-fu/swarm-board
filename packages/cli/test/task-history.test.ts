import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

describe("sb tasks get --history shows what happened on the task", () => {
  it("lists the comments and state changes, oldest first, in text and JSON", async () => {
    const b = await board();
    const t = await b.store.createTask(b.org.id, { title: "Reply to legal", definition: DEF, attachments: ATT });
    await b.store.comment(t.id, "法務の返事待ち", { kind: "human", name: "you" });

    const text = await b.sb(["tasks", "get", t.identifier, "--history"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain("Reply to legal");
    expect(text.stdout).toMatch(/history:\n[\s\S]*created[\s\S]*comment\s+you\s+法務の返事待ち/);

    const json = (await b.sb(["tasks", "get", t.identifier, "--history", "--json"])).json();
    expect(json.identifier).toBe(t.identifier);
    expect(json.history.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(["created", "comment"]));
  });

  it("leaves the plain output as it was", async () => {
    const b = await board();
    const t = await b.store.createTask(b.org.id, { title: "Reply to legal", definition: DEF, attachments: ATT });
    const json = (await b.sb(["tasks", "get", t.identifier, "--json"])).json();
    expect(json.history).toBeUndefined();
  });
});

describe("sb tasks get --history says repeated handoffs once", () => {
  it("keeps only the new lines of a later handoffs_attached and names the seq that has the rest", async () => {
    const { historyOnce } = await import("../src/commands.ts");
    const e = (seq: number, type: string, body: string) => ({ seq, type, body });
    const out = historyOnce([e(1, "handoffs_attached", "rule A\nrule B"), e(2, "comment", "rule A"), e(3, "handoffs_attached", "rule A\nrule B\nrule C"), e(4, "handoffs_attached", "rule A\nrule B")]);
    expect(out.map((x) => x.body)).toEqual(["rule A\nrule B", "rule A", "rule C\n(the other 2 lines as in seq 1)", "(the other 2 lines as in seq 1)"]);
  });
});

describe("sb tasks list --brief", () => {
  it("gives open tasks a row each and finished ones by identifier and title, and short rows in JSON", async () => {
    const b = await board();
    const open = await b.store.createTask(b.org.id, { title: "Reply to legal", definition: DEF, attachments: ATT });
    const text = await b.sb(["tasks", "list", "--brief"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(new RegExp(`^identifier\\tstate[^\\n]*\\n${open.identifier}\\t${open.state.name}\\tp\\d\\t[^\\n]*\\tReply to legal\\n`));
    const json = (await b.sb(["tasks", "list", "--brief", "--json"])).json();
    expect(json[0]).toMatchObject({ identifier: open.identifier, title: "Reply to legal", openAsks: 0, output: null });
    expect(json[0].description).toBeUndefined();
  });
});
