import { mkdirSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor, TaskInput } from "@swarm-board/core";
import { addTaskFile } from "@swarm-board/cli";
import { createRunner, type RunnerOptions } from "../src/index.ts";
import { world, type World } from "./support.ts";

const runLocalText = vi.hoisted(() => vi.fn<(prompt: string, model: string) => Promise<string>>());
vi.mock("../src/local-text.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/local-text.ts")>(),
  runLocalText,
}));

const MODEL = "example:small";
const SOURCE = "来週の定例会は水曜日に開催します。";
const DRAFT = "来週の定例会は水曜日です。";

function pendingInference() {
  let resolve!: (result: string) => void;
  const promise = new Promise<string>((finish) => { resolve = finish; });
  return { promise, resolve };
}

const task = (w: World, patch: Partial<TaskInput> = {}, actor?: Actor) => w.store.createTask(w.org.id, {
  title: "次の文章を要約して",
  description: SOURCE,
  state: "Todo",
  definition: { outcome: "要約", acceptance: ["要点を含む"], deliverableForm: "テキスト" },
  ...patch,
}, actor);

const runnerFor = (w: World, options: Partial<RunnerOptions> = {}) => createRunner({
  store: w.store,
  org: w.org.key,
  env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath },
  stateDir: `${w.fakes.root}/state`,
  now: () => w.clock.now,
  localTextModel: MODEL,
  ...options,
});

beforeEach(() => {
  runLocalText.mockReset().mockResolvedValue(DRAFT);
});

