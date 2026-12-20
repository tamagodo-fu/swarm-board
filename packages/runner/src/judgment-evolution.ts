import { randomUUID } from "node:crypto";
import { LEDGER_JUDGMENTS, skillHash } from "@swarm-board/cli";
import type { Judgment } from "./judgment-cases.ts";
import { collectOrgCases, enoughLedgerCases, evaluateOrg, loadEvals, MIN_CASES, saveEval, type Ask, type CasePeriod, type CaseSet, type EvalResult } from "./judgment-eval.ts";
import { CHIEF_OF_STAFF_PART, skillFromFiles, TRIAGE_PARTS, WEEKLY_PART } from "./judgment-skill.ts";

const TRIAGE = ["routing", "definition", "priority", "initiative", "size", "model", "effort"] as const;
const CHIEF = ["chief-of-staff-route", "chief-of-staff-order"] as const;
const LEDGER_CASES = { intake: "intake", "auto-close": "autoClose", decisions: "decisions" } as const;
const AFFECTED: Record<string, readonly Judgment[]> = {
  ...Object.fromEntries(TRIAGE_PARTS.map((p) => [p, TRIAGE])),
  [CHIEF_OF_STAFF_PART]: CHIEF,
  [WEEKLY_PART]: ["weekly-report"],
  ...Object.fromEntries(LEDGER_JUDGMENTS.map((j) => [j, [j]])),
};
const TARGETS: Record<string, readonly Judgment[]> = {
  ...AFFECTED,
  routing: ["routing"], definition: ["definition"], priority: ["priority"], initiative: ["initiative"],
  size: ["size"], "model-effort": ["model", "effort"], project: [],
};

export const judgmentsForFiles = (files: readonly string[]): Judgment[] =>
  [...new Set(files.flatMap((f) => AFFECTED[f.replace(/\.md$/, "")] ?? []))];

export async function collectStrongJudgmentCases(o: CasePeriod): Promise<CaseSet> {
  const cases = await collectOrgCases(o);
  return {
    ...cases,
    triage: cases.triage.flatMap((c) => {
      const gold = Object.fromEntries(Object.entries(c.gold).filter(([, g]) =>
        g.source !== "本人がそのまま進めた" && g.source !== "1 回目の提出がそのまま受け入れられた"
        && g.source !== "本人の指示でタスクは分割しない"
        && g.source !== "go のコメントを受けて agent が書き直した定義"));
      return Object.keys(gold).length ? [{ ...c, gold }] : [];
    }),
    chiefOfStaff: cases.chiefOfStaff.flatMap((c) =>
      c.gold.order || (c.gold.route && c.gold.route.source !== "本人が言い直さなかった") ? [c] : []),
    autoClose: cases.autoClose.filter((c) => !c.keep && c.humanReversed),
  };
}

const taskKey = (id: string) => `task:${id.split("#")[0]}`;
export function caseKey(id: string, judgment?: string): string {
  if (judgment?.startsWith("chief-of-staff-")) return `chief:${id}`;
  if (judgment === "weekly-report") return `weekly:${id}`;
  return taskKey(id);
}

function selectCases(cases: CaseSet, keep: (id: string) => boolean): CaseSet {
  return {
    triage: cases.triage.filter((c) => keep(taskKey(c.task))),
    chiefOfStaff: cases.chiefOfStaff.filter((c) => keep(caseKey(c.id, "chief-of-staff-route"))),
    weekly: cases.weekly.filter((c) => keep(caseKey(c.id, "weekly-report"))),
    intake: cases.intake.filter((c) => keep(taskKey(c.id))),
    autoClose: cases.autoClose.filter((c) => keep(taskKey(c.id))),
    decisions: cases.decisions.filter((c) => keep(taskKey(c.proposal))),
  };
}

const keysOf = (cases: CaseSet): string[] => [
  ...cases.triage.map((c) => taskKey(c.task)),
  ...cases.chiefOfStaff.map((c) => caseKey(c.id, "chief-of-staff-route")),
  ...cases.weekly.map((c) => caseKey(c.id, "weekly-report")),
  ...cases.intake.map((c) => taskKey(c.id)),
  ...cases.autoClose.map((c) => taskKey(c.id)),
  ...cases.decisions.map((c) => taskKey(c.proposal)),
];

export function caseCount(cases: CaseSet, j: Judgment): number {
  if (j === "weekly-report") return cases.weekly.length;
  if (j === "chief-of-staff-route") return cases.chiefOfStaff.filter((c) => c.gold.route).length;
  if (j === "chief-of-staff-order") return cases.chiefOfStaff.filter((c) => c.gold.order).length;
  if (j === "intake" || j === "auto-close" || j === "decisions") return cases[LEDGER_CASES[j]].length;
  return cases.triage.filter((c) => c.gold[j]).length;
}

export function hasEvidenceFor(cases: CaseSet, j: Judgment): boolean {
  if (j === "intake" || j === "auto-close" || j === "decisions") return enoughLedgerCases(cases[LEDGER_CASES[j]]);
  return caseCount(cases, j) >= MIN_CASES;
}

interface Rewrite {
  changed: Record<string, string>;
  summary: string;
}

