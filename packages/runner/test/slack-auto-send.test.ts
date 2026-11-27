// tools.json `slack.autoSend`: off (the default) = agents leave Slack as a draft for the person; on = they send
// it themselves. The runner hands the setting to the pane's guard and says it in the first prompt.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { mkProject, world } from "./support.ts";

async function started(slackAutoSend?: boolean) {
  const w = await world();
  mkProject(w.home, "src", "legal-app");
  await w.todo({ delegate: "claude-code" });
  const stateDir = `${w.fakes.root}/state`;
  await createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir, slackAutoSend, now: () => w.clock.now }).tick();
  const dir = join(stateDir, "launch");
  return { env: w.fakes.herdr().tabs[0]!["env"] as Record<string, string>, prompt: readFileSync(join(dir, readdirSync(dir)[0]!), "utf8") };
}

describe("runner: Slack sending follows tools.json slack.autoSend", () => {
  it("by default tells neither the guard nor the agent that Slack may be sent", async () => {
    const { env, prompt } = await started();
    expect(env).not.toHaveProperty("SWARM_BOARD_SLACK_AUTO_SEND");
    expect(prompt).not.toContain("AIアシスタントによる代理の連絡です");
  });

  it("with autoSend on, lets the pane's guard pass sends and tells the agent to open them with the AI line", async () => {
    const { env, prompt } = await started(true);
    expect(env).toMatchObject({ SWARM_BOARD_SLACK_AUTO_SEND: "1" });
    expect(prompt).toContain("AIアシスタントによる代理の連絡です");
  });
});
