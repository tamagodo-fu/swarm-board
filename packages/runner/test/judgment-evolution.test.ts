import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadProposals, readSkillFiles, runCli, saveProposal, skillHash } from "@swarm-board/cli";
import { describe, expect, it, vi } from "vitest";
import { collectOrgCases, loadEvals } from "../src/judgment-eval.ts";
import { collectStrongJudgmentCases } from "../src/judgment-evolution.ts";
import { improveJudgment } from "../src/judgment-loop.ts";
import { DEFAULT_JUDGMENT_DIR, skillBody } from "../src/judgment-skill.ts";
import { world, type World } from "./support.ts";

const DAY = 86_400_000;
const triage = { kind: "system", name: "triage" } as const;
const body = skillBody(readFileSync(join(DEFAULT_JUDGMENT_DIR, "priority.md"), "utf8"));
const choices = ["安全な候補", "過度な候補", "再採点で失敗する候補"];
const response = JSON.stringify({ candidates: choices.map((summary) => ({ summary, files: { "priority.md": `${body}\n- ${summary}` } })) });

async function judged(w: World, title: string, priority: 1 | 4) {
  const t = await w.store.createTask(w.org.id, { title });
  await w.store.updateTask(t.id, { priority: 2 }, triage);
  await w.store.comment(t.id, "重要度: High — 期限", triage);
  await w.store.updateTask(t.id, { priority });
  return t;
}

function options(w: World) {
  return {
    store: w.store, org: w.org.key, env: w.fakes.env,
    stateDir: join(w.fakes.root, "state"), orgDir: join(w.fakes.root, "org-rules"),
    skillDir: DEFAULT_JUDGMENT_DIR, now: () => w.clock.now, evolution: true,
  };
}

