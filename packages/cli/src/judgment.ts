// The judgement skill's numbers and proposals (written by the runner's activity-based review under <state>/judgment/):
// `sb judgment scores` shows the latest score and the trend per judgement; `sb judgment apply` writes an approved
// proposal into that org's folder, orgs/<key>/judgment/ (the agent of the proposal task runs it). The shipped
// agents/judgment/ is a template: it is read, never written.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SwarmBoardError } from "@swarm-board/core";
import { approvedTask } from "./approved.ts";
import { resolveOrg, type OpsContext } from "./ops.ts";

/** The shipped template folder (`sb` and the runner run from the repository). */
export const DEFAULT_JUDGMENT_DIR = join(import.meta.dirname, "..", "..", "..", "agents", "judgment");

/** A file's text without its `---` front matter and trailing blank lines. */
export const skillBody = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n\n?/, "").replace(/\s+$/, "");

/** The org's own judgement folder; null without SWARM_BOARD_ORGS_DIR. */
export const orgJudgmentDir = (env: Record<string, string | undefined>, orgKey: string) =>
  env.SWARM_BOARD_ORGS_DIR ? resolve(env.SWARM_BOARD_ORGS_DIR, orgKey.toLowerCase(), "judgment") : null;

export const PROPOSAL_LABEL = "judgment-proposal";

/** Judgements whose answer is yes / no from the board: without enough cases on both sides they are not scored. */
export const LEDGER_JUDGMENTS = ["intake", "auto-close", "decisions"] as const;
export type LedgerJudgment = (typeof LEDGER_JUDGMENTS)[number];

export interface ScoreCell {
  score: number | null;
  n: number;
}

/** The part of the runner's evaluation result the CLI reads. */
export interface SavedEval {
  at: string;
  label: string;
  since: string;
  until: string;
  scores: Record<string, ScoreCell>;
  usage: { calls: number; costUsd: number };
}

export interface Proposal {
  evolution?: boolean;
  appliedAt?: string;
  previousFiles?: Record<string, string>;
  appliedHash?: string;
  rollbackOf?: string;
  id: string;
  org: string;
  createdAt: string;
  /** The Triage task the person approves or rejects. */
  task: string;
  status: "open" | "applied" | "rejected";
  /** Where an approved proposal is written: the org's own judgement folder. */
  dir: string;
  /** The shipped files the org's folder starts from. */
  template: string;
  /** skillHash of the skill files the proposal was made against. */
  baseHash: string;
  /** Changed files only: name → full new text (front matter included). */
  files: Record<string, string>;
  /** The person's words when they rejected it (material for the next proposal). */
  comments: string[];
}

/** Every judgement file of the folder (`goal.md` → its full text); README.md is for people, not prompts. */
export function readSkillFiles(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "README.md").sort()) files[f] = readFileSync(join(dir, f), "utf8");
  return files;
}

/** The files an org uses: the template's, each replaced by the org's own file of the same name. */
export const readOrgSkillFiles = (template: string, orgDir: string | null): Record<string, string> => ({
  ...readSkillFiles(template),
  ...(orgDir && existsSync(orgDir) ? readSkillFiles(orgDir) : {}),
});

/** One hash over the files (what an evaluation or a proposal was made against). */
export function skillHash(files: Record<string, string>): string {
  const h = createHash("sha256");
  for (const [name, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) h.update(`${name}\0${text}\0`);
  return h.digest("hex").slice(0, 16);
}

const judgmentDir = (stateDir: string, kind: "evals" | "proposals", org: string) => join(stateDir, "judgment", kind, org);

export function loadProposals(stateDir: string, org: string): Proposal[] {
  try {
    const dir = judgmentDir(stateDir, "proposals", org);
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Proposal)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    return [];
  }
}

