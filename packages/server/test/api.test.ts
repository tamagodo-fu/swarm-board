import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEF, SRC, makeApp } from "./support.ts";

let t: Awaited<ReturnType<typeof makeApp>>;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(() => t.cleanup());

describe("inbox and the 3 human actions", () => {
  it("serves the inbox one by one, and go (↵) on a definition moves the task to Todo", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF, goal: "g/KR1" });
    await t.store.createTask(ex.id, { title: "B", attachments: SRC, definition: DEF, goal: "g/KR1" });

    const inbox = await t.call("GET", "/api/orgs/EX/inbox");
    expect(inbox.body.map((i: { kind: string; task: { title: string } }) => [i.kind, i.task.title])).toEqual([
      ["definition", "A"],
      ["definition", "B"],
    ]);

    const res = await t.call("POST", `/api/tasks/${a.identifier}/act`, { action: "go" });
    expect(res.status).toBe(200);
    expect(res.body.state.name).toBe("Todo");
    expect((await t.call("GET", "/api/orgs/EX/inbox")).body.map((i: { task: { title: string } }) => i.task.title)).toEqual(["B"]);
  });

  it("approves a definition without a goal (chores have none)", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF });

    const res = await t.call("POST", `/api/tasks/${a.id}/act`, { action: "go" });

    expect(res.status).toBe(200);
    expect(res.body.state.name).toBe("Todo");
  });

  it("undo (z) reverses the last human action in the org", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF, goal: "g/KR1" });
    await t.call("POST", `/api/tasks/${a.id}/act`, { action: "archive" });

    const res = await t.call("POST", "/api/orgs/EX/undo");

    expect(res.status).toBe(200);
    expect((await t.call("GET", `/api/tasks/${a.id}`)).body.task.state.name).toBe("Triage");
    expect((await t.call("POST", "/api/orgs/EX/undo")).status).toBe(409);
  });

  it("answers a question ask with an option index", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF, goal: "g/KR1", state: "Todo" });
    await t.store.claimTask(a.id, { agent: "claude-code" });
    await t.store.openAsk(a.id, { agent: "claude-code", kind: "question", payload: { question: "どれ?", options: [{ label: "甲" }, { label: "乙" }] } });

    const res = await t.call("POST", `/api/tasks/${a.id}/act`, { action: "go", option: 1 });

    expect(res.status).toBe(200);
    expect(res.body.asks[0].answer.text).toBe("乙");
  });

  it("later (l) snoozes the item to the end of the inbox", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF });
    await t.store.createTask(ex.id, { title: "B", attachments: SRC, definition: DEF });

    await t.call("POST", `/api/tasks/${a.id}/later`);

    expect((await t.call("GET", "/api/orgs/EX/inbox")).body.map((i: { task: { title: string } }) => i.task.title)).toEqual(["B", "A"]);
  });
});

const GOALS = [
  { key: "room/O1", type: "Objective" as const, kind: null, parentKey: null, objectiveKey: null, statement: "速く", milestone: null, source: "okr.yaml", version: "36" },
  { key: "room/KR1-1", type: "Key Result" as const, kind: "committed", parentKey: null, objectiveKey: "room/O1", statement: "理想値", milestone: "3 つ", source: "okr.yaml", version: "36" },
];

