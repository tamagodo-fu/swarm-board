// The judgement skill: the wording of triage's and the Chief of Staff's judgements lives in
// one file per judgement, read again for every prompt (only the files that call needs), so an approved
// improvement takes effect on the next call. The code keeps only the reply's shape and the safety rules.
// agents/judgment/ is the shipped template; an org's own files, orgs/<key>/judgment/, replace it one by one.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_JUDGMENT_DIR, orgJudgmentDir, skillBody } from "@swarm-board/cli";
import type { Env } from "./exec.ts";
export { DEFAULT_JUDGMENT_DIR, orgJudgmentDir, readSkillFiles, skillBody, skillHash } from "@swarm-board/cli";

/** Triage's prompt is these files' bodies, in this order ("definition" only when a definition is drafted). */
export const TRIAGE_PARTS = ["triage", "initiative", "size", "definition", "priority", "model-effort", "routing", "project"] as const;
export const CHIEF_OF_STAFF_PART = "chief-of-staff";
export const WEEKLY_PART = "weekly-report";
/** Most characters a judgement file's body may have: it goes into every call (see the report for why 1,500). */
export const MAX_CHARS = 1500;

/** Where the judgement files come from: a folder, or files held in memory (a proposal being evaluated). */
export interface JudgmentSkill {
  /** The body of `<name>.md`. */
  part(name: string): string;
}

export function skillFromFiles(files: Record<string, string>): JudgmentSkill {
  return {
    part(name) {
      const text = files[`${name}.md`];
      if (text === undefined) throw new Error(`judgment skill: ${name}.md is missing`);
      return skillBody(text);
    },
  };
}

export const loadJudgment = (dir: string = process.env.SWARM_BOARD_JUDGMENT_DIR || DEFAULT_JUDGMENT_DIR): JudgmentSkill => ({
  part: (name) => skillBody(readFileSync(join(dir, `${name}.md`), "utf8")),
});

/** The template folder: the shipped one, or SWARM_BOARD_JUDGMENT_DIR. Never written. */
export const templateDir = (env: Env) => env.SWARM_BOARD_JUDGMENT_DIR || DEFAULT_JUDGMENT_DIR;

/** The org's rules, read at each call: its own file where there is one, else the template's. */
export function loadOrgJudgment(env: Env, orgKey: string): JudgmentSkill {
  const own = orgJudgmentDir(env, orgKey);
  const template = loadJudgment(templateDir(env));
  return {
    part: (name) => (own && existsSync(join(own, `${name}.md`)) ? loadJudgment(own) : template).part(name),
  };
}

export const triageRules = (skill: JudgmentSkill, needsDefinition: boolean) =>
  TRIAGE_PARTS.filter((p) => needsDefinition || p !== "definition").map((p) => skill.part(p)).join("\n");

export const chiefOfStaffRules = (skill: JudgmentSkill) => skill.part(CHIEF_OF_STAFF_PART);

/** Files whose body is over `MAX_CHARS`. */
export const oversized = (files: Record<string, string>) =>
  Object.entries(files).flatMap(([name, text]) => (skillBody(text).length > MAX_CHARS ? [{ name, chars: skillBody(text).length }] : []));
