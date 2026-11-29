import { describe, expect, it } from "vitest";
import type { Task } from "@swarm-board/core";
import type { JudgmentCase } from "../src/judgment-cases.ts";
import { evaluate, nearness, type Ask } from "../src/judgment-eval.ts";
import { loadJudgment } from "../src/judgment-skill.ts";

const DEF = { outcome: "比較表が共有されている", acceptance: ["agent が確かめる: 表に 3 社が並ぶ"], deliverableForm: "Google Sheets" };
const task = (identifier: string) => ({ identifier, title: identifier, description: "", dueDate: null, initiative: null, project: null, labels: [], attachments: [], definition: null, drafting: true }) as unknown as Task;

function kase(identifier: string, gold: JudgmentCase["gold"]): JudgmentCase {
  return {
    task: identifier,
    taskId: identifier,
    judgedAt: "2026-11-24T00:00:00.000Z",
    input: { task: task(identifier), events: [] },
    triage: { priority: 3, initiative: null, size: "single", route: "define", model: null, effort: null },
    gold,
    notes: [],
  };
}

const reply = (x: Record<string, unknown>) => JSON.stringify({ size: "single", initiative: null, priority: 3, work: "other", route: "define", reason: "r", definition: { outcome: DEF.outcome, agentChecks: ["表に 3 社が並ぶ"], humanChecks: [], deliverableForm: DEF.deliverableForm }, ...x });

/** Answers by the task's identifier found in the prompt. */
const answering = (by: Record<string, string>): Ask => async (prompt, onUsage) => {
  onUsage({ tokens: { input: 100, output: 10, cacheWrite: 0, cacheRead: 0 }, costUsd: 0.001 });
  const id = Object.keys(by).find((k) => prompt.includes(`"identifier": "${k}"`))!;
  return by[id]!;
};

const run = (cases: JudgmentCase[], ask: Ask) =>
  evaluate({ cases, initiatives: [], skill: loadJudgment(), ask, label: "current", skillHash: "h", model: "haiku", since: "2026-10-30", until: "2026-11-27", now: new Date("2026-11-27T00:00:00Z") });

describe("scoring the skill against the answer key", () => {
  it("priority is near (one level off = half), the rest exact, per judgement; judgements with no answer are not scored", async () => {
    const cases = [
      kase("EX-1", { priority: { value: 3, source: "s" }, size: { value: "single", source: "s" }, routing: { value: "define", source: "s" } }),
      kase("EX-2", { priority: { value: 2, source: "s" }, size: { value: "split", source: "s" } }),
      kase("EX-3", { priority: { value: 4, source: "s" } }),
    ];
    const r = await run(cases, answering({ "EX-1": reply({}), "EX-2": reply({ priority: 3 }), "EX-3": reply({ priority: 1, highBecause: "due" }) }));

    expect(r.scores.priority).toEqual({ score: 0.5, n: 3 }); // 1 + 0.5 + 0
    expect(r.scores.size).toEqual({ score: 0.5, n: 2 });
    expect(r.scores.routing).toEqual({ score: 1, n: 1 });
    expect(r.scores.initiative).toEqual({ score: null, n: 0 });
    expect(r.usage).toEqual({ calls: 3, costUsd: 0.003, inputTokens: 300, outputTokens: 30 });
  });

  it("caps a High chore without a reason at Medium, as the live triage does", async () => {
    const r = await run([kase("EX-1", { priority: { value: 3, source: "s" } })], answering({ "EX-1": reply({ priority: 2 }) }));
    expect(r.scores.priority.score).toBe(1);
  });

  it("an unreadable reply scores 0 on every judgement it had an answer for", async () => {
    const r = await run([kase("EX-1", { priority: { value: 3, source: "s" }, definition: { value: DEF, source: "s" } })], answering({ "EX-1": "I cannot" }));
    expect(r.scores.priority.score).toBe(0);
    expect(r.scores.definition.score).toBe(0);
  });

  it("the definition scores by how near its text is to the one the person went with", async () => {
    expect(nearness(DEF, DEF)).toBe(1);
    expect(nearness(DEF, { outcome: "全く別の内容", acceptance: ["x"], deliverableForm: "メール" })).toBeLessThan(0.2);
    const r = await run([kase("EX-1", { definition: { value: DEF, source: "s" } })], answering({ "EX-1": reply({}) }));
    expect(r.scores.definition.score).toBe(1);
  });
});
