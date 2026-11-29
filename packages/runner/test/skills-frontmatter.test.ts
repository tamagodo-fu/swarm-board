// Every bundled skill must load: Claude Code and Codex drop a skill whose frontmatter is not valid YAML.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SKILLS = join(import.meta.dirname, "..", "..", "..", ".agents", "skills");
const skills = readdirSync(SKILLS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);

describe(".agents/skills: frontmatter every agent can parse", () => {
  it.each(skills)("%s has name and a one-line description that YAML reads as plain text", (skill) => {
    const text = readFileSync(join(SKILLS, skill, "SKILL.md"), "utf8");
    const m = text.match(/^---\nname: (.+)\ndescription: (.+)\n---\n\n/);
    expect(m, "frontmatter is name, then description, each on one line").not.toBeNull();
    const [, name, description] = m!;
    expect(name).toBe(skill);
    // An unquoted YAML value breaks on ": " (read as a nested key) and " #" (read as a comment), and on a leading indicator.
    expect(description).not.toMatch(/: | #/);
    expect(description).not.toMatch(/^[-?:,[\]{}#&*!|>'"%@`]/);
  });
});
