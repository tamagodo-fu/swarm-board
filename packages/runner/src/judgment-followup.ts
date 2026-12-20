import { createHash } from "node:crypto";
import { skillHash, type Proposal } from "@swarm-board/cli";
import { type Judgment } from "./judgment-cases.ts";
import { evaluateOrg, loadEvals, saveEval, scoresOf, type Ask, type CasePeriod, type CaseSet, type EvalResult } from "./judgment-eval.ts";
import { caseCount, caseKey, collectStrongJudgmentCases, hasEvidenceFor, judgmentsForFiles } from "./judgment-evolution.ts";
import { skillFromFiles } from "./judgment-skill.ts";

interface FollowupOptions {
  period: Omit<CasePeriod, "since" | "until"> & { stateDir: string };
  files: Record<string, string>;
  proposals: Proposal[];
  model: string;
  ask: Ask;
}

function recentAdoption(o: FollowupOptions) {
  const applied = o.proposals.filter((p) => p.evolution && p.status === "applied" && p.appliedAt)
    .sort((a, b) => a.appliedAt!.localeCompare(b.appliedAt!)).at(-1);
  if (!applied || applied.rollbackOf || o.proposals.some((p) => p.rollbackOf === applied.id)) return null;
  if (applied.appliedHash !== skillHash(o.files) || !applied.previousFiles) return null;
  const names = Object.keys(applied.files);
  if (!names.length || !names.every((n) => Object.hasOwn(applied.previousFiles!, n))) return null;
  const changed = Object.fromEntries(names.map((n) => [n, applied.previousFiles![n]!]));
  const previous = { ...o.files, ...changed };
  return skillHash(previous) === applied.baseHash ? { applied, previous, changed } : null;
}

function regressions(current: EvalResult, previous: EvalResult, judgments: Judgment[]) {
  return new Map(judgments.map((j) => {
    const now = current.scores[j].score;
    const before = previous.scores[j].score;
    const lost = new Set<string>();
    if (now === null || before === null || before - now < 0.04) return [j, lost] as const;
    for (const [index, c] of current.cases.entries()) {
      const score = c.points[j];
      if (score === undefined) continue;
      const old = previous.cases[index]!;
      const oldScore = old.points[j];
      if (!c.reply || !old.reply || oldScore === undefined) return [j, new Set<string>()] as const;
      if (oldScore - score >= 0.1) lost.add(caseKey(c.task, j));
    }
    return [j, lost] as const;
  }));
}

function relevant(cases: CaseSet, judgments: Judgment[]): CaseSet {
  return {
    triage: cases.triage.filter((c) => judgments.some((j) => Object.hasOwn(c.gold, j))),
    chiefOfStaff: judgments.some((j) => j.startsWith("chief-of-staff-")) ? cases.chiefOfStaff : [],
    weekly: judgments.includes("weekly-report") ? cases.weekly : [],
    intake: judgments.includes("intake") ? cases.intake : [],
    autoClose: judgments.includes("auto-close") ? cases.autoClose : [],
    decisions: judgments.includes("decisions") ? cases.decisions : [],
  };
}

/** Reassess an adopted change on cases that arrived while it was in force. Return only a proposed reversal. */
export async function reviewAdoption(o: FollowupOptions) {
  const last = recentAdoption(o);
  if (!last) return null;
  const { applied, previous, changed } = last;
  const { org, stateDir, now } = o.period;
  const firstEligible = Date.parse(applied.appliedAt!) + 1;
  const windowStart = now.getTime() - 28 * 86_400_000;
  const since = new Date(Math.max(firstEligible, windowStart)).toISOString();
  const until = now.toISOString();
  if (since >= until) return null;
  const period = { ...o.period, since, until };
  const judged = judgmentsForFiles(Object.keys(changed));
  const cases = await collectStrongJudgmentCases(period);
  const supported = judged.filter((j) => hasEvidenceFor(cases, j));

  if (!supported.length) {
    const scores = scoresOf([]);
    for (const j of judged) scores[j] = { score: null, n: caseCount(cases, j) };
    saveEval(stateDir, org, {
      at: until, label: "evolution-followup-current", skill: applied.appliedHash!, model: o.model, since, until, scores,
      usage: { calls: 0, costUsd: 0, inputTokens: 0, outputTokens: 0 }, cases: [],
    }, `-${applied.id}`);
    return null;
  }

  const fixedCases = relevant(cases, judged);
  const evidenceHash = createHash("sha256").update(JSON.stringify([applied.id, o.model, fixedCases])).digest("hex");
  if (loadEvals(stateDir, org, true).some((r) => r.evidenceHash === evidenceHash)) return null;
  const suffix = `-${applied.id}-${evidenceHash.slice(0, 12)}`;

  const score = async (files: Record<string, string>, pass: string) => {
    const { result } = await evaluateOrg({
      ...period, label: `evolution-followup-${pass}`, cases: fixedCases, skill: skillFromFiles(files),
      skillHash: skillHash(files), ask: o.ask, model: o.model, strict: true,
    });
    saveEval(stateDir, org, result, suffix);
    return result;
  };
  const complete = (current: EvalResult, others: EvalResult[]) => {
    if ([current, ...others].every((r) => r.cases.every((c) => c.reply !== null))) {
      saveEval(stateDir, org, { ...current, evidenceHash }, suffix);
    }
  };
  const current = await score(o.files, "current");
  const former = await score(previous, "previous");
  const first = regressions(current, former, supported);
  if (![...first.values()].some((ids) => ids.size >= 2)) {
    complete(current, [former]);
    return null;
  }

  const rechecked = await score(o.files, "current-recheck");
  const restored = await score(previous, "previous-recheck");
  const repeat = regressions(rechecked, restored, supported);
  const confirmed = supported.filter((j) => [...first.get(j)!].filter((id) => repeat.get(j)!.has(id)).length >= 2);
  if (!confirmed.length) {
    complete(rechecked, [current, former, restored]);
    return null;
  }
  return { current: rechecked, proposal: restored, changed, judgments: judged, confirmed, rollbackOf: applied.id };
}
