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
  it("tells the agent to give a document for a human decision one purpose, with the conclusion and the decision asked for first", () => {
    expect(read()).toMatch(/判断を求める資料は、1 つの資料に 1 つの用途/);
  });
});
