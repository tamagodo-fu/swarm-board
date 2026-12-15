// Decision rules proposed from questions of the same kind (written by the runner under <state>/rule-proposals/).
// `sb rules adopt` adds the ones of a proposal the person went ahead with (the agent of its task runs it).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SwarmBoardError, type Handoff } from "@swarm-board/core";
import { approvedTask } from "./approved.ts";
import { resolveOrg, type OpsContext } from "./ops.ts";

export const RULE_PROPOSAL_LABEL = "rule-proposal";

export interface RuleCandidate {
  project: string;
  /** One line: "When X, do Y". */
  text: string;
  /** The questions it rests on, and the events of their answers. */
  askIds: string[];
  sourceEventIds: string[];
}

export interface RuleProposal {
  id: string;
  org: string;
  createdAt: string;
  /** The Triage task the person approves or rejects. */
  task: string;
  status: "open" | "adopted" | "declined";
  candidates: RuleCandidate[];
  /** Numbers (from 1) of the candidates that became rules. */
  adopted?: number[];
}

/** How a candidate reads in the task the person approves. Only such a line becomes a rule. */
export const candidateLine = (n: number, c: Pick<RuleCandidate, "text" | "project">) => `${n}. ${c.text}(project: ${c.project}、`;

const proposalsDir = (stateDir: string, org: string) => join(stateDir, "rule-proposals", org);

export function loadRuleProposals(stateDir: string, org: string): RuleProposal[] {
  let files: string[];
  try {
    files = readdirSync(proposalsDir(stateDir, org)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  return files
    .map((f) => JSON.parse(readFileSync(join(proposalsDir(stateDir, org), f), "utf8")) as RuleProposal)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function saveRuleProposal(stateDir: string, p: RuleProposal): void {
  mkdirSync(proposalsDir(stateDir, p.org), { recursive: true });
  writeFileSync(join(proposalsDir(stateDir, p.org), `${p.id}.json`), JSON.stringify(p, null, 2));
}

/** Adds the candidates (all, or the numbers in `only`) as decision rules. Refused unless the person went ahead
 * with the proposal's task, and for what that task shows: the proposal's file alone is not trusted. */
export async function adoptRules(ctx: OpsContext, stateDir: string, id: string, only?: number[]): Promise<Handoff[]> {
  const org = await resolveOrg(ctx);
  const p = loadRuleProposals(stateDir, org.key).find((x) => x.id === id);
  if (!p) throw new SwarmBoardError("not_found", `no rule proposal ${id}`);
  if (p.status !== "open") throw new SwarmBoardError("invalid_transition", `proposal ${id} is ${p.status}`);
  const { task, sinceGo } = await approvedTask(ctx, p.task);
  const picked = only ?? p.candidates.map((_, i) => i + 1);
  const unknown = picked.filter((n) => !p.candidates[n - 1]);
  if (!picked.length || unknown.length) throw new SwarmBoardError("validation", `proposal ${id} has candidates 1 to ${p.candidates.length}`);
  const shown = task.definition?.outcome.split("\n") ?? [];
  const rewritten = sinceGo.some((e) => e.type === "definition_set" || (e.type === "updated" && (e.data?.fields as string[] | undefined)?.includes("definition")));
  const asApproved =
    !rewritten &&
    task.labels.includes(RULE_PROPOSAL_LABEL) &&
    task.definition?.acceptance.some((a) => a.includes(`sb rules adopt ${id} `)) &&
    picked.every((n) => shown.some((line) => line.startsWith(candidateLine(n, p.candidates[n - 1]!))));
  if (!asApproved) throw new SwarmBoardError("invalid_transition", `proposal ${id} is not what the person approved in ${task.identifier}`);
  const added: Handoff[] = [];
  for (const n of new Set(picked)) {
    const { project, text, sourceEventIds } = p.candidates[n - 1]!;
    added.push(await ctx.store.addHandoff(org.id, { project, text, sourceEventIds }));
  }
  saveRuleProposal(stateDir, { ...p, status: "adopted", adopted: [...new Set(picked)] });
  return added;
}