describe("board", () => {
  it("adds a task with + (title, source URL, project, goal) into Triage", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    await t.store.syncGoals(ex.id, "okr.yaml", GOALS);

    const res = await t.call("POST", "/api/orgs/EX/tasks", {
      title: "部署の一覧を作る",
      url: "https://example.slack.com/p1",
      project: "example-hub",
      goal: "room/KR1-1",
    });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ identifier: "EX-1", state: { name: "Triage" }, goal: "room/KR1-1", project: "example-hub" });
    expect(res.body.attachments[0].url).toBe("https://example.slack.com/p1");
    const list = await t.call("GET", "/api/orgs/EX/tasks");
    expect(list.body.map((x: { title: string }) => x.title)).toEqual(["部署の一覧を作る"]);
  });

  it("refuses + without a goal when the org has goals, and without a source URL", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    await t.store.syncGoals(ex.id, "okr.yaml", GOALS);

    const noGoal = await t.call("POST", "/api/orgs/EX/tasks", { title: "x", url: "https://e.com/1" });
    const unknownGoal = await t.call("POST", "/api/orgs/EX/tasks", { title: "x", url: "https://e.com/1", goal: "room/KR9" });
    const noUrl = await t.call("POST", "/api/orgs/EX/tasks", { title: "x", goal: "room/KR1-1" });

    expect([noGoal.status, unknownGoal.status, noUrl.status]).toEqual([201, 400, 400]);
    expect((await t.call("GET", "/api/orgs/EX/tasks")).body).toHaveLength(1);
  });

  it("allows + without a goal in an org that has no goal source, into Backlog", async () => {
    await t.store.createOrg({ key: "PER", name: "Personal" });

    const res = await t.call("POST", "/api/orgs/PER/tasks", { title: "x", url: "https://e.com/1", state: "Backlog" });

    expect(res.status).toBe(201);
    expect(res.body.state.name).toBe("Backlog");
  });

  it("moves a card by drag to any state, and refuses a state that does not exist", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF, goal: "g/KR1" });

    const ok = await t.call("POST", `/api/tasks/${a.id}/move`, { to: "Backlog" });
    const off = await t.call("POST", `/api/tasks/${a.id}/move`, { to: "Done" });
    const no = await t.call("POST", `/api/tasks/${a.id}/move`, { to: "Doing" });

    expect(ok.status).toBe(200);
    expect(ok.body.state.name).toBe("Backlog");
    expect(off.body.state.name).toBe("Done");
    expect(no.status).toBe(400);
  });

  it("lists goals exactly as synced, and projects", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    await t.store.syncGoals(ex.id, "okr.yaml", GOALS);
    await t.store.ensureProject(ex.id, "legal-app");

    const goals = await t.call("GET", "/api/orgs/EX/goals");
    const projects = await t.call("GET", "/api/orgs/EX/projects");

    expect(goals.body.map((g: { key: string }) => g.key).sort()).toEqual(["room/KR1-1", "room/O1"]);
    expect(projects.body.map((p: { name: string }) => p.name)).toEqual(["legal-app"]);
  });

  it("returns 404 for an unknown org or task", async () => {
    expect((await t.call("GET", "/api/orgs/NOPE/tasks")).status).toBe(404);
    expect((await t.call("GET", "/api/tasks/NOPE-1")).status).toBe(404);
  });
});

