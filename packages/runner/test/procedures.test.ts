import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { mkProject, world, type World } from "./support.ts";

/** Runs one tick and returns the first prompt the started agent was given. */
async function firstPrompt(w: World, labels: string[]): Promise<string> {
  mkProject(w.home, "src", "legal-app");
  await w.todo({ labels });
  const stateDir = `${w.fakes.root}/state`;
  await createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir, agents: ["claude-code"], slackUserId: "UTESTME", now: () => w.clock.now }).tick();
  const dir = join(stateDir, "launch");
  return readFileSync(join(dir, readdirSync(dir)[0]!), "utf8");
}

describe("kind procedures", () => {
  it("puts the scheduling procedure into the first prompt of a kind=schedule task", async () => {
    const prompt = await firstPrompt(await world(), ["kind=schedule"]);
    expect(prompt).toContain("日程調整の手順");
    expect(prompt).toContain("<@UTESTME>");
    expect(prompt).not.toContain("{{");
    expect(prompt).not.toContain("1 対 1 の事前まとめの手順");
  });

  it("puts the 1:1 procedure into a kind=oneonone task", async () => {
    expect(await firstPrompt(await world(), ["kind=oneonone"])).toContain("1 対 1 の事前まとめの手順");
  });

  it("adds no procedure to other tasks", async () => {
    const prompt = await firstPrompt(await world(), ["kind=reply"]);
    expect(prompt).not.toContain("の手順");
  });
});
