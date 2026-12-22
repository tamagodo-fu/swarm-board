import { describe, expect, it } from "vitest";
import { connect, READY } from "./support.ts";

describe("swarm-board MCP — agent flow", () => {
  it("files, claims, asks, submits: the full agent loop", async () => {
    const { store, call } = await connect({ SWARM_BOARD_AGENT: "codex" });
    const created = await call("tasks_create", {
      title: "reply to legal",
      state: "Todo",
      outcome: "a reply",
      acceptance: ["names the owner"],
      deliverableForm: "a note",
      attachments: READY.attachments,
      project: "ops",
    });
    expect(created).toMatchObject({ identifier: "EX-1", state: { name: "Todo" } });
    await store.addHandoff(created.orgId, { project: "ops", text: "When legal asks, cc the owner" });

    const claimed = await call("claim", {});
    expect(claimed).toMatchObject({ task: { identifier: "EX-1" }, lease: { agent: "codex" }, handoffs: [{ text: "When legal asks, cc the owner" }] });
    const lease = await call("heartbeat", { task: "EX-1", ttlSeconds: 3600 });
    expect(Date.parse(lease.expiresAt) - Date.now()).toBeGreaterThan(3500_000);

    const pending = call("ask", { task: "EX-1", question: "Which owner?", options: ["Sato", "Ito"] });
    for (let i = 0; i < 100 && !(await store.getTask(created.id))!.asks.length; i++) await new Promise((r) => setTimeout(r, 5));
    await store.act(created.id, "go", { option: 0 });
    expect(await pending).toMatchObject({ status: "answered", answer: { text: "Sato" }, timedOut: false });

    const submitted = await call("submit", {
      task: "EX-1",
      body: "Sato owns it",
      to: "#legal thread",
    });
    expect(submitted).toMatchObject({ state: { name: "In Review" }, output: { body: "Sato owns it", to: "#legal thread" } });
  });

  it("submit refuses effects and says what to do instead", async () => {
    const { store, org, call } = await connect({ SWARM_BOARD_AGENT: "codex" });
    const t = await store.createTask(org.id, { title: "t", state: "Todo", ...READY });
    await store.claimTask(t.id, { agent: "codex" });
    const effects = [{ kind: "slack.post", target: "C1/1.2", payload: { text: "hi" } }];
    await expect(call("submit", { task: "EX-1", body: "x", effects })).rejects.toThrow(/^validation: .*今の swarm-board は外への送信を/);
    expect(await store.getTask(t.id)).toMatchObject({ state: { name: "In Progress" }, output: null, effects: [] });
  });

  // The server's SWARM_BOARD_RUN cannot change after it starts.
  it("works on the run it claimed itself, not the one it was started with", async () => {
    const { store, org, call } = await connect({ SWARM_BOARD_AGENT: "codex", SWARM_BOARD_RUN: "an-earlier-run" });
    const t = await store.createTask(org.id, { title: "t", state: "Todo", ...READY });
    await call("claim", { task: "EX-1" });
    await call("heartbeat", { task: "EX-1" });
    expect(await call("submit", { task: "EX-1", body: "x" })).toMatchObject({ state: { name: "In Review" } });
    expect((await store.getTask(t.id))!.state.name).toBe("In Review");
  });

  it("refuses a server whose run lost the lease", async () => {
    const { store, org, call } = await connect({ SWARM_BOARD_AGENT: "codex", SWARM_BOARD_RUN: "an-earlier-run" });
    const t = await store.createTask(org.id, { title: "t", state: "Todo", ...READY });
    await store.claimTask(t.id, { agent: "codex" });
    for (const [tool, args] of [["heartbeat", {}], ["submit", { body: "x" }], ["ask", { question: "?" }]] as const) {
      await expect(call(tool, { task: "EX-1", ...args })).rejects.toThrow(/^lease_not_held/);
    }
  });

  it("claim returns null when nothing is claimable", async () => {
    const { call } = await connect({ SWARM_BOARD_AGENT: "codex" });
    expect(await call("claim", {})).toBeNull();
  });

  it("ask reports timedOut when nobody answers in time", async () => {
    const { store, org, call } = await connect({ SWARM_BOARD_AGENT: "grok" });
    const t = await store.createTask(org.id, { title: "t", state: "Todo", ...READY });
    await store.claimTask(t.id, { agent: "grok" });
    expect(await call("ask", { task: "EX-1", question: "anyone?", timeoutSeconds: 0.05 })).toMatchObject({ status: "open", timedOut: true });
  });

  it("returns core errors as tool errors with their code", async () => {
    const { call } = await connect();
    await expect(call("tasks_get", { task: "EX-9" })).rejects.toThrow(/^not_found/);
    await expect(call("claim", { task: "EX-9" })).rejects.toThrow(/agent/);
  });
});