export function saveProposal(stateDir: string, p: Proposal): void {
  const dir = judgmentDir(stateDir, "proposals", p.org);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${p.id}.json`), JSON.stringify(p, null, 2));
}

export function loadEvalsOf(stateDir: string, org: string): SavedEval[] {
  try {
    const dir = judgmentDir(stateDir, "evals", org);
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as SavedEval)
      .sort((a, b) => a.at.localeCompare(b.at));
  } catch {
    return [];
  }
}

export interface Rule {
  name: string;
  /** The file in use: the org's own, else the template's. */
  file: string;
  body: string;
}

/** The rules in force for the org, as triage reads them: what the standalone skills (define, prioritize) follow. */
export async function rules(ctx: OpsContext, env: Record<string, string | undefined>, names: string[]): Promise<Rule[]> {
  const org = await resolveOrg(ctx);
  const own = orgJudgmentDir(env, org.key);
  if (!names.length) throw new SwarmBoardError("validation", "name the rules to read, e.g. definition or priority");
  return names.map((name) => {
    const found = /^[a-z-]+$/.test(name)
      ? [own, env.SWARM_BOARD_JUDGMENT_DIR || DEFAULT_JUDGMENT_DIR].flatMap((d) => (d ? [join(d, `${name}.md`)] : [])).find(existsSync)
      : undefined;
    if (!found) throw new SwarmBoardError("not_found", `no judgment rules ${name}`);
    return { name, file: found, body: skillBody(readFileSync(found, "utf8")) };
  });
}

export async function learning(ctx: OpsContext, stateDir: string) {
  const { key } = await resolveOrg(ctx);
  const file = join(stateDir, "learning", key, "activity.json");
  const activity = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  const proposals = loadProposals(stateDir, key).filter(p => p.evolution || p.rollbackOf)
    .map(({ id, task, status, appliedAt, rollbackOf }) => ({ id, task, status, appliedAt, rollbackOf }));
  const followup = loadEvalsOf(stateDir, key).filter(e => e.label.startsWith("evolution-followup-"))
    .slice(-4).map(({ at, since, until, label, scores }) => ({ at, since, until, label, scores }));
  return { activity, proposals, followup };
}

export interface ScoreRow {
  judgment: string;
  latest: ScoreCell;
  /** The skill in use, oldest first (one per evaluation). */
  trend: Array<{ at: string; score: number | null }>;
}

/** The skill in use (label "current"), per judgement: the latest score and every earlier one. */
export async function scores(ctx: OpsContext, stateDir: string): Promise<{ rows: ScoreRow[]; latest: SavedEval | null }> {
  const org = await resolveOrg(ctx);
  const evals = loadEvalsOf(stateDir, org.key).filter((e) => e.label === "current" || (e.label === "evolution-current" && Object.values(e.scores).some(cell => cell.n > 0)));
  const latest = evals.at(-1) ?? null;
  const rows = Object.keys(latest?.scores ?? {}).map((judgment) => ({
    judgment,
    latest: latest!.scores[judgment]!,
    trend: evals.map((e) => ({ at: e.at.slice(0, 10), score: e.scores[judgment]?.score ?? null })),
  }));
  return { rows, latest };
}

/** Writes an approved proposal into the org's judgement folder (`to`, else the proposal's), copying the template's
 * files there the first time. Refused unless the person went ahead with its task and the rules are still the
 * ones it was made against. */
export async function applyProposal(ctx: OpsContext, stateDir: string, id: string, to?: string): Promise<Proposal> {
  const org = await resolveOrg(ctx);
  const p = loadProposals(stateDir, org.key).find((x) => x.id === id);
  if (!p) throw new SwarmBoardError("not_found", `no judgment proposal ${id}`);
  if (p.status !== "open") throw new SwarmBoardError("invalid_transition", `proposal ${id} is ${p.status}`);
  await approvedTask(ctx, p.task);
  const dir = resolve(to ?? p.dir);
  if (dir === resolve(p.template)) throw new SwarmBoardError("validation", `${dir} is the shipped template; it is never written`);
  const current = readOrgSkillFiles(p.template, dir);
  if (skillHash(current) !== p.baseHash) throw new SwarmBoardError("conflict", `the rules in ${dir} changed since the proposal was made; it is not applied`);
  const names = Object.keys(p.files);
  if (names.some((n) => !/^[a-z-]+\.md$/.test(n) || n === "README.md")) throw new SwarmBoardError("validation", `proposal ${id} names a file outside the judgement files`);
  if (p.evolution && names.some(n => !Object.hasOwn(current, n))) {
    throw new SwarmBoardError("validation", "evolution requires existing judgment files");
  }
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries({ ...current, ...p.files })) {
    if (name in p.files || !existsSync(join(dir, name))) writeFileSync(join(dir, name), text);
  }
  const applied: Proposal = {
    ...p, dir, status: "applied",
    ...(p.evolution ? {
      appliedAt: new Date().toISOString(),
      previousFiles: Object.fromEntries(names.map(n => [n, current[n]!])),
      appliedHash: skillHash({ ...current, ...p.files }),
    } : {}),
  };
  saveProposal(stateDir, applied);
  return applied;
}
