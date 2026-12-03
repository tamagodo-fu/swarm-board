import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

describe("sb tasks — human operations", () => {
  it("go approves a Triage definition into Todo", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "t", definition: DEF, attachments: ATT });
    const r = await sb(["tasks", "go", "EX-1", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json().state.name).toBe("Todo");
  });

  it("go answers an open question ask with an option letter", async () => {
    const { store, org, sb } = await board();
    const t = await store.createTask(org.id, { title: "t", definition: DEF, attachments: ATT, state: "Todo" });
    await store.claimTask(t.id, { agent: "grok" });
    const ask = await store.openAsk(t.id, { agent: "grok", kind: "question", payload: { question: "which?", options: [{ label: "A" }, { label: "B" }] } });
    await sb(["tasks", "go", "EX-1", "--option", "b"]);
    expect(await store.getAsk(ask.id)).toMatchObject({ status: "answered", answer: { option: 1, text: "B" } });
  });

  it("go with --comment on a review sends it back with feedback", async () => {
    const { store, org, sb } = await board();
    const t = await store.createTask(org.id, { title: "t", definition: DEF, attachments: ATT, state: "Todo" });
    await store.claimTask(t.id, { agent: "codex" });
    await store.submitForReview(t.id, "codex", { output: { body: "v1" } });
    const r = await sb(["tasks", "go", "EX-1", "--comment", "shorter", "--json"]);
    expect(r.json().state.name).toBe("In Progress");
  });

  it("reject sends a Triage task back to drafting", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "t", definition: DEF, attachments: ATT });
    const r = await sb(["tasks", "reject", "EX-1", "--comment", "wrong goal", "--json"]);
    expect(r.json()).toMatchObject({ state: { name: "Triage" }, drafting: true });
  });

  it("archive cancels the task", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "t" });
    const r = await sb(["tasks", "archive", "EX-1", "--json"]);
    expect(r.json().state.name).toBe("Canceled");
  });

  it("move drags a task to another column, by any spelling of the state", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "t" });
    const r = await sb(["tasks", "move", "EX-1", "backlog", "--json"]);
    expect(r.json().state.name).toBe("Backlog");
  });

  it("move goes off the usual route too: any state, and Todo without a definition", async () => {
    const { store, org, sb } = await board();
    const t = await store.createTask(org.id, { title: "t" });
    for (const to of ["Done", "In Progress", "In Review", "Todo"]) {
      const r = await sb(["tasks", "move", "EX-1", to, "--json"]);
      expect(r.code, r.stderr).toBe(0);
      expect(r.json().state.name).toBe(to);
    }
    expect((await store.getTask(t.id))!.definition).toBeNull();
  });

  it("files a Todo without a definition for the human, not for an agent or the Chief of Staff", async () => {
    const argv = ["tasks", "create", "--title", "t", "--state", "Todo"];
    expect((await (await board()).sb(argv)).code).toBe(0);
    for (const env of [{ SWARM_BOARD_AGENT: "codex" }, { SWARM_BOARD_CHIEF_OF_STAFF_CALL: "/nowhere" }] as Record<string, string>[]) {
      const r = await (await board(env)).sb(argv);
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(/missing_definition/);
    }
  });

  it("snooze puts the task at the end of the line, with its comment, until --clear", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "t", definition: DEF, attachments: ATT });
    const r = await sb(["tasks", "snooze", "EX-1", "--comment", "来週", "--json"]);
    expect(r.code, r.stderr).toBe(0);
    expect((await store.getTask("EX-1"))!.putOffAt).not.toBeNull();
    expect((await sb(["tasks", "snooze", "EX-1", "--clear", "--json"])).json().putOffAt).toBeNull();
  });

  it("refuses human operations from an agent's environment (SWARM_BOARD_AGENT set)", async () => {
    const { store, org, sb } = await board({ SWARM_BOARD_AGENT: "codex" });
    const t = await store.createTask(org.id, { title: "t", definition: DEF, attachments: ATT, state: "Todo" });
    await store.claimTask(t.id, { agent: "codex" });
    await store.submitForReview(t.id, "codex", { output: { body: "v1" } });
    for (const argv of [["tasks", "go", "EX-1"], ["tasks", "reject", "EX-1"], ["tasks", "archive", "EX-1"], ["tasks", "move", "EX-1", "Done"], ["tasks", "snooze", "EX-1", "--clear"], ["tasks", "undo"]]) {
      const r = await sb(argv);
      expect(r.code, argv.join(" ")).toBe(1);
      expect(r.stderr).toMatch(/human/);
    }
    expect((await store.getTask(t.id))!.state.name).toBe("In Review");
  });

  it("strips terminal control characters from agent-written text", async () => {
    const { store, org, sb } = await board();
    const t = await store.createTask(org.id, { title: "t", definition: DEF, attachments: ATT, state: "Todo" });
    await store.claimTask(t.id, { agent: "codex" });
    await store.submitForReview(t.id, "codex", { output: { body: "ok\u001b]52;c;ZXZpbA==\u0007\u001b[2Jdone\u009b" } });
    const r = await sb(["tasks", "get", "EX-1"]);
    expect(r.stdout).toContain("ok]52;c;ZXZpbA==[2Jdone\n");
    expect(r.stdout).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  });

  it("undo reverses the last human operation in the org", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "t" });
    await sb(["tasks", "archive", "EX-1"]);
    const r = await sb(["tasks", "undo", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json().task.state.name).toBe("Triage");
    expect((await sb(["tasks", "undo"])).stderr).toMatch(/nothing_to_undo/);
  });
});
