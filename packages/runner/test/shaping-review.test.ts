import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createShapingReview, createTriage } from "../src/index.ts";
import { claudeResult, PROPOSING, world, type World } from "./support.ts";

const TRIAGE = { kind: "system", name: "triage" } as const;
const RUNNER = { kind: "system", name: "runner" } as const;
const HOUR = 3600_000;

/** One week of the board: triage's judgements, the person's handling, and two agent runs. */
async function week(w: World) {
  const a = await w.store.createTask(w.org.id, { title: "agent 利用の週次集計", initiative: "room/KR1-1", priority: 2 });
  await w.store.comment(a.id, "重要度: High — KR1-1 に効く\nInitiative: room/KR1-1", TRIAGE);
  const b = await w.store.createTask(w.org.id, { title: "経費の申請", priority: 3 });
  await w.store.comment(b.id, "重要度: Medium — 雑務\nInitiative なし(雑務)", TRIAGE);
  await w.store.updateTask(b.id, { priority: 2 }); // the person raised it
  const c = await w.store.createTask(w.org.id, { title: "wiki の誤字", priority: 4 });
  await w.store.move(c.id, "Backlog", { comment: "重要度: Low — 誰も困らない\nInitiative なし(雑務)\n(Low なので聞かずに Backlog へ)", actor: TRIAGE });

  const ran = async (model: string, accepted: boolean) => {
    const t = await w.todo({ title: `${model} の作業`, delegate: "claude-code" });
    await w.store.claimTask(t.id, { agent: "claude-code", sessionId: `session-${model}` });
    await w.store.comment(t.id, `claude-code を ${model} で起動 — 既定`, RUNNER);
    await w.store.submitForReview(t.id, "claude-code", { output: { body: "done" } });
    await w.store.act(t.id, "go", accepted ? {} : { comment: "表の列が足りない" });
  };
  await ran("sonnet", true);
  await ran("opus", false);
}

/** The runner's environment, with an orgs folder to write an improvement to. */
const withOrgs = (w: World) => ({ ...w.fakes.env, SWARM_BOARD_ORGS_DIR: `${w.fakes.root}/orgs` });

/** A Claude Code transcript saying the session used 1000 tokens. */
function spent(w: World, sessionId: string) {
  const dir = join(w.home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sessionId}.jsonl`), JSON.stringify({ message: { id: "m1", usage: { input_tokens: 900, output_tokens: 100 } } }));
}

/** The fake claude judges every case the same way and proposes no change to the skill. */
function models(w: World) {
  w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ size: "single", initiative: null, priority: 3, work: "other", route: "define", reason: "r" })));
  w.fakes.reply("claude", "-p", { contains: PROPOSING, ...claudeResult(JSON.stringify({ summary: "", files: {} })) });
}

const review = (w: World) => createShapingReview({ store: w.store, org: "EX", env: withOrgs(w), stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });
const reviewTasks = async (w: World) => (await w.store.listTasks(w.org.id, { states: ["Triage"] })).filter((t) => t.labels.includes("shaping-review"));

// The world's clock starts on Sunday 2026-11-22, 18:00 Japan time; Wednesday 10:00 is 64 hours later.
describe("weekly shaping review: how triage's priorities and Initiatives held up against what the person did", () => {
  it("on Wednesday counts the week and scores the judgement skill, filing nothing when no rewrite scores higher", async () => {
    const w = await world();
    await week(w);
    models(w);
    spent(w, "session-sonnet");
    spent(w, "session-opus");
    w.clock.advance(64 * HOUR);

    const out = await review(w).tick();

    expect(out!.metrics).toEqual({
      since: "2026-11-18",
      until: "2026-11-25",
      inbox: { judged: 2, withInitiative: 1 },
      reprioritized: 1,
      models: [
        { model: "opus", tasks: 1, acceptedFirst: 0, tokens: 1000 },
        { model: "sonnet", tasks: 1, acceptedFirst: 1, tokens: 1000 },
      ],
    });
    expect(out!.filed).toEqual([]);
    expect(out!.judgment.skipped).not.toBeNull();
    expect(out!.judgment.proposal).toBeNull();
    expect(await reviewTasks(w)).toEqual([]);
  });

  it("gives the skill's rewrite to a model call of its own, with no tools", async () => {
    const w = await world();
    await week(w);
    w.clock.advance(64 * HOUR);
    models(w);

    await review(w).tick();

    const proposing = w.fakes.calls("claude").filter((c) => c.args.join(" ").includes(PROPOSING));
    expect(proposing).toHaveLength(1);
    expect(proposing[0]!.args).toEqual(expect.arrayContaining(["--tools", "", "--strict-mcp-config", "--model", "sonnet"]));
  });

  it("runs once a week, due from Wednesday 10:00 Japan time", async () => {
    const w = await world();
    w.clock.advance(64 * HOUR - 60_000);
    expect((await review(w).tick())!.metrics.until).toBe("2026-11-18"); // never run: last week's is due
    expect(await review(w).tick()).toBeNull();
    w.clock.advance(60_000);
    expect((await review(w).tick())!.metrics.until).toBe("2026-11-25");
    expect(await review(w).tick()).toBeNull();
  });

  it("catches up later in the week when it was not run on Wednesday (the machine slept, or the review is new)", async () => {
    const w = await world();
    models(w);
    w.clock.advance((64 + 24 * 6) * HOUR); // the next Tuesday

    const out = await review(w).tick();

    expect(out!.metrics.until).toBe("2026-11-25"); // the week of the Wednesday it stands for
    expect(await review(w).tick()).toBeNull();
    w.clock.advance(24 * HOUR); // the next Wednesday, 10:00
    expect((await review(w).tick())!.metrics.until).toBe("2026-12-02");
  });

  it("waits an hour before trying again after a failure", async () => {
    const w = await world();
    await week(w);
    models(w);
    w.clock.advance(64 * HOUR);
    const listTasks = w.store.listTasks.bind(w.store);
    let failures = 1;
    w.store.listTasks = async (...args) => {
      if (failures-- > 0) throw new Error("database is locked");
      return listTasks(...args);
    };
    const job = review(w);
    await expect(job.tick()).rejects.toThrow("database is locked");

    w.clock.advance(15_000);
    expect(await job.tick()).toBeNull();
    w.clock.advance(HOUR);
    expect(await job.tick()).not.toBeNull();
  });

  it("is left alone by triage", async () => {
    const w = await world();
    w.clock.advance(64 * HOUR);
    await review(w).tick();
    const before = w.fakes.calls("claude").length;

    expect(await createTriage({ store: w.store, org: "EX", env: withOrgs(w), stateDir: `${w.fakes.root}/state` }).draft()).toEqual([]);
    expect(w.fakes.calls("claude")).toHaveLength(before);
  });
});