describe("messages (compose box)", () => {
  it("hands a message for the secretary to the sink", async () => {
    await t.cleanup();
    const sent: unknown[] = [];
    t = await makeApp({ sink: { send: async (m) => void sent.push(m) } });
    await t.store.createOrg({ key: "EX", name: "Example" });

    const res = await t.call("POST", "/api/messages", { org: "EX", to: "secretary", body: "EX-8 どうなってる?", model: "Fable 5.2" });

    expect(res.status).toBe(202);
    expect(sent).toEqual([expect.objectContaining({ kind: "say", to: { kind: "secretary" }, body: "EX-8 どうなってる?", model: "Fable 5.2" })]);
  });

  it("sends straight to a task's agent and leaves it in the task history", async () => {
    await t.cleanup();
    const sent: unknown[] = [];
    t = await makeApp({ sink: { send: async (m) => void sent.push(m) } });
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF, goal: "g/KR1", state: "Todo", delegate: "codex" });
    await t.store.claimTask(a.id, { agent: "codex" });

    const res = await t.call("POST", "/api/messages", { org: "EX", to: a.identifier, body: "表は 3 列で" });

    expect(res.status).toBe(202);
    expect(sent).toEqual([expect.objectContaining({ to: { kind: "task", taskId: a.id, identifier: "EX-1", agent: "codex" }, body: "表は 3 列で" })]);
    const events = (await t.call("GET", `/api/tasks/${a.id}`)).body.events;
    expect(events.at(-1)).toMatchObject({ type: "comment", body: "表は 3 列で", actor: { kind: "human" } });
  });

  it("rejects an empty message and a task from another org", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const per = await t.store.createOrg({ key: "PER", name: "Personal" });
    const p = await t.store.createTask(per.id, { title: "P", attachments: SRC });
    void ex;

    expect((await t.call("POST", "/api/messages", { org: "EX", to: "secretary", body: "  " })).status).toBe(400);
    expect((await t.call("POST", "/api/messages", { org: "EX", to: p.id, body: "x" })).status).toBe(400);
  });

  it("stop gives the task back to Todo and tells the sink", async () => {
    await t.cleanup();
    const sent: Array<{ kind: string }> = [];
    t = await makeApp({ sink: { send: async (m) => void sent.push(m) } });
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF, goal: "g/KR1", state: "Todo" });
    await t.store.claimTask(a.id, { agent: "codex" });

    const res = await t.call("POST", `/api/tasks/${a.id}/stop`);

    expect(res.status).toBe(200);
    expect(res.body.state.name).toBe("Todo");
    expect(sent.map((m) => m.kind)).toEqual(["stop"]);
  });

  it("a move that takes the task from its agent tells the sink to stop the pane; other moves do not", async () => {
    await t.cleanup();
    const sent: Array<{ kind: string }> = [];
    t = await makeApp({ sink: { send: async (m) => void sent.push(m) } });
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", state: "Todo" });
    await t.call("POST", `/api/tasks/${a.id}/move`, { to: "Backlog" });
    expect(sent).toEqual([]);
    await t.store.move(a.id, "Todo");
    await t.store.claimTask(a.id, { agent: "codex" });

    const res = await t.call("POST", `/api/tasks/${a.id}/move`, { to: "Backlog", comment: "今は置く" });

    expect(res.body).toMatchObject({ state: { name: "Backlog" }, lease: null });
    expect(sent.map((m) => m.kind)).toEqual(["stop"]);
  });

  it("stop is your action: the history says you stopped it, and undo (z) gives the task back to the agent", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF, goal: "g/KR1", state: "Todo" });
    await t.store.claimTask(a.id, { agent: "codex" });

    await t.call("POST", `/api/tasks/${a.id}/stop`);

    const events = (await t.call("GET", `/api/tasks/${a.id}`)).body.events;
    expect(events.at(-1)).toMatchObject({ type: "stopped", actor: { kind: "human", name: "you" } });
    expect((await t.call("POST", "/api/orgs/EX/undo")).status).toBe(200);
    const back = (await t.call("GET", `/api/tasks/${a.id}`)).body.task;
    expect([back.state.name, back.lease?.agent]).toEqual(["In Progress", "codex"]);
  });
});

describe("conversation with the secretary", () => {
  it("keeps what you said to the secretary and the secretary's reply, with the tasks it points to", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    await t.store.createTask(ex.id, { title: "A", attachments: SRC });
    await t.call("POST", "/api/messages", { org: "EX", to: "secretary", body: "EX-1 どうなってる?" });

    const reply = await t.call("POST", "/api/orgs/EX/conversation", { author: "secretary", body: "EX-1 は定義の下書き中です", refs: ["EX-1"] });

    expect(reply.status).toBe(201);
    const res = await t.call("GET", "/api/orgs/EX/conversation");
    expect(res.body.map((m: { author: string; body: string; refs: string[] }) => [m.author, m.body, m.refs])).toEqual([
      ["you", "EX-1 どうなってる?", []],
      ["secretary", "EX-1 は定義の下書き中です", ["EX-1"]],
    ]);
    const after = await t.call("GET", `/api/orgs/EX/conversation?afterSeq=${res.body[0].seq}`);
    expect(after.body.map((m: { body: string }) => m.body)).toEqual(["EX-1 は定義の下書き中です"]);
  });

  it("does not record a line sent straight to a task's agent in the org conversation", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC });
    await t.call("POST", "/api/messages", { org: "EX", to: a.id, body: "表は 3 列で" });

    expect((await t.call("GET", "/api/orgs/EX/conversation")).body).toEqual([]);
  });

  it("refuses an empty reply, an unknown author and a reference to a missing task", async () => {
    await t.store.createOrg({ key: "EX", name: "Example" });
    const post = (b: unknown) => t.call("POST", "/api/orgs/EX/conversation", b);

    expect((await post({ author: "secretary", body: " " })).status).toBe(400);
    expect((await post({ author: "boss", body: "hi" })).status).toBe(400);
    expect((await post({ author: "secretary", body: "see", refs: ["EX-9"] })).status).toBe(400);
    expect((await post({ author: "secretary", body: "see", refs: "EX-1" })).status).toBe(400);
    expect((await t.call("GET", "/api/orgs/EX/conversation?afterSeq=x")).status).toBe(400);
  });
});

