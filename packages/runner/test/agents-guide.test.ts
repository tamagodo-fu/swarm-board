import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { PREFIX } from "../src/shape.ts";

const GUIDE = join(import.meta.dirname, "..", "..", "..", ".agents", "skills", "swarm-board-work", "SKILL.md");
const read = () => readFileSync(GUIDE, "utf8");

describe(".agents/skills/swarm-board-work: one guide, for every agent kind", () => {
  it("is a skill, so Claude Code and Codex can load it by name", () => {
    expect(read()).toMatch(/^---\nname: swarm-board-work\ndescription: .+\n---\n\n/);
  });
  it("names the acceptance prefixes triage writes, so the agent can find its lines", () => {
    for (const prefix of Object.values(PREFIX)) expect(read()).toContain(prefix.trim());
  });
});
