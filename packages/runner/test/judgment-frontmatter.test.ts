// Every judgement file's frontmatter must stay valid YAML: an unquoted value with ": " breaks it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_JUDGMENT_DIR, readSkillFiles } from "../src/judgment-skill.ts";

const files = Object.keys(readSkillFiles(DEFAULT_JUDGMENT_DIR));
// A JSON string is also a YAML double-quoted scalar, so a value of this shape parses as plain text.
const HEAD = /^---\nname: ([a-z-]+)\ndescription: (".*")\nused-by: (".*")\n---\n\n/;

describe("agents/judgment: frontmatter every YAML reader can parse", () => {
  it.each(files)("%s has the file's name, and a quoted description and used-by", (file) => {
    const m = readFileSync(join(DEFAULT_JUDGMENT_DIR, file), "utf8").match(HEAD);
    expect(m, "frontmatter is name, then quoted description and used-by, each on one line").not.toBeNull();
    const [, name, description, usedBy] = m!;
    expect(`${name}.md`).toBe(file);
    expect(JSON.parse(description!).trim()).not.toBe("");
    expect(JSON.parse(usedBy!).trim()).not.toBe("");
  });
});