describe("task fields", () => {
  it("sets the goal of a task from the panel", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    await t.store.syncGoals(ex.id, "okr.yaml", GOALS);
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC, definition: DEF });

    const res = await t.call("PATCH", `/api/tasks/${a.id}`, { goal: "room/KR1-1" });
    const unknown = await t.call("PATCH", `/api/tasks/${a.id}`, { goal: "room/NOPE" });

    expect(res.body.goal).toBe("room/KR1-1");
    expect(unknown.status).toBe(400);
  });
});

describe("summary", () => {
  it("counts done tasks, FB rate and tasks per project", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const mk = async (title: string) => {
      const x = await t.store.createTask(ex.id, { title, attachments: SRC, definition: DEF, goal: "g/KR1", state: "Todo", project: "hub" });
      await t.store.claimTask(x.id, { agent: "codex" });
      await t.store.submitForReview(x.id, "codex", { output: { body: "done" } });
      return x;
    };
    const a = await mk("A");
    await mk("B");
    await t.store.act(a.id, "go", { comment: "直して" });
    await t.store.claimTask(a.id, { agent: "codex" });
    await t.store.submitForReview(a.id, "codex", { output: { body: "v2" } });
    await t.store.act(a.id, "go");
    await t.store.createTask(ex.id, { title: "C", attachments: SRC, project: "legal" });

    const res = await t.call("GET", "/api/orgs/EX/summary");

    expect(res.body).toMatchObject({ done: 1, doneWithoutFeedback: 0, feedbackRate: 1 });
    expect(res.body.projects).toEqual([
      { project: "hub", goals: ["g/KR1"], triage: 0, inProgress: 0, inReview: 1, done: 1 },
      { project: "legal", goals: [], triage: 1, inProgress: 0, inReview: 0, done: 0 },
    ]);
  });
});

describe("live changes (SSE)", () => {
  it("pushes a change event when the ledger changes outside the server (CLI, runner)", async () => {
    await t.cleanup();
    t = await makeApp({ pollMs: 50 });
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const res = await t.app.request("/api/orgs/EX/stream");
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    const readUntil = async (needle: string) => {
      let acc = "";
      while (!acc.includes(needle)) acc += dec.decode((await reader.read()).value);
      return acc;
    };
    await readUntil("event: ready");

    await t.store.createTask(ex.id, { title: "from the CLI", attachments: SRC });
    expect(await readUntil("event: change")).toContain("event: change");

    await t.store.addOrgMessage(ex.id, { author: "secretary", body: "返事です" });
    expect(await readUntil("event: change")).toContain("event: change");

    await t.store.syncGoals(ex.id, "okr.yaml", GOALS);
    expect(await readUntil("event: change")).toContain("event: change");
    await reader.cancel();
  });
});

describe("local-only guard", () => {
  it("refuses another site's request (CSRF) and a foreign Host (DNS rebinding)", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    const a = await t.store.createTask(ex.id, { title: "A", attachments: SRC });
    const post = (headers: Record<string, string>) =>
      t.app.request(`http://localhost:4517/api/tasks/${a.id}/act`, {
        method: "POST",
        headers: { "content-type": "text/plain", ...headers },
        body: JSON.stringify({ action: "archive" }),
      });

    expect((await post({ origin: "https://evil.example" })).status).toBe(403);
    expect((await t.app.request("http://evil.example/api/orgs")).status).toBe(403);
    expect((await t.call("GET", `/api/tasks/${a.id}`)).body.task.state.name).toBe("Triage");
    expect((await post({ origin: "http://localhost:4517" })).status).toBe(200);
    expect((await t.app.request("http://127.0.0.1:4517/api/orgs")).status).toBe(200);
  });
});

describe("orgs", () => {
  it("lists orgs with how many items wait on you in each", async () => {
    const ex = await t.store.createOrg({ key: "EX", name: "Example" });
    await t.store.createOrg({ key: "PER", name: "Personal" });
    await t.store.createTask(ex.id, { title: "定義待ち", attachments: SRC, definition: DEF });

    const res = await t.call("GET", "/api/orgs");

    expect(res.status).toBe(200);
    expect(res.body.map((o: { key: string; waiting: number }) => [o.key, o.waiting])).toEqual([
      ["EX", 1],
      ["PER", 0],
    ]);
  });
});
