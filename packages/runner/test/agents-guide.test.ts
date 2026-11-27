import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const GUIDE = join(import.meta.dirname, "..", "..", "..", ".agents", "skills", "swarm-board", "SKILL.md");
const read = () => readFileSync(GUIDE, "utf8");

describe(".agents/skills/swarm-board: one guide, for every agent kind", () => {
  it("is a skill, so Claude Code and Codex can load it by name", () => {
    expect(read()).toMatch(/^---\nname: swarm-board\ndescription: .+\n---\n\n/);
  });

  it("tells the agent to search the decision rules at judgement calls, before asking, and to name the rule on submit", () => {
    const guide = read();
    expect(guide).toContain('sb rules search "');
    expect(guide.indexOf("sb rules search")).toBeLessThan(guide.indexOf("sb ask EX-8"));
    expect(guide).toMatch(/--note "followed rule:/);
  });

  it("tells the agent that Slack stops at a draft without the AI line, sent by the person from In Review", () => {
    const guide = read();
    expect(guide).toContain("slack_send_message_draft");
    expect(guide).toMatch(/draft[^\n]*without the line `AIアシスタントによる代理の連絡です`/);
    expect(guide).not.toMatch(/Slack messages inside the company \(with the opening line/);
  });

  it("tells the agent to check the acceptance lines marked for it before submitting, and to wait when it cannot start", () => {
    const guide = read();
    expect(guide).toContain("agent が確かめる:");
    expect(guide).toContain("人が判断する:");
    expect(guide).toContain("始められる条件:");
    expect(guide.indexOf("agent が確かめる:")).toBeLessThan(guide.indexOf("## 6. Submit"));
  });
});