describe("runner: optional local text", () => {
  it("submits an eligible result for human review without a pane or an external action", async () => {
    const w = await world();
    const t = await task(w);
    const runner = runnerFor(w);

    const report = await runner.tick();
    expect(runLocalText).toHaveBeenCalledWith(expect.stringContaining(SOURCE), MODEL);
    await runner.settleLocal();

    expect(report.started).toEqual([]);
    expect(w.fakes.herdr().tabs).toEqual([]);
    const submitted = (await w.store.getTask(t.id))!;
    expect(submitted.state.name).toBe("In Review");
    expect(submitted.output).toMatchObject({ body: DRAFT });
    expect(submitted.effects).toEqual([]);
    expect(submitted.lease).toBeNull();
    expect(submitted.delegate).toBeNull();

    await w.store.act(t.id, "reject", { comment: "表現をもう一度見直してください。" });
    const revision = await runner.tick();
    expect(revision.started.map((entry) => entry.task)).toEqual([t.identifier]);
    expect(runLocalText).toHaveBeenCalledTimes(1);
  });

  it("preserves the pane route when the feature is off", async () => {
    const w = await world();
    const t = await task(w);
    const report = await runnerFor(w, { localTextModel: undefined }).tick();
    expect(report.started.map((entry) => entry.task)).toEqual([t.identifier]);
    expect(runLocalText).not.toHaveBeenCalled();
  });

  it.each([
    ["an explicit delegate", async (w: World) => task(w, { delegate: "codex" })],
    ["an intake when confinement is disabled", async (w: World) => task(w, {}, { kind: "system", name: "slack-intake" })],
    ["an uploaded file", async (w: World) => {
      const t = await task(w);
      addTaskFile(`${w.fakes.root}/state`, t.id, "source.txt", Buffer.from("source"));
      return t;
    }],
    ["a requested model", async (w: World) => {
      const t = await task(w);
      await w.store.comment(t.id, "pane のモデル: opus");
      return t;
    }],
    ["a requested effort", async (w: World) => {
      const t = await task(w);
      await w.store.comment(t.id, "pane の effort: high");
      return t;
    }],
    ["additional instructions", async (w: World) => {
      const t = await task(w, { state: "Triage" });
      await w.store.move(t.id, "Todo", { comment: "別途送った資料も読んでください。" });
      return t;
    }],
  ])("preserves the pane route for %s", async (_case, setup) => {
    const w = await world();
    const t = await setup(w);
    const report = await runnerFor(w, { sandbox: { intakeTasks: false } }).tick();
    expect(report.started.map((entry) => entry.task)).toEqual([t.identifier]);
    expect(runLocalText).not.toHaveBeenCalled();
  });

  it("accepts an ordinary triage decision with its default model", async () => {
    const w = await world();
    const t = await task(w, { state: "Triage" });
    const triage = { kind: "system", name: "triage" } as const;
    await w.store.comment(t.id, "pane のモデル: sonnet — 実装・複雑な資料の作成ではない", triage);
    await w.store.comment(t.id, "重要度: Medium", triage);
    await w.store.act(t.id, "go", { actor: triage, comment: "関所: just-do と判断して承認を飛ばした。" });
    const runner = runnerFor(w);

    await runner.tick();
    await runner.settleLocal();

    expect((await w.store.getTask(t.id))!.state.name).toBe("In Review");
    expect(runLocalText).toHaveBeenCalledTimes(1);
  });

  it("holds a slot while generating, and keeps the runner responsive to later ticks", async () => {
    const w = await world();
    const first = await task(w);
    const second = await task(w);
    const inference = pendingInference();
    runLocalText.mockReturnValueOnce(inference.promise);
    const runner = runnerFor(w, { maxConcurrent: 1 });

    const report = await runner.tick();
    expect(report.skipped).toContainEqual({ task: second.identifier, reason: "capacity" });
    expect((await w.store.getTask(first.id))!.state.name).toBe("In Progress");
    expect((await runner.tick()).skipped).toContainEqual({ task: second.identifier, reason: "capacity" });
    expect(runLocalText).toHaveBeenCalledTimes(1);

    inference.resolve(DRAFT);
    await runner.settleLocal();
    await runner.tick();
    await runner.settleLocal();
    expect((await w.store.getTask(second.id))!.state.name).toBe("In Review");
  });

  it("shares the local inference slot across organizations", async () => {
    const first = await world();
    const org = await first.store.createOrg({ key: "EY", name: "Another example" });
    const second = { ...first, org };
    await task(first);
    const waiting = await task(second);
    const inference = pendingInference();
    runLocalText.mockReturnValueOnce(inference.promise);
    const busyRunner = runnerFor(first);
    const waitingRunner = runnerFor(second);

    await busyRunner.tick();
    expect((await waitingRunner.tick()).skipped).toContainEqual({ task: waiting.identifier, reason: "capacity" });
    expect((await second.store.getTask(waiting.id))!.runs).toEqual([]);
    inference.resolve(DRAFT);
    await busyRunner.settleLocal();
    await waitingRunner.tick();
    await waitingRunner.settleLocal();
    expect((await second.store.getTask(waiting.id))!.state.name).toBe("In Review");
  });

  it("puts failures on hold without retrying or launching a paid agent", async () => {
    const w = await world();
    const t = await task(w);
    const alerts: string[] = [];
    runLocalText.mockRejectedValueOnce(new Error("secret from external error"));
    const runner = runnerFor(w, { onAlert: (message) => alerts.push(message) });

    await runner.tick();
    await runner.settleLocal();
    await runner.tick();

    const held = (await w.store.getTask(t.id))!;
    expect(held.state.name).toBe("Backlog");
    expect(held.lease).toBeNull();
    expect(held.output).toBeNull();
    expect(runLocalText).toHaveBeenCalledTimes(1);
    expect(w.fakes.herdr().tabs).toEqual([]);
    expect(alerts.join(" ")).toContain(t.identifier);
    expect(JSON.stringify(await w.store.listEvents(t.id))).not.toContain("secret from external error");
    expect(alerts.join(" ")).not.toContain("secret from external error");
  });

  it("leaves a lost local lease available for explicit reassignment without falling back", async () => {
    const w = await world();
    const t = await task(w);
    const inference = pendingInference();
    runLocalText.mockReturnValueOnce(inference.promise);
    const runner = runnerFor(w);

    await runner.tick();
    w.clock.advance(11 * 60_000);
    const expired = await runner.tick();
    expect(expired.expired).toContain(t.identifier);
    expect(expired.started).toEqual([]);
    expect(expired.localStarted).toEqual([]);
    inference.resolve(DRAFT);
    await runner.settleLocal();
    expect((await w.store.getTask(t.id))!.output).toBeNull();

    await w.store.updateTask(t.id, { delegate: "codex" });
    expect((await runner.tick()).started.map((entry) => entry.task)).toEqual([t.identifier]);
  });

  it("does not claim a task if a comment changes its eligibility during the claim", async () => {
    const w = await world();
    const t = await task(w);
    const claimTask = w.store.claimTask;
    vi.spyOn(w.store, "claimTask").mockImplementationOnce(async (id, options) => {
      await w.store.comment(t.id, "先に追加の条件を確認してください。");
      return claimTask(id, options);
    });
    await runnerFor(w).tick();
    const changed = (await w.store.getTask(t.id))!;
    expect(changed.state.name).toBe("Todo");
    expect(changed.runs).toEqual([]);
    expect(runLocalText).not.toHaveBeenCalled();
  });

  it.each(["edit", "comment", "new file", "cancel"] as const)("discards a result after a concurrent %s", async (change) => {
    const w = await world();
    const t = await task(w);
    const inference = pendingInference();
    runLocalText.mockReturnValueOnce(inference.promise);
    const runner = runnerFor(w);

    await runner.tick();
    if (change === "edit") await w.store.updateTask(t.id, { description: "最新の原文に更新します。" });
    if (change === "comment") await w.store.comment(t.id, "追加の条件があります。");
    if (change === "new file") addTaskFile(`${w.fakes.root}/state`, t.id, "source.txt", Buffer.from("source"));
    if (change === "cancel") await w.store.move(t.id, "Canceled");
    inference.resolve(DRAFT);
    await runner.settleLocal();

    const changed = (await w.store.getTask(t.id))!;
    expect(changed.state.name).toBe(change === "cancel" ? "Canceled" : "Backlog");
    expect(changed.output).toBeNull();
    expect(changed.lease).toBeNull();
  });
});

describe("shared local skills", () => {
  for (const scope of ["global", "project", "fallback", "invalid"] as const) {
    it(`uses only the requested skill (${scope})`, async () => {
      const w = await world();
      const home = w.fakes.env.HOME!;
      function install(root: string, body: string) {
        const dir = root + "/.agents/skills/brief";
        mkdirSync(dir, { recursive: true });
        writeFileSync(dir + "/SKILL.md", "---\nname: brief\ndescription: Test\n---\n" + body);
      }
      install(home, "global instructions");
      mkdirSync(home + "/demo", { recursive: true });
      if (scope === "project" || scope === "invalid") install(home + "/demo", scope === "invalid" ? "x".repeat(10000) : "project instructions");
      const t = await task(w, { title: "$brief 次の文章を要約して", project: scope === "global" ? null : "demo" }, { kind: "human", name: "owner" });
      const runner = runnerFor(w, { projectRoots: [home] });
      await runner.tick();
      await runner.settleLocal();
      if (scope === "invalid") {
        expect(runLocalText).not.toHaveBeenCalled();
        expect((await w.store.getTask(t.id))?.state.name).toBe("Backlog");
      } else {
        expect(runLocalText).toHaveBeenCalledWith(expect.stringContaining(SOURCE), MODEL, scope === "project" ? "project instructions" : "global instructions");
      }
    });
  }
});
