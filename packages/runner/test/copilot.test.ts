import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { launchScripts, mkProject, world, type World } from "./support.ts";

const runnerFor = (w: World) =>
  createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });

function write(path: string, body: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
}
const GUARD = { type: "command", command: "exec node /x/packages/guard/bin/sb-guard.ts copilot", timeoutSec: 3600 };
const hooksFile = (home: string, entry: Record<string, unknown>) =>
  write(join(home, ".copilot", "hooks", "swarm-board.json"), { version: 1, hooks: { PreToolUse: [entry] } });

async function tick(w: World) {
  const t = await w.todo({ delegate: "copilot-neon" });
  return { t, report: await runnerFor(w).tick() };
}

describe("runner: the Copilot executors", () => {
  it.each([
    ["copilot-carbon", "gemini-4-carbon"],
    ["copilot-neon", "gemini-4-neon"],
  ])("%s starts copilot on %s, on the stored sign-in and its own permissions", async (delegate, model) => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    hooksFile(w.home, GUARD);
    // Copilot writes comments into its JSON files.
    write(join(w.home, ".copilot", "settings.json"), '// User settings\n{ "disableAllHooks": false }\n');
    await w.todo({ delegate });
    await runnerFor(w).tick();
    const script = launchScripts(w).at(-1)!;
    expect(script).toContain(`copilot --model ${model} --no-ask-user --no-auto-update -i `);
    for (const name of ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN", "COPILOT_HOME", "COPILOT_ALLOW_ALL", "COPILOT_PROVIDER_BASE_URL"]) expect(script).toContain(`-u ${name} `);
    expect(script).not.toMatch(/--allow-all|--yolo/);
  });

  it.each<[string, (home: string, project: string) => void]>([
    ["no hooks file", () => {}],
    ["another hook only", (home) => hooksFile(home, { ...GUARD, command: "true" })],
    ["a time limit the guard could outlast", (home) => hooksFile(home, { ...GUARD, timeoutSec: 30 })],
    ["the person's settings turning hooks off", (home) => {
      hooksFile(home, GUARD);
      write(join(home, ".copilot", "settings.json"), { disableAllHooks: true });
    }],
    ["the repository's settings turning hooks off", (home, project) => {
      hooksFile(home, GUARD);
      write(join(project, ".github", "copilot", "settings.json"), { disableAllHooks: true });
    }],
    ["a hook switched off by its key", (home, project) => {
      hooksFile(home, GUARD);
      write(join(project, ".github", "copilot", "settings.local.json"), { disabledHooks: ["abc"] });
    }],
    ["settings that cannot be read", (home) => {
      hooksFile(home, GUARD);
      write(join(home, ".copilot", "settings.json"), "{ broken");
    }],
  ])("does not start one with %s", async (_, setUp) => {
    const w = await world();
    setUp(w.home, mkProject(w.home, "src", "legal-app"));
    const { t, report } = await tick(w);
    expect(report.started).toEqual([]);
    expect(report.skipped).toContainEqual({ task: t.identifier, reason: "launch_failed" });
    expect((await w.store.getTask(t.id))!.lease).toBeFalsy();
  });

  // A claim would put its name on the task, and every later start would fail the same way.
  it("is left out of the default order while its hook is not there", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo();
    await createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now, agents: ["copilot-neon", "claude-code"] }).tick();
    expect((await w.store.getTask(t.id))!.delegate).toBe("claude-code");
  });
});
