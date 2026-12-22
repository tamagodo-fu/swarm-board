// tools.json `accounts.github`: on a machine signed in to several GitHub accounts, each org's agents work as its own.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunner, type RunnerOptions } from "../src/index.ts";
import { mkProject, world } from "./support.ts";

async function promptWith(opts: Partial<RunnerOptions>) {
  const w = await world();
  mkProject(w.home, "src", "legal-app");
  await w.todo({ delegate: "claude-code" });
  const stateDir = `${w.fakes.root}/state`;
  await createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir, now: () => w.clock.now, ...opts }).tick();
  const dir = join(stateDir, "launch");
  return readFileSync(join(dir, readdirSync(dir)[0]!), "utf8");
}

describe("runner: the org's GitHub account", () => {
  it("is named in the prompt with how to use it, without switching the account the others use", async () => {
    const prompt = await promptWith({ githubAccount: "example-dev" });
    expect(prompt).toContain("GH_TOKEN=$(gh auth token --user example-dev) gh");
    expect(prompt).toContain("gh auth switch");
  });

  it("is not mentioned for an org that names none, or whose setting is not an account name", async () => {
    expect(await promptWith({})).not.toContain("gh auth");
    expect(await promptWith({ githubAccount: "two words" })).not.toContain("gh auth");
  });
});
