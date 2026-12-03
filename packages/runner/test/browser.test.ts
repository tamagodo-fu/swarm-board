// tools.json `browser`: a browser profile the person signed in to once (agent-browser). The runner points an agent's
// pane at it (session, profile, page text fenced as data) and says so in the first prompt; without the key, nothing.
// A task an intake filed carries text other people wrote, so it never gets the browser.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { DEF, mkProject, world } from "./support.ts";

async function started(browser?: { profile: string; session?: string; playwrightProfile?: string }, filedBy?: string) {
  const w = await world();
  mkProject(w.home, "src", "legal-app");
  if (filedBy) {
    const input = { title: "Reply to the mail", definition: DEF, project: "legal-app", state: "Todo" as const, delegate: "claude-code" };
    await w.store.createTask(w.org.id, input, { kind: "system", name: filedBy });
  } else await w.todo({ delegate: "claude-code" });
  const stateDir = `${w.fakes.root}/state`;
  await createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir, browser, now: () => w.clock.now }).tick();
  const dir = join(stateDir, "launch");
  const script = readdirSync(dir).find((f) => f.endsWith(".sh") && !f.endsWith(".vars.sh"))!;
  return { home: w.home, stateDir, env: w.fakes.herdr().tabs[0]!["env"] as Record<string, string>, prompt: readFileSync(join(dir, script), "utf8") };
}

describe("runner: the signed-in browser follows tools.json browser", () => {
  it("without the key, gives the pane no browser and says nothing of one", async () => {
    const { env, prompt } = await started();
    expect(Object.keys(env).filter((k) => k.startsWith("AGENT_BROWSER_"))).toEqual([]);
    expect(prompt).not.toContain("agent-browser");
  });

  it("with it, points the pane at the profile (~ expanded) and tells the agent how to use it", async () => {
    const { home, env, prompt } = await started({ profile: "~/.agent-browser/profiles/work", session: "work" });
    expect(env).toMatchObject({
      AGENT_BROWSER_SESSION: "work",
      AGENT_BROWSER_PROFILE: `${home}/.agent-browser/profiles/work`,
      AGENT_BROWSER_CONTENT_BOUNDARIES: "1",
    });
    expect(prompt).toContain("agent-browser");
    expect(prompt).toContain("agent-browser tab new --label ex-1 ");
  });

  it("gives a task an intake filed no browser, even where its pane is not confined", async () => {
    const { env, prompt } = await started({ profile: "/somewhere/profile", playwrightProfile: "/somewhere/pw" }, "intake-gmail");
    expect(Object.keys(env).filter((k) => k.startsWith("AGENT_BROWSER_") || k.startsWith("PLAYWRIGHT_"))).toEqual([]);
    expect(prompt).not.toContain("agent-browser");
    expect(prompt).not.toContain("playwright-cli");
  });

  it("without playwrightProfile, says nothing of playwright-cli", async () => {
    const { env, prompt } = await started({ profile: "/somewhere/profile" });
    expect(Object.keys(env).filter((k) => k.startsWith("PLAYWRIGHT_"))).toEqual([]);
    expect(prompt).not.toContain("playwright-cli");
  });

  it("with playwrightProfile, also points playwright-cli at its own profile, its output kept outside the worktree", async () => {
    const { home, env, prompt, stateDir } = await started({ profile: "/somewhere/profile", session: "work", playwrightProfile: "~/.playwright-cli/profiles/work" });
    expect(env).toMatchObject({
      PLAYWRIGHT_CLI_SESSION: "work",
      PLAYWRIGHT_MCP_USER_DATA_DIR: `${home}/.playwright-cli/profiles/work`,
      PLAYWRIGHT_MCP_OUTPUT_DIR: join(stateDir, "browser-output", "ex-1"),
    });
    expect(statSync(join(stateDir, "browser-output")).mode & 0o777).toBe(0o700);
    expect(prompt).toContain("playwright-cli video-start");
    expect(prompt).toContain("agent-browser tab new --label ex-1 ");
  });

  it("names the session swarm-board when tools.json gives none", async () => {
    const { env } = await started({ profile: "/somewhere/profile" });
    expect(env).toMatchObject({ AGENT_BROWSER_SESSION: "swarm-board", AGENT_BROWSER_PROFILE: "/somewhere/profile" });
  });
});
