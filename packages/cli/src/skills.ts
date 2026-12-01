// The org's own additions to a shipped skill. The shipped .agents/skills/<name>/SKILL.md stays the public procedure;
// what holds for one org (grown from the person's words) goes to orgs/<key>/skills/<name>/SKILL.md, outside the public
// repository. The two are read together, the org's after the shipped one, and the org's win where they differ.
// Claude Code and Codex do not merge two skills of the same name, so swarm-board puts them together itself:
// the runner in the first prompt, `sb skills extra` for a skill a person asks for by hand.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SwarmBoardError } from "@swarm-board/core";
import { skillBody } from "./judgment.ts";

/** The shipped skills (`sb` and the runner run from the repository). */
const SHIPPED = join(import.meta.dirname, "..", "..", "..", ".agents", "skills");

export interface SkillExtra {
  file: string;
  body: string;
}

/** The org's additions to the shipped skill `name`, or null when it has none. */
export function orgSkillExtra(orgsDir: string | undefined, orgKey: string, name: string): SkillExtra | null {
  if (!/^swarm-board-[a-z]+$/.test(name) || !existsSync(join(SHIPPED, name, "SKILL.md"))) throw new SwarmBoardError("not_found", `no shipped skill ${name}`);
  if (!orgsDir) return null;
  const file = resolve(orgsDir, orgKey.toLowerCase(), "skills", name, "SKILL.md");
  return existsSync(file) ? { file, body: skillBody(readFileSync(file, "utf8")) } : null;
}
