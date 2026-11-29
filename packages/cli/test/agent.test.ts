import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

async function todo(b: Awaited<ReturnType<typeof board>>, extra: { delegate?: string; project?: string } = {}) {
  return b.store.createTask(b.org.id, { title: "t", definition: DEF, attachments: ATT, state: "Todo", ...extra });
}

describe("sb — agent side", () => {
  it("claim takes the oldest claimable task meant for the agent and returns the project's handoffs", async () => {
    const b = await board({ SWARM_BOARD_AGENT: "codex" });
    await todo(b, { delegate: "grok" });
    await todo(b, { delegate: "codex", project: "ops" });
    await b.store.addHandoff(b.org.id, { project: "ops", text: "When legal asks, cc the owner" });
    const r = await b.sb(["claim", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({
      task: { identifier: "EX-2", state: { name: "In Progress" } },
      lease: { agent: "codex" },
      handoffs: [{ text: "When legal asks, cc the owner" }],
    });
  });

  it("claim exits 3 when there is nothing to claim", async () => {
    const b = await board();
    const r = await b.sb(["claim", "--agent", "codex"]);
    expect(r.code).toBe(3);
  });

  it("claim needs an agent name", async () => {
    const b = await board();
    await todo(b);
    const r = await b.sb(["claim", "EX-1"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/agent/);
  });

  it("heartbeat extends the lease the agent holds", async () => {
    const b = await board();
    await todo(b);
    await b.sb(["claim", "EX-1", "--agent", "codex"]);
    const r = await b.sb(["heartbeat", "EX-1", "--agent", "codex", "--ttl", "3600", "--json"]);
    expect(r.code).toBe(0);
    expect(Date.parse(r.json().expiresAt) - Date.now()).toBeGreaterThan(3500_000);
    expect((await b.sb(["heartbeat", "EX-1", "--agent", "grok"])).stderr).toMatch(/lease/);
  });

  // EX-122: an agent re-claimed by itself, and its run had no pane, so the human's message never reached it.
  it("claim records the herdr pane and workspace the agent runs in (herdr puts them in the env)", async () => {
    const b = await board({ SWARM_BOARD_AGENT: "claude-code", HERDR_PANE_ID: "w3C:p1M", HERDR_WORKSPACE_ID: "w3C" });
    await todo(b);
    const r = await b.sb(["claim", "EX-1", "--json"]);
    expect(r.json().run).toMatchObject({ herdrPane: "w3C:p1M", herdrWorkspace: "w3C" });

    const flags = await board({ SWARM_BOARD_AGENT: "claude-code", HERDR_PANE_ID: "w3C:p1M", HERDR_WORKSPACE_ID: "w3C" });
    await todo(flags);
    const f = await flags.sb(["claim", "EX-1", "--pane", "w5:p2", "--workspace", "w5", "--json"]);
    expect(f.json().run).toMatchObject({ herdrPane: "w5:p2", herdrWorkspace: "w5" });
  });

  it("heartbeat fills in the pane of a run that has none", async () => {
    const b = await board({ HERDR_PANE_ID: "w3C:p1M", HERDR_WORKSPACE_ID: "w3C" });
    const t = await todo(b);
    await b.store.claimTask(t.id, { agent: "codex" });

    expect((await b.sb(["heartbeat", "EX-1", "--agent", "codex"])).code).toBe(0);
    expect((await b.store.getTask(t.id))!.runs[0]).toMatchObject({ herdrPane: "w3C:p1M", herdrWorkspace: "w3C" });
  });

  it("submit hands the output and the premises in for review", async () => {
    const b = await board({ SWARM_BOARD_AGENT: "codex" });
    await todo(b);
    await b.sb(["claim", "EX-1"]);
    const r = await b.sb(["submit", "EX-1", "--to", "#legal thread", "--body", "-", "--premise", "owner is Sato", "--json"], {
      stdin: "the reply\n",
    });
    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({
      state: { name: "In Review" },
      output: { to: "#legal thread", body: "the reply\n" },
      premises: ["owner is Sato"],
    });
  });

  it.each([JSON.stringify({ kind: "slack.post", target: "C1/1.2", payload: { text: "hi" } }), "{nope"])(
    "submit refuses --effect and says what to do instead (%s)",
    async (effect) => {
      const b = await board({ SWARM_BOARD_AGENT: "codex" });
      const t = await todo(b);
      await b.sb(["claim", "EX-1"]);
      const r = await b.sb(["submit", "EX-1", "--body", "x", "--effect", effect]);
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(/^error: validation: .*今の swarm-board は外への送信を.*--kind permission/);
      expect(await b.store.getTask(t.id)).toMatchObject({ state: { name: "In Progress" }, output: null, effects: [] });
    },
  );

  it("ask waits for the human's answer and prints it", async () => {
    const b = await board({ SWARM_BOARD_AGENT: "grok" });
    const t = await todo(b);
    await b.sb(["claim", "EX-1"]);
    const pending = b.sb(["ask", "EX-1", "Which owner?", "--option", "Sato", "--option", "Ito"]);
    // the human answers from the inbox
    await until(async () => (await b.store.getTask(t.id))!.asks.some((a) => a.status === "open"));
    await b.store.act(t.id, "go", { option: 1 });
    const r = await pending;
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("Ito\n");
    const ask = (await b.store.getTask(t.id))!.asks[0]!;
    expect(ask).toMatchObject({ agent: "grok", kind: "question", payload: { question: "Which owner?", options: [{ label: "Sato" }, { label: "Ito" }] } });
    expect(ask.runId).toBe((await b.store.getTask(t.id))!.runs[0]!.id);
  });

  it("ask exits 2 when the human rejects it", async () => {
    const b = await board({ SWARM_BOARD_AGENT: "grok" });
    const t = await todo(b);
    await b.sb(["claim", "EX-1"]);
    const pending = b.sb(["ask", "EX-1", "May I post?", "--json"]);
    await until(async () => (await b.store.getTask(t.id))!.asks.length > 0);
    await b.store.act(t.id, "reject", { comment: "not yet" });
    const r = await pending;
    expect(r.code).toBe(2);
    expect(r.json()).toMatchObject({ status: "rejected" });
  });

  it("ask gives up after --timeout seconds with exit 124", async () => {
    const b = await board({ SWARM_BOARD_AGENT: "grok" });
    await todo(b);
    await b.sb(["claim", "EX-1"]);
    const r = await b.sb(["ask", "EX-1", "anyone?", "--timeout", "0.05"]);
    expect(r.code).toBe(124);
    expect(r.stderr).toMatch(/timeout/);
  });

  it("rules search finds the related decision rules and the person's past decisions", async () => {
    const b = await board();
    await b.store.addHandoff(b.org.id, { project: "web", text: "Slack に送る前は、宛先を本人に確認する" });
    await b.store.addHandoff(b.org.id, { project: "web", text: "議事録は当日中に共有する" });
    await b.store.addHandoff(b.org.id, { project: "ops", text: "宛先は ops のやり方で確認する" });
    const t = await todo(b, { project: "web" });
    await b.store.comment(t.id, "宛先は必ずスレッドにする");

    const r = await b.sb(["rules", "search", "宛先の確認", "--project", "web", "--json"]);
    expect(r.code).toBe(0);
    const hits = r.json() as Array<{ kind: string; text: string; task?: string }>;
    expect(hits[0]).toMatchObject({ kind: "rule", text: "Slack に送る前は、宛先を本人に確認する" });
    expect(hits).toContainEqual(expect.objectContaining({ kind: "decision", text: "宛先は必ずスレッドにする", task: t.identifier }));
    expect(hits.map((h) => h.text)).not.toContain("宛先は ops のやり方で確認する");
    expect(hits.map((h) => h.text)).not.toContain("議事録は当日中に共有する");

    const text = await b.sb(["rules", "search", "宛先", "--limit", "1"]);
    expect(text.stdout.trim().split("\n")).toHaveLength(1);
    expect(text.stdout).toMatch(/^rule\t/);
  });

  it("handoffs lists the project's active handoffs", async () => {
    const b = await board();
    await b.store.addHandoff(b.org.id, { project: "ops", text: "When X, do Y" });
    await b.store.addHandoff(b.org.id, { project: "web", text: "other" });
    const r = await b.sb(["handoffs", "ops"]);
    expect(r.stdout).toBe("When X, do Y\n");
  });
});

async function until(cond: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("condition never became true");
}