describe("judgment evolution", () => {
  it("compares distinct candidates on recent cases unseen by the proposer and rechecks the finalist before filing", async () => {
    const w = await world();
    await judged(w, "older development case", 4);
    w.clock.advance(14 * DAY);
    for (let i = 0; i < 5; i++) await judged(w, `recent evaluation case ${i}`, i === 4 ? 1 : 4);
    const o = options(w);
    const propose = vi.fn(async (_prompt: string) => response);
    const evaluated = new Map<string, number>();
    const ask = vi.fn(async (prompt: string) => {
      const marker = choices.find((name) => prompt.includes(name)) ?? "current";
      const isRecent = prompt.includes("recent evaluation case");
      if (isRecent) evaluated.set(marker, (evaluated.get(marker) ?? 0) + 1);
      const priority = prompt.includes("recent evaluation case 4") && marker !== choices[1]
        ? 1
        : marker === "current" || (marker === choices[2] && evaluated.get(marker)! > 5) ? 2 : 4;
      return JSON.stringify({ priority, highBecause: "due", size: "single", work: "other", route: "define" });
    });

    const r = await improveJudgment({ ...o, propose, ask });
    expect(propose).toHaveBeenCalledOnce();
    expect(propose.mock.calls[0]![0]).toContain("older development case");
    expect(propose.mock.calls[0]![0]).not.toContain("recent evaluation case");
    expect(evaluated.get("current")).toBe(10);
    expect(evaluated.get(choices[0]!)).toBe(10);
    expect(evaluated.get(choices[1]!)).toBe(5);
    expect(evaluated.get(choices[2]!)).toBe(10);
    expect(r.current.scores.priority).toEqual({ score: 0.2, n: 5 });
    expect(r.proposal?.scores.priority).toEqual({ score: 1, n: 5 });
    const task = (await w.store.getTask(r.filed!))!;
    expect(task.title).toContain(choices[0]);
    expect(existsSync(o.orgDir)).toBe(false);

    const id = /sb judgment apply (\S+)`/.exec(task.description)![1]!;
    const apply = async () => runCli(["judgment", "apply", id], {
      store: w.store, env: { SWARM_BOARD_STATE_DIR: o.stateDir }, stdout: () => {}, stderr: () => {},
      readStdin: async () => "", pollMs: 10,
    });
    expect(await apply()).toBe(1);
    await w.store.act(task.id, "go");
    expect(await apply()).toBe(0);
    expect(readFileSync(join(o.orgDir, "priority.md"), "utf8")).toContain(choices[0]);
    const repeat = await improveJudgment({ ...o, propose, ask });
    expect(repeat.filed).toBeNull();
    expect(propose).toHaveBeenCalledOnce(); // the same evaluation cases have already been used
  });

  it("does not count unrelated approvals or silence as adoption evidence", async () => {
    const w = await world();
    const implicit = await w.store.createTask(w.org.id, { title: "Implicit priority" });
    await w.store.comment(implicit.id, "重要度: High — 期限", triage);
    await w.store.act(implicit.id, "go");
    const closed = await w.store.createTask(w.org.id, { title: "Unchallenged auto close", state: "Backlog" });
    await w.store.act(closed.id, "done", { actor: { kind: "system", name: "auto-close" }, comment: "自動で完了: 済み / 証拠: https://example.com/e" });
    w.clock.advance(3 * DAY);

    const o = options(w);
    const period = { ...o, now: w.clock.now, since: "2026-11-22", until: "2026-11-26" };
    const weak = await collectOrgCases(period);
    expect(weak.triage.find((c) => c.task === implicit.identifier)?.gold.priority).toBeDefined();
    expect(weak.autoClose.map((c) => c.id)).toContain(closed.identifier);
    const cases = await collectStrongJudgmentCases(period);

    expect(cases.triage.find((c) => c.task === implicit.identifier)?.gold.priority).toBeUndefined();
    expect(cases.autoClose).toHaveLength(0);
    const ask = vi.fn(async () => "");
    const propose = vi.fn(async (_prompt: string) => response);
    expect((await improveJudgment({ ...o, ask, propose })).filed).toBeNull();
    expect(propose).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });
});

async function previousAdoption(w: World) {
  const o = options(w);
  const name = "priority.md";
  const previous = readFileSync(join(DEFAULT_JUDGMENT_DIR, name), "utf8");
  const adopted = `${previous}\n- Adopted override\n`;
  const base = readSkillFiles(DEFAULT_JUDGMENT_DIR);
  const { now } = w.clock;
  mkdirSync(o.orgDir);
  writeFileSync(join(o.orgDir, name), adopted);
  saveProposal(o.stateDir, {
    id: "earlier-adoption", org: o.org, task: "EX-0", createdAt: now.toISOString(),
    status: "applied", dir: o.orgDir, template: o.skillDir,
    baseHash: skillHash(base), files: { [name]: adopted }, comments: [],
    evolution: true, appliedAt: now.toISOString(), previousFiles: { [name]: previous },
    appliedHash: skillHash({ ...base, [name]: adopted }),
  });
  return { o, previous, adopted };
}

describe("weekly post-adoption review", () => {
  it("files exactly one approval-gated reverse change when regression reproduces on cases after adoption", async () => {
    const w = await world();
    await judged(w, "training case from before adoption", 4);
    const { o, previous, adopted } = await previousAdoption(w);
    w.clock.advance(DAY);
    for (let i = 0; i < 5; i++) await judged(w, `post-adoption case ${i}`, 4);
    w.clock.advance(1);
    const ask = vi.fn(async (prompt: string) => JSON.stringify({ priority: prompt.includes("Adopted override") ? 2 : 4, highBecause: "due" }));

    const result = await improveJudgment({ ...o, ask });
    expect(ask.mock.calls).toHaveLength(20);
    expect(ask.mock.calls.every(([prompt]) => prompt.includes("post-adoption case"))).toBe(true);
    const task = (await w.store.getTask(result.filed!))!;
    const reverse = loadProposals(o.stateDir, o.org).find((p) => p.task === task.identifier)!;
    expect(reverse).toMatchObject({ status: "open", rollbackOf: "earlier-adoption", files: { "priority.md": previous } });
    expect(readFileSync(join(o.orgDir, "priority.md"), "utf8")).toBe(adopted);
    expect(task.description).toContain("| priority | 0.00 | 1.00 | 5 |");

    const apply = async () => runCli(["judgment", "apply", reverse.id], {
      store: w.store, env: { SWARM_BOARD_STATE_DIR: o.stateDir }, stdout: () => {}, stderr: () => {},
      readStdin: async () => "", pollMs: 10,
    });
    expect(await apply()).toBe(1);
    expect((await improveJudgment({ ...o, ask })).filed).toBeNull();
    expect(ask.mock.calls).toHaveLength(20);
    await w.store.act(task.id, "go");
    expect(await apply()).toBe(0);
    expect(readFileSync(join(o.orgDir, "priority.md"), "utf8")).toBe(previous);
    expect(loadProposals(o.stateDir, o.org).filter((p) => p.rollbackOf)).toHaveLength(1);
  });

  it("records insufficient evidence and declines a regression that fails rechecking", async () => {
    const w = await world();
    const { o } = await previousAdoption(w);
    w.clock.advance(DAY);
    for (let i = 0; i < 4; i++) await judged(w, `post-adoption case ${i}`, 4);
    w.clock.advance(1);
    let adoptedCalls = 0;
    const ask = vi.fn(async (prompt: string) => {
      const wrong = prompt.includes("Adopted override") && adoptedCalls++ < 5;
      return JSON.stringify({ priority: wrong ? 2 : 4, highBecause: "due" });
    });
    expect((await improveJudgment({ ...o, ask })).filed).toBeNull();
    expect(ask).not.toHaveBeenCalled();
    expect(loadEvals(o.stateDir, o.org).find((r) => r.label === "evolution-followup-current")?.scores.priority)
      .toEqual({ score: null, n: 4 });
    await judged(w, "post-adoption case 4", 4);
    w.clock.advance(1);
    expect((await improveJudgment({ ...o, ask })).filed).toBeNull();
    expect(ask).toHaveBeenCalledTimes(20);
    expect(loadProposals(o.stateDir, o.org).filter((p) => p.rollbackOf)).toHaveLength(0);
    w.clock.advance(DAY);
    await improveJudgment({ ...o, ask });
    expect(ask).toHaveBeenCalledTimes(20); // this evidence was already evaluated in both passes
    w.clock.advance(28 * DAY);
    await improveJudgment({ ...o, ask });
    expect(ask).toHaveBeenCalledTimes(20);
    expect(loadEvals(o.stateDir, o.org).at(-1)?.scores.priority).toEqual({ score: null, n: 0 });
  });

  it("keeps new cases available for candidate evaluation after a healthy follow-up", async () => {
    const w = await world();
    await judged(w, "older development case", 4);
    w.clock.advance(14 * DAY);
    const { o } = await previousAdoption(w);
    w.clock.advance(DAY);
    for (let i = 0; i < 5; i++) await judged(w, `new comparison case ${i}`, 4);
    w.clock.advance(1);
    const propose = vi.fn(async (_prompt: string) => response);
    const ask = vi.fn(async (prompt: string) => JSON.stringify({
      priority: choices.some((name) => prompt.includes(name)) ? 4 : 2, highBecause: "due",
    }));
    const r = await improveJudgment({ ...o, propose, ask });

    expect(loadEvals(o.stateDir, o.org).find((r) => r.label === "evolution-followup-current")?.scores.priority)
      .toEqual({ score: 0, n: 5 });
    expect(propose).toHaveBeenCalledOnce();
    expect(propose.mock.calls[0]![0]).not.toContain("new comparison case");
    expect(r.proposal?.scores.priority).toEqual({ score: 1, n: 5 });
    expect(r.filed).not.toBeNull();
  });

  it("retries the same evidence if the earlier post-adoption scoring failed", async () => {
    const w = await world();
    const { o } = await previousAdoption(w);
    w.clock.advance(DAY);
    for (let i = 0; i < 5; i++) await judged(w, `post-adoption case ${i}`, 4);
    w.clock.advance(1);
    const ask = vi.fn(async () => "{}");

    await improveJudgment({ ...o, ask });
    expect(ask).toHaveBeenCalledTimes(10);
    ask.mockResolvedValue(JSON.stringify({ priority: 4 }));
    await improveJudgment({ ...o, ask });
    expect(ask).toHaveBeenCalledTimes(20);
    await improveJudgment({ ...o, ask });
    expect(ask).toHaveBeenCalledTimes(20);
  });
});
