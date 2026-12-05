import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_JUDGMENT_DIR } from "../src/judgment-skill.ts";

const root = join(DEFAULT_JUDGMENT_DIR, "..", "..");
const body = (text: string) => text.split("---").slice(2).join("---").trim();

describe("sending a document: the target is never filled in by interpretation", () => {
  it("the Chief of Staff asks back when the target document is not one, instead of adding its own reading", () => {
    const text = readFileSync(join(DEFAULT_JUDGMENT_DIR, "chief-of-staff.md"), "utf8");
    expect(text).toContain("送る資料");
    expect(text).toContain("解釈を足して渡さず");
    expect(body(text).length).toBeLessThanOrEqual(1500);
  });

  it("the working agent names one document and shows it to the person before saving a draft, and leaves no old draft", () => {
    const text = readFileSync(join(root, ".agents/skills/swarm-board-work/SKILL.md"), "utf8");
    expect(text).toContain("送付物の下書き");
    expect(text).toContain("古い下書きが残らない");
  });
});
