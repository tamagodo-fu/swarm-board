import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fileAgentImprovement } from "../src/agent-improve.ts";
import { createShapingReview, IMPROVE_LABEL } from "../src/index.ts";
import { claudeResult, PROPOSING, world, type World } from "./support.ts";

const HOUR = 3600_000;
const LATER = HOUR;

function review(w: World) {
  w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ size: "single", initiative: null, priority: 3, work: "other", route: "define", reason: "r" })));
  w.fakes.reply("claude", "-p", { contains: PROPOSING, ...claudeResult(JSON.stringify({ summary: "", files: {} })) });
  return createShapingReview({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: `${w.fakes.root}/orgs` }, stateDir: `${w.fakes.root}/state`, project: "board-app", now: () => w.clock.now });
}

/** An agent's task the person sent back with their words. */
async function sentBack(w: World, title: string, feedback: string, labels: string[] = []) {
  const t = await w.todo({ title, delegate: "claude-code", labels });
  await w.store.claimTask(t.id, { agent: "claude-code", sessionId: `s-${title}` });
  await w.store.submitForReview(t.id, "claude-code", { output: { body: "done" } });
  await w.store.act(t.id, "go", { comment: feedback });
  return (await w.store.getTask(t.id))!;
}

const improveTasks = async (w: World) => (await w.store.listTasks(w.org.id, { includeCanceled: true })).filter((t) => t.labels.includes(IMPROVE_LABEL));

/** The env of an org whose tools.json runs only Codex. */
function codexOnly(w: World) {
  const dir = join(w.fakes.root, "codex-orgs");
  mkdirSync(join(dir, "ex"), { recursive: true });
  writeFileSync(join(dir, "ex", "tools.json"), JSON.stringify({ runner: { agents: ["codex"] } }));
  return { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: dir };
}

describe("feedback-driven improvement of the agents' skills and prompts", () => {
  it("files one Todo task quoting what the person said about the agents' work", async () => {
    const w = await world();
    const a = await sentBack(w, "集計", "反映まで自分で済ませて");
    const b = await sentBack(w, "下書き", "後処理を私に残さないで");
    w.clock.advance(LATER);

    await review(w).tick();

    const [task] = await improveTasks(w);
    expect(task!.state.name).toBe("Todo");
    expect(task!.delegate).toBe("claude-code");
    expect(task!.project).toBe("board-app");
    expect(task!.definition?.acceptance.length).toBeGreaterThan(0);
    for (const x of [a, b]) expect(task!.description).toContain(x.identifier);
    expect(task!.description).toContain("反映まで自分で済ませて");
    expect(task!.description).toContain("後処理を私に残さないで");
    expect(task!.description).toContain(`${w.fakes.root}/orgs/ex/instructions.md`);
    expect(task!.description).toContain(`${w.fakes.root}/orgs/ex/skills/<skill の名前>/SKILL.md`);
  });

  it("delegates it to Codex in an org that runs only Codex", async () => {
    const w = await world();
    await sentBack(w, "集計", "反映まで自分で済ませて");
    await sentBack(w, "下書き", "後処理を私に残さないで");
    w.clock.advance(LATER);
    await fileAgentImprovement({ store: w.store, org: "EX", project: "board-app", orgDir: null, now: () => w.clock.now, env: codexOnly(w) }, []);
    expect((await improveTasks(w))[0]!.delegate).toBe("codex");
  });

  it("leaves out words said before any agent worked, comments on tasks never sent back, and its own tasks", async () => {
    const w = await world();
    await sentBack(w, "集計", "出典を付けて");
    await sentBack(w, "下書き", "結論を先に");
    await sentBack(w, "前回の改善", "これは前回の改善への指摘", [IMPROVE_LABEL]);
    const early = await w.todo({ title: "起票だけ" });
    await w.store.comment(early.id, "着手前の相談", { kind: "human", name: "you" });
    const chat = await w.todo({ title: "雑談", delegate: "claude-code" });
    await w.store.claimTask(chat.id, { agent: "claude-code", sessionId: "s-chat" });
    await w.store.comment(chat.id, "この調子で", { kind: "human", name: "you" });
    // the earlier improvement is closed
    await w.store.move((await improveTasks(w))[0]!.id, "Canceled");
    w.clock.advance(LATER + 8 * 24 * HOUR);
    await sentBack(w, "表", "単位を書いて");
    await sentBack(w, "図", "凡例を付けて");

    await review(w).tick();

    const filed = (await improveTasks(w)).find((t) => t.state.name === "Todo")!;
    expect(filed.description).toContain("単位を書いて");
    for (const not of ["着手前の相談", "この調子で", "これは前回の改善への指摘"]) expect(filed.description).not.toContain(not);
  });

  it("needs the person's words on two tasks, and does not file while one is open", async () => {
    const w = await world();
    await sentBack(w, "集計", "出典を付けて");
    w.clock.advance(LATER);
    const job = review(w);
    await job.tick();
    expect(await improveTasks(w)).toEqual([]);

    // the word that was not enough alone still counts the week after
    await sentBack(w, "下書き", "結論を先に");
    w.clock.advance(300_000);
    await job.tick();
    const [first] = await improveTasks(w);
    expect(first!.description).toContain("出典を付けて");

    w.clock.advance(HOUR);
    await sentBack(w, "表", "単位を書いて");
    await sentBack(w, "図", "凡例を付けて");
    w.clock.advance(300_000);
    await job.tick();
    expect(await improveTasks(w)).toHaveLength(1);

    // once it is closed, only what was said since it was filed is new
    await w.store.move(first!.id, "Canceled");
    w.clock.advance(300_000);
    await job.tick();
    const second = (await improveTasks(w)).find((t) => t.id !== first!.id)!;
    expect(second.description).toContain("単位を書いて");
    expect(second.description).not.toContain("出典を付けて");
    expect(second.description).toContain(first!.identifier); // the earlier one, to check whether it worked
  });

  it("processes new feedback during a failed scoring pass's retry delay", async () => {
    const w = await world();
    const job = review(w);
    await sentBack(w, "集計", "出典を付けて");
    w.store.listOrgMessages = async () => { throw new Error("scoring unavailable"); };
    await expect(job.tick()).rejects.toThrow("scoring unavailable");
    await sentBack(w, "下書き", "結論を先に");
    w.clock.advance(300_000);
    expect(await job.tick()).toBeNull();
    expect(await improveTasks(w)).toHaveLength(1);
  });

  it("still files it when scoring the judgement rules fails", async () => {
    const w = await world();
    await sentBack(w, "集計", "出典を付けて");
    await sentBack(w, "下書き", "結論を先に");
    w.clock.advance(LATER);
    const job = review(w);
    w.store.listOrgMessages = async () => {
      throw new Error("scoring broke");
    };

    await expect(job.tick()).rejects.toThrow("scoring broke");

    const [task] = await improveTasks(w);
    expect(task!.description).toContain("出典を付けて");
  });
});