/** Compare paired scores and require repeatable improvements on at least two independent cases. */
function gain(base: EvalResult, next: EvalResult, changed: string[]): number {
  const affected = new Set(judgmentsForFiles(changed));
  const points = next.cases.map((r, i) => ({ before: base.cases[i]!, after: r }));
  const wins = new Map<Judgment, Set<string>>();
  for (const { before, after } of points) {
    for (const [j, p] of Object.entries(before.points) as [Judgment, number][]) {
      if (!affected.has(j)) continue;
      const updated = after.points[j];
      if (!before.reply || !after.reply || updated === undefined || p - updated >= 0.5) return 0;
      if (updated - p >= 0.1) {
        const ids = wins.get(j) ?? new Set();
        ids.add(caseKey(before.task, j));
        wins.set(j, ids);
      }
    }
  }
  const deltas = new Map([...affected].map((j) => [j, (next.scores[j].score ?? 0) - (base.scores[j].score ?? 0)]));
  if ([...deltas.values()].some((delta) => delta < 0)) return 0;
  const supported = (j: Judgment) => base.scores[j].n >= MIN_CASES
    && (wins.get(j)?.size ?? 0) >= 2 && (deltas.get(j) ?? 0) >= 0.04;
  if (!changed.every((f) => TARGETS[f.slice(0, -3)]?.some(supported))) return 0;
  return [...deltas.values()].reduce((sum, delta) => sum + delta, 0);
}

interface EvolutionOptions {
  period: Omit<CasePeriod, "since" | "until"> & { stateDir: string };
  model: string;
  ask: Ask;
  files: Record<string, string>;
  stopped: string | null;
  propose: (cases: CaseSet, development: EvalResult, parts: readonly string[]) => Promise<Rewrite[]>;
}

export async function evolveJudgment(o: EvolutionOptions) {
  const { org, stateDir, now } = o.period;
  const DAY_MS = 86_400_000;
  const until = new Date(now.getTime() + 1).toISOString();
  const cutoff = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const since = new Date(now.getTime() - 28 * DAY_MS).toISOString();
  const run = async (files: Record<string, string>, label: string, cases: CaseSet, from: string, to: string) =>
    (await evaluateOrg({ ...o.period, cases, since: from, until: to, strict: true, ask: o.ask, model: o.model, skill: skillFromFiles(files), skillHash: skillHash(files), label })).result;
  const empty = { triage: [], chiefOfStaff: [], weekly: [], intake: [], autoClose: [], decisions: [] };
  const skipped = async (reason: string, current?: EvalResult) => ({
    current: current ?? await run(o.files, "evolution-current", empty, cutoff, until),
    winner: null, reason, attempts: 0, cost: 0,
  });
  if (o.stopped) return skipped(o.stopped);

  const development = await collectStrongJudgmentCases({ ...o.period, since, until: cutoff });
  const seen = new Set([
    ...keysOf(development),
    ...loadEvals(stateDir, org, true)
      .filter((e) => !e.label.startsWith("evolution-followup-"))
      .flatMap((e) => e.cases.map((c) => caseKey(c.task, Object.keys(c.points)[0]))),
  ]);
  const recent = await collectStrongJudgmentCases({ ...o.period, since: cutoff, until });
  const heldOut = selectCases(recent, (key) => !seen.has(key));
  const supportedParts = Object.keys(TARGETS).filter((p) => TARGETS[p]!.some((j) => hasEvidenceFor(heldOut, j)));
  if (!supportedParts.length) return skipped("未使用の評価事例で、本人の判断を確認できる件数が不足している");

  const suffix = `-${randomUUID()}`;
  const learned = await run(o.files, "evolution-development", development, since, cutoff);
  saveEval(stateDir, org, learned, suffix);
  const allowed = Object.keys(TARGETS).filter((p) => TARGETS[p]!.some((j) => learned.scores[j].score !== null));
  if (!allowed.some((part) => supportedParts.includes(part))) return skipped("改善案の作成と検証の両方に使える判断の事例が不足している");
  const candidates = (await o.propose(development, learned, allowed)).filter((c) =>
    Object.keys(c.changed).every((n) => supportedParts.includes(n.slice(0, -3))));
  if (candidates.length < 2) return skipped("比較できる異なる改善案が2案に満たなかった");

  const current = await run(o.files, "evolution-current", heldOut, cutoff, until);
  saveEval(stateDir, org, current, suffix);
  const finalists = [];
  let cost = learned.usage.costUsd + current.usage.costUsd;
  for (const candidate of candidates) {
    const names = Object.keys(candidate.changed);
    const files = { ...o.files, ...candidate.changed };
    const result = await run(files, "evolution-candidate", heldOut, cutoff, until);
    cost += result.usage.costUsd;
    saveEval(stateDir, org, result, `${suffix}-${result.skill.slice(0, 8)}`);
    const difference = gain(current, result, names);
    if (difference) finalists.push({ ...candidate, files, difference });
  }
  if (!finalists.length) return skipped("評価事例で改善と回帰なしの両方を確認できなかった", current);

  const again = await run(o.files, "evolution-current-recheck", heldOut, cutoff, until);
  saveEval(stateDir, org, again, suffix);
  cost += again.usage.costUsd;
  const confirmed = [];
  for (const finalist of finalists) {
    const result = await run(finalist.files, "evolution-candidate-recheck", heldOut, cutoff, until);
    saveEval(stateDir, org, result, `${suffix}-${result.skill.slice(0, 8)}`);
    cost += result.usage.costUsd;
    const difference = gain(again, result, Object.keys(finalist.changed));
    if (difference) confirmed.push({ ...finalist, result, difference: Math.min(difference, finalist.difference) });
  }
  const winner = confirmed.sort((a, b) => b.difference - a.difference)[0];
  if (!winner) return skipped("再採点で改善と回帰なしの両方を確認できなかった", again);
  const proposal = { ...winner.result, label: "evolution-proposal" };
  saveEval(stateDir, org, proposal, suffix);
  return { current: again, winner: { ...winner, proposal }, reason: null, attempts: candidates.length, cost };
}
