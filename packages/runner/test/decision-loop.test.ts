import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Distiller, DistillInput } from "@swarm-board/handoff";
import { describe, expect, it } from "vitest";
import { claudeDecisionProposer, createDecisionLoop } from "../src/index.ts";
import { DEF, world, type World } from "./support.ts";

/** A task in `project` the person sent back with feedback (a real FB event). */
async function feedback(w: World, project: string, fb: string) {
  const t = await w.todo({ project });
  await w.store.claimTask(t.id, { agent: "claude-code" });
  await w.store.submitForReview(t.id, "claude-code", { output: { body: "draft" } });
  return w.store.act(t.id, "go", { comment: fb });
}

/** Fake distiller: records its input and promotes every decision as-is. */
function recordingDistiller(): Distiller & { calls: DistillInput[] } {
  const calls: DistillInput[] = [];
  const d = async (input: DistillInput) => {
    calls.push(input);
    return input.decisions.map((x) => ({ text: `When in doubt: ${x.body}`, sourceEventIds: [x.eventId] }));
  };
  return Object.assign(d, { calls });
}

const stateDir = () => mkdtempSync(join(tmpdir(), "sb-decision-loop-"));

describe("daily distillation of decision rules", () => {
  it("distils each project once a day, and only the decisions made since the last run", async () => {
    const w = await world();
    await feedback(w, "web", "Add people to the group, not one by one");
    await feedback(w, "api", "Quote the source in every answer");
    const distiller = recordingDistiller();
    const loop = createDecisionLoop({ store: w.store, org: "EX", stateDir: stateDir(), distiller, now: () => w.clock.now });

    await loop.tick();
    expect(distiller.calls.map((c) => c.project).sort()).toEqual(["api", "web"]);
    expect((await w.store.listHandoffs(w.org.id, "web")).map((h) => h.text)).toEqual(["When in doubt: Add people to the group, not one by one"]);

    // Later the same day: nothing runs, even with a new decision.
    w.clock.advance(3 * 3600_000);
    await feedback(w, "web", "Reply in the thread");
    await loop.tick();
    expect(distiller.calls).toHaveLength(2);

    // The next day: only the new decision is shown.
    w.clock.advance(24 * 3600_000);
    await loop.tick();
    expect(distiller.calls.slice(2).map((c) => [c.project, c.decisions.map((d) => d.body)])).toEqual([["web", ["Reply in the thread"]]]);
  });

  it("alerts a failing project, goes on with the others, and retries the failed one the next day", async () => {
    const w = await world();
    await feedback(w, "api", "Quote the source in every answer");
    await feedback(w, "web", "Add people to the group");
    const alerts: string[] = [];
    let down = true;
    const ok = recordingDistiller();
    const distiller: Distiller = async (input) => {
      if (down && input.project === "api") throw new Error("claude exited 1");
      return ok(input);
    };
    const loop = createDecisionLoop({ store: w.store, org: "EX", stateDir: stateDir(), distiller, now: () => w.clock.now, onAlert: (m) => alerts.push(m) });

    await loop.tick();
    expect(alerts).toEqual([expect.stringContaining("api")]);
    expect(ok.calls.map((c) => c.project)).toEqual(["web"]);

    down = false;
    w.clock.advance(24 * 3600_000);
    await loop.tick();
    expect(ok.calls.slice(1).map((c) => [c.project, c.decisions.map((d) => d.body)])).toEqual([["api", ["Quote the source in every answer"]]]);
  });
});

/** Make the fake claude answer the weekly proposal with `candidates`. */
function proposes(w: World, candidates: unknown[]) {
  w.fakes.reply("claude", "-p --no-session-persistence", {
    stdout: JSON.stringify([{ type: "result", result: JSON.stringify({ candidates }) }]),
  });
}
const proposalCalls = (w: World) => w.fakes.calls("claude").filter((c) => c.args.slice(0, 2).join(" ") === "-p --no-session-persistence");