describe("swarm-board MCP — human operations", () => {
  it("are offered only with SWARM_BOARD_MCP_HUMAN=1 and no agent identity", async () => {
    const human = (await (await connect({ SWARM_BOARD_MCP_HUMAN: "1" })).client.listTools()).tools.map((t) => t.name);
    expect(human).toEqual(expect.arrayContaining(["tasks_go", "tasks_reject", "tasks_archive", "tasks_move", "tasks_snooze", "tasks_undo"]));
    const agentToo = (await (await connect({ SWARM_BOARD_MCP_HUMAN: "1", SWARM_BOARD_AGENT: "codex" })).client.listTools()).tools.map((t) => t.name);
    expect(agentToo).not.toContain("tasks_go");
  });

  it("files a Todo without a definition for the human's client only", async () => {
    const agent = await connect({ SWARM_BOARD_AGENT: "codex" });
    await expect(agent.call("tasks_create", { title: "t", state: "Todo" })).rejects.toThrow(/^missing_definition/);
    const human = await connect({ SWARM_BOARD_MCP_HUMAN: "1" });
    expect(await human.call("tasks_create", { title: "t", state: "Todo" })).toMatchObject({ state: { name: "Todo" } });
  });

  it("go approves a review, move/snooze/undo work like the board", async () => {
    const { store, org, call } = await connect({ SWARM_BOARD_MCP_HUMAN: "1" });
    const t = await store.createTask(org.id, { title: "t", state: "Todo", ...READY });
    await store.claimTask(t.id, { agent: "codex" });
    await store.submitForReview(t.id, "codex", { output: { body: "v1" } });
    expect(await call("tasks_go", { task: "EX-1" })).toMatchObject({ state: { name: "Done" } });
    expect((await call("tasks_undo", {})).task.state.name).toBe("In Review");

    const u = await store.createTask(org.id, { title: "u" });
    expect(await call("tasks_move", { task: u.identifier, state: "Backlog", resumeOn: "2099-01-05" })).toMatchObject({ state: { name: "Backlog" }, resumeOn: "2099-01-05" });
    expect((await call("tasks_snooze", { task: u.identifier })).putOffAt).toEqual(expect.any(String));
    expect((await call("tasks_snooze", { task: u.identifier, clear: true })).putOffAt).toBeNull();
    expect(await call("tasks_archive", { task: u.identifier })).toMatchObject({ state: { name: "Canceled" } });
  });

  it("lets an agent put its task On Hold with a day to go back", async () => {
    const { store, org, call } = await connect();
    const t = await store.createTask(org.id, { title: "t", state: "Todo", ...READY });
    await store.claimTask(t.id, { agent: "codex" });
    const held = await call("tasks_state", { task: t.identifier, agent: "codex", state: "Backlog", reason: "later", resumeOn: "2099-01-05" });
    expect(held).toMatchObject({ state: { name: "Backlog" }, resumeOn: "2099-01-05" });
  });

  it("knows the task it claimed itself, when it was started with none", async () => {
    const { store, org, call } = await connect({ SWARM_BOARD_AGENT: "codex" });
    await store.createTask(org.id, { title: "mine", state: "Todo", ...READY });
    await store.createTask(org.id, { title: "other" });
    await call("claim", { task: "EX-1" });
    expect(await call("comment", { task: "EX-1", body: "半分" })).toMatchObject({ actor: { name: "codex" } });
    expect(await call("comment", { task: "EX-2", body: "先に片付いた" })).toMatchObject({ actor: { name: "codex (EX-1)" } });
  });

  it("lets an agent comment on another task, saying which task it works on", async () => {
    const env: Record<string, string> = { SWARM_BOARD_AGENT: "codex" };
    const { store, org, call } = await connect(env);
    env.SWARM_BOARD_TASK = (await store.createTask(org.id, { title: "mine" })).id;
    await store.createTask(org.id, { title: "other" });
    expect(await call("comment", { task: "EX-2", body: "先に片付いた" })).toMatchObject({ type: "comment", actor: { kind: "agent", name: "codex (EX-1)" }, body: "先に片付いた" });
  });
});
