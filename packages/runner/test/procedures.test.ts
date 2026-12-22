import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

/** Runs one tick and returns the first prompt the started agent was given. */
async function firstPrompt(w: World, labels: string[], more: { orgsDir?: string; agentGuide?: string } = {}): Promise<string> {
  mkProject(w.home, "src", "legal-app");
  await w.todo({ labels });
  const stateDir = `${w.fakes.root}/state`;
  await createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir, agents: ["claude-code"], slackUserId: "UTESTME", now: () => w.clock.now, ...more }).tick();
  const dir = join(stateDir, "launch");
  return readFileSync(join(dir, readdirSync(dir)[0]!), "utf8");
}

describe("kind procedures", () => {
  it("puts the scheduling procedure into the first prompt of a kind=schedule task", async () => {
    const prompt = await firstPrompt(await world(), ["kind=schedule"]);
    expect(prompt).toContain("日程調整の手順");
    expect(prompt).toContain("<@UTESTME>");
    expect(prompt).not.toContain("{{");
    expect(prompt).not.toContain("name: swarm-board-schedule"); // the skill's front matter stays out
  });

  it("puts the crux review procedure into the first prompt of a kind=crux-review task", async () => {
    const prompt = await firstPrompt(await world(), ["kind=crux-review"]);
    expect(prompt).toContain("crux review の手順");
    expect(prompt).toContain("--state Triage");
    expect(prompt).not.toContain("{{");
  });

  it("puts the explore procedure into the first prompt of a kind=explore task", async () => {
    const prompt = await firstPrompt(await world(), ["kind=explore"]);
    expect(prompt).toContain("作りながらゴールを固める手順");
    expect(prompt).toContain("--parent");
    expect(prompt).not.toContain("name: swarm-board-explore");
  });

  it("puts the improvement procedure into the first prompt of a kind=improve-agents task", async () => {
    const prompt = await firstPrompt(await world(), ["kind=improve-agents"]);
    expect(prompt).toContain("skill とプロンプトを改善する手順");
    expect(prompt).not.toContain("{{");
  });

  it("puts the chore procedure into the first prompt of a chore (label chore:<kind>)", async () => {
    const prompt = await firstPrompt(await world(), ["kind=reply", "chore:共有の承認"]);
    expect(prompt).toContain("雑務の手順");
    expect(prompt).toContain("--done");
    expect(prompt).not.toContain("{{");
    expect(prompt).not.toContain("name: swarm-board-chore");
  });

  it("adds no procedure to other tasks", async () => {
    const prompt = await firstPrompt(await world(), ["kind=reply"]);
    expect(prompt).not.toContain("の手順");
  });
});

describe("the org's own additions to a skill (orgs/<key>/skills/<name>/SKILL.md)", () => {
  /** An orgs folder whose org EX adds `text` to the skill `name`. */
  function orgsWith(w: World, name: string, text: string): string {
    const orgsDir = join(w.fakes.root, "orgs");
    mkdirSync(join(orgsDir, "ex", "skills", name), { recursive: true });
    writeFileSync(join(orgsDir, "ex", "skills", name, "SKILL.md"), `---\nname: ${name}\n---\n\n${text}\n`);
    return orgsDir;
  }

  it("puts the org's additions after the shipped procedure of a kind task, and says they win", async () => {
    const w = await world();
    const prompt = await firstPrompt(w, ["kind=crux-review"], { orgsDir: orgsWith(w, "swarm-board-crux", "ORG CRUX STEP") });
    expect(prompt).toContain("crux review の手順");
    expect(prompt).toContain("ORG CRUX STEP");
    expect(prompt.indexOf("ORG CRUX STEP")).toBeGreaterThan(prompt.indexOf("crux review の手順"));
    expect(prompt).toContain("この Org での追記");
    expect(prompt).not.toContain("name: swarm-board-crux");
  });

  it("names the org's additions to the work guide next to the guide", async () => {
    const w = await world();
    const orgsDir = orgsWith(w, "swarm-board-work", "ORG WORK STEP");
    const prompt = await firstPrompt(w, [], { orgsDir, agentGuide: "/repo/.agents/skills/swarm-board-work/SKILL.md" });
    expect(prompt).toContain("How to work with the board (claim, heartbeat, ask, submit): /repo/.agents/skills/swarm-board-work/SKILL.md");
    expect(prompt).toContain(`additions to the guide (they win where the two differ): ${join(orgsDir, "ex", "skills", "swarm-board-work", "SKILL.md")}`);
  });

  it("tells the agent to read the work guide before the work, not only names where it is", async () => {
    const w = await world();
    const prompt = await firstPrompt(w, [], { agentGuide: "/guide/SKILL.md" });
    expect(prompt).toContain("Read the work guide in full before you start the work");
    expect(prompt.indexOf("Read the work guide")).toBeLessThan(prompt.indexOf("/guide/SKILL.md"));
  });

  it("adds nothing when the org has no additions", async () => {
    const w = await world();
    const orgsDir = join(w.fakes.root, "orgs");
    mkdirSync(join(orgsDir, "ex"), { recursive: true });
    const prompt = await firstPrompt(w, ["kind=crux-review"], { orgsDir, agentGuide: "/guide/SKILL.md" });
    expect(prompt).not.toContain("この Org での追記");
    expect(prompt).not.toContain("additions to the guide");
  });
});