describe("weekly decisions proposal", () => {
  // 2026-11-23 is a Monday; 00:00Z = 09:00 in Japan.
  const MONDAY_9_JST = new Date("2026-11-23T00:00:00.000Z");

  async function weeklyWorld() {
    const w = await world();
    const dir = stateDir();
    const make = () =>
      createDecisionLoop({
        store: w.store,
        org: "EX",
        stateDir: dir,
        distiller: async () => [],
        proposer: claudeDecisionProposer({ env: { ...w.fakes.env, ANTHROPIC_API_KEY: "sk-should-be-removed" } }),
        now: () => w.clock.now,
      });
    return { w, loop: make(), make };
  }

  it("on Monday morning, files one Triage task with the week's candidates, once a week", async () => {
    const { w, loop, make } = await weeklyWorld();
    w.clock.now = new Date("2026-11-20T00:00:00.000Z");
    const a = await feedback(w, "web", "Keep the group-based permissions; per-person grants drift");
    const b = await feedback(w, "web", "Drop the old template for good");
    await feedback(w, "api", "Use the thread");
    w.clock.now = new Date(MONDAY_9_JST.getTime() - 60_000);
    await loop.tick();
    expect(proposalCalls(w)).toHaveLength(0); // Monday 08:59 in Japan: not yet

    proposes(w, [
      { title: "permissions-by-group", decision: "権限はグループで管理する", reason: "個別付与は漂流する", alternatives: ["個別に付与する"], taskIds: [a.identifier] },
      { title: "drop-old-template", decision: "旧テンプレートを廃止する", reason: "二重管理になる", alternatives: [], taskIds: [b.identifier, "EX-999"] },
    ]);
    w.clock.now = MONDAY_9_JST;
    await loop.tick();

    const [call] = proposalCalls(w);
    expect(call!.env.ANTHROPIC_API_KEY).toBeUndefined();
    const prompt = call!.args.at(-1)!;
    expect(prompt).toContain("Keep the group-based permissions; per-person grants drift");
    expect(prompt).toContain("Use the thread");

    const filed = (await w.store.listTasks(w.org.id, { states: ["Triage"] })).filter((t) => t.title.startsWith("今週の decisions 候補"));
    expect(filed).toHaveLength(1);
    const task = filed[0]!;
    expect(task).toMatchObject({ title: "今週の decisions 候補(2 件)", delegate: "claude-code", project: "web" });
    const outcome = task.definition!.outcome;
    for (const s of ["権限はグループで管理する", "個別付与は漂流する", "個別に付与する", a.identifier, "旧テンプレートを廃止する", b.identifier]) expect(outcome).toContain(s);
    expect(outcome).not.toContain("EX-999"); // a task id that was not in the week's history is dropped
    expect(task.attachments.map((x) => x.title)).toEqual([`${a.identifier} ${a.title}`, `${b.identifier} ${b.title}`]);
    // The person's "go" is the approval: the task leaves Triage for the agent.
    expect((await w.store.act(task.id, "go")).state.name).toBe("Todo");

    // The same week: not again, even after a restart (state on disk) and later ticks.
    w.clock.advance(2 * 24 * 3600_000);
    await make().tick();
    await loop.tick();
    expect(proposalCalls(w)).toHaveLength(1);
  });

  it("delegates the candidates to Codex in an org that runs only Codex", async () => {
    const w = await world();
    const orgs = join(w.fakes.root, "codex-orgs");
    mkdirSync(join(orgs, "ex"), { recursive: true });
    writeFileSync(join(orgs, "ex", "tools.json"), JSON.stringify({ runner: { agents: ["codex"] } }));
    const a = await feedback(w, "web", "Drop the old template for good");
    proposes(w, [{ title: "drop-old-template", decision: "旧テンプレートを廃止する", reason: "二重管理になる", alternatives: [], taskIds: [a.identifier] }]);
    w.clock.now = MONDAY_9_JST;
    const env = { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: orgs };
    await createDecisionLoop({ store: w.store, org: "EX", stateDir: stateDir(), distiller: async () => [], proposer: claudeDecisionProposer({ env }), now: () => w.clock.now, env }).tick();
    expect((await w.store.listTasks(w.org.id, { states: ["Triage"] })).map((t) => t.delegate)).toEqual(["codex"]);
  });

  it("files nothing when there are no candidates", async () => {
    const { w, loop } = await weeklyWorld();
    w.clock.now = new Date("2026-11-21T00:00:00.000Z");
    await feedback(w, "web", "Only this time: use the old template");
    proposes(w, []);
    w.clock.now = MONDAY_9_JST;
    await loop.tick();
    expect(proposalCalls(w)).toHaveLength(1);
    expect((await w.store.listTasks(w.org.id, { states: ["Triage"] })).filter((t) => t.title.startsWith("今週"))).toEqual([]);
    await loop.tick();
    expect(proposalCalls(w)).toHaveLength(1);
  });

  it("alerts a failed proposal and tries again an hour later, not on every tick", async () => {
    const { w } = await weeklyWorld();
    const alerts: string[] = [];
    const loop = createDecisionLoop({
      store: w.store,
      org: "EX",
      stateDir: stateDir(),
      distiller: async () => [],
      proposer: claudeDecisionProposer({ env: w.fakes.env }),
      now: () => w.clock.now,
      onAlert: (m) => alerts.push(m),
    });
    w.clock.now = new Date("2026-11-21T00:00:00.000Z");
    const a = await feedback(w, "web", "Group permissions from now on");
    w.fakes.reply("claude", "-p --no-session-persistence", { exitCode: 1 });
    w.clock.now = MONDAY_9_JST;
    await loop.tick();
    await loop.tick();
    expect(alerts).toEqual([expect.stringContaining("decisions proposal")]);
    expect(proposalCalls(w)).toHaveLength(1);

    proposes(w, [{ title: "group-permissions", decision: "権限はグループで", reason: "漂流しない", alternatives: [], taskIds: [a.identifier] }]);
    w.clock.advance(3600_000);
    await loop.tick();
    expect((await w.store.listTasks(w.org.id, { states: ["Triage"] })).map((t) => t.title)).toContain("今週の decisions 候補(1 件)");
  });

  it("does not ask the model when the week has no decisions", async () => {
    const { w, loop } = await weeklyWorld();
    w.clock.now = MONDAY_9_JST;
    await loop.tick();
    expect(proposalCalls(w)).toHaveLength(0);
  });
});
