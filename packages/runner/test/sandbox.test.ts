// tools.json `sandbox.intakeTasks`: the Claude Code pane of a task an intake filed is confined. Fake herdr, a
// fake claude that records the environment and argv it really got, a stand-in for the server's agent port.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import type { Task } from "@swarm-board/core";
import { afterEach, describe, expect, it } from "vitest";
import { createRunner, readAgentGrant } from "../src/index.ts";
import { DEF, git, launchScripts, mkProject, mkRepo, valuesOf, world, type World } from "./support.ts";

const INSTALL = realpathSync(resolve(import.meta.dirname, "../../.."));
const servers: Server[] = [];
const paneTmps: string[] = [];
afterEach(() => {
  for (const dir of paneTmps.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const s of servers.splice(0)) s.close();
});

async function listen(body: string): Promise<string> {
  const server = createServer((_, res) => res.end(body));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return String((server.address() as AddressInfo).port);
}

const stateDir = (w: World) => `${w.fakes.root}/state`;

async function setup(extra: Partial<Parameters<typeof createRunner>[0]> = {}, env: Record<string, string> = {}) {
  const w = await world();
  const app = mkProject(w.home, "src", "legal-app");
  // Stands in for claude: keeps what the pane's command line gave it.
  const claude = join(w.fakes.binDir, "claude");
  writeFileSync(claude, `#!/bin/sh\nenv > '${w.fakes.root}/claude-env'\nprintf '%s\\0' "$@" > '${w.fakes.root}/claude-args'\n`);
  chmodSync(claude, 0o755);
  const alerts: string[] = [];
  const port = await listen('{"swarmBoardAgent":true}');
  const runner = createRunner({
    store: w.store, org: "EX", stateDir: stateDir(w), now: () => w.clock.now, platform: "darwin",
    env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_AGENT_PORT: port, ...env },
    sandbox: { intakeTasks: true }, onAlert: (m) => alerts.push(m), ...extra,
  });
  const intake = (actor: string | null = "slack-intake", more: Record<string, unknown> = {}) =>
    w.store.createTask(w.org.id, { title: "メールに返信する", definition: DEF, project: "legal-app", state: "Todo", delegate: "claude-code", attachments: [{ url: "https://example.com/m", title: "m" }], ...more }, actor ? { kind: "system", name: actor } : undefined);
  const claudeEnv = () => Object.fromEntries(readFileSync(`${w.fakes.root}/claude-env`, "utf8").split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  const claudeArgs = () => readFileSync(`${w.fakes.root}/claude-args`, "utf8").split("\0").slice(0, -1);
  const settings = () => JSON.parse(readFileSync(valuesOf(claudeArgs(), "--settings")[0]!, "utf8"));
  // The pane's temporary folder is made under /tmp: remove it after the test.
  const tick = runner.tick;
  runner.tick = async () => {
    const report = await tick();
    try {
      const dir = claudeEnv().CLAUDE_CODE_TMPDIR;
      if (dir?.startsWith("/private/tmp/sb-pane-")) paneTmps.push(dir);
    } catch {} // no claude was started
    return report;
  };
  return { w, app: realpathSync(app), runner, alerts, port, intake, claudeEnv, claudeArgs, settings };
}

const confined = (w: World) => launchScripts(w).at(-1)!.includes("--restricted");
const real = (p: string) => realpathSync(p);

describe("confined panes for tasks an intake filed", () => {
  it.each(["slack-intake", "intake-gmail"])("starts a task filed by %s without the person's settings, MCP servers or web tools", async (actor) => {
    const s = await setup();
    await s.intake(actor);

    expect((await s.runner.tick()).started).toHaveLength(1);

    const args = s.claudeArgs();
    expect(args).toContain("--restricted");
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--mcp-config");
    expect(valuesOf(args, "--permission-mode")).toEqual(["auto"]);
    const tools = valuesOf(args, "--tools")[0]!.split(",");
    expect(tools).toContain("Bash");
    expect(tools.filter((t) => /^(WebFetch|WebSearch|Agent|Task|Monitor)$/.test(t))).toEqual([]);
    expect(args.at(-1)).toContain("EX-1");
  });

  it("opens the earlier confined session again, still confined", async () => {
    const s = await setup();
    const t = await s.intake();
    await s.runner.tick();
    const id = valuesOf(s.claudeArgs(), "--session-id")[0]!;
    const project = join(s.w.home, ".claude", "projects", s.app.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, `${id}.jsonl`), "");
    await s.w.store.stop(t.id);

    await s.runner.tick();

    const args = s.claudeArgs(); // the resume succeeded: no fallback ran after it
    expect(args).toContain("--restricted");
    expect(valuesOf(args, "--resume")).toEqual([id]);
    expect(valuesOf(args, "--permission-mode")).toEqual(["auto"]);
    expect(args).toContain("--settings");
  });

  it("gives the sandbox no way to the ledger, the state folder or the install, and the network only to the agent port and the listed domains", async () => {
    const s = await setup({ sandbox: { intakeTasks: true, allowedDomains: ["docs.example.com", "*.example.org"] } });
    await s.intake();

    await s.runner.tick();

    const { sandbox, permissions, autoMemoryEnabled } = s.settings();
    expect(sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false });
    expect(sandbox.network).toEqual({ allowedDomains: [`127.0.0.1:${s.port}`, "docs.example.com", "*.example.org"], strictAllowlist: true });
    const closed = [real(s.w.dbPath), real(stateDir(s.w)), `${real(stateDir(s.w))}-chat-files`, INSTALL];
    for (const path of closed) {
      expect(sandbox.filesystem.denyRead).toContain(path);
      expect(sandbox.filesystem.denyWrite).toContain(path);
      expect(permissions.deny).toContain(`Read(/${path})`);
      expect(permissions.deny).toContain(`Edit(/${path}/**)`);
    }
    // nothing closed is opened again by an allowRead
    for (const open of sandbox.filesystem.allowRead as string[]) {
      expect(closed.filter((c) => c === open || c.startsWith(`${open}/`) || open.startsWith(`${c}/`)), open).toEqual([]);
    }
    expect(sandbox.filesystem.denyRead).toEqual(expect.arrayContaining([real(s.w.home), "/private/tmp", "/private/var/folders"]));
    expect(permissions.deny).toEqual(expect.arrayContaining(["Read(~/.claude/**)", "Edit(~/.claude/**)", `Edit(/${s.app}/**/.git/**)`, `Edit(/${s.app}/**/CLAUDE.md)`]));
    expect(sandbox.filesystem.denyWrite).toContain(`${s.app}/.git`);
    expect(autoMemoryEnabled).toBe(false);
  });

  it("gives the pane the run's token and the agent port, and nothing that names the ledger or the person's variables", async () => {
    const s = await setup();
    const t = await s.intake();

    await s.runner.tick();

    const env = s.claudeEnv();
    const task = (await s.w.store.getTask(t.id))!;
    expect(readAgentGrant(stateDir(s.w), env.SWARM_BOARD_AGENT_TOKEN!)).toEqual({ taskId: t.id, runId: task.runs[0]!.id, agent: "claude-code" });
    expect(env.SWARM_BOARD_AGENT_URL).toBe(`http://127.0.0.1:${s.port}`);
    expect(Object.keys(env).filter((k) => /^SWARM_BOARD_(DB|DATABASE_URL|STATE_DIR|ORGS_DIR)$|^FAKE_LOG$|ANTHROPIC/.test(k))).toEqual([]);
    // sb in the pane is the one that talks to the agent port, readable inside the sandbox
    const sbDir = env.PATH!.split(":")[0]!;
    expect(readFileSync(join(sbDir, "sb"), "utf8")).toContain("pane-sb.mjs");
    expect(s.settings().sandbox.filesystem.allowRead).toContain(real(join(sbDir, "..")));
  });

  it("moves Claude Code's temporary folder to one of the pane's own, with a short path", async () => {
    const s = await setup();
    await s.intake();

    await s.runner.tick();

    const tmp = s.claudeEnv().CLAUDE_CODE_TMPDIR!;
    expect(tmp.length).toBeLessThan(40);
    const { filesystem } = s.settings().sandbox;
    expect(filesystem.allowWrite).toEqual([tmp]);
    expect(filesystem.denyWrite).toContain(`/private/tmp/claude-${process.getuid!()}`);
  });

  it("keeps the guard in front of every tool, with the ledger named only where the pane cannot read", async () => {
    const s = await setup();
    await s.intake();

    await s.runner.tick();

    const command = s.settings().hooks.PreToolUse[0].hooks[0].command as string;
    expect(command).toMatch(/sb-guard\.ts'? claude$/);
    expect(command).not.toContain(s.w.dbPath);
    const vars = /^\. '?([^' ]+)'? &&/.exec(command)![1]!;
    expect(real(vars).startsWith(real(stateDir(s.w)))).toBe(true);
    expect(readFileSync(vars, "utf8")).toContain(s.w.dbPath);
  });

  it("tells the agent it is confined, and does not send it to a guide or commands it cannot use", async () => {
    const s = await setup({ agentGuide: "/guide/SKILL.md" });
    await s.intake();

    await s.runner.tick();

    const prompt = s.claudeArgs().at(-1)!;
    expect(prompt).toContain("confined");
    expect(prompt).toContain("sb submit EX-1");
    expect(prompt).not.toContain("/guide/SKILL.md");
    expect(prompt).not.toContain("sb rules search");
  });

  it("does not give a confined pane the person's signed-in browser", async () => {
    const s = await setup({ browser: { profile: "/somewhere/profile", session: "work" } });
    await s.intake();

    await s.runner.tick();

    expect(Object.keys(s.claudeEnv()).filter((k) => k.startsWith("AGENT_BROWSER_"))).toEqual([]);
    expect(s.claudeArgs().at(-1)!).not.toContain("agent-browser");
  });

  it("confines a task nobody is delegated to when Claude Code takes it", async () => {
    const s = await setup({ agents: ["claude-code"] });
    await s.intake("slack-intake", { delegate: undefined });

    await s.runner.tick();

    expect(confined(s.w)).toBe(true);
  });

  it("gives an undelegated intake task to Claude Code even when another agent is less busy", async () => {
    const s = await setup();
    const busy = await s.w.todo({ project: "legal-app", delegate: "claude-code" });
    await s.w.store.claimTask(busy.id, { agent: "claude-code" });
    await s.intake("slack-intake", { delegate: undefined });

    expect((await s.runner.tick()).started.map((x) => x.agent)).toEqual(["claude-code"]);

    expect(confined(s.w)).toBe(true);
  });

  it("does not start an undelegated intake task where Claude Code is not one of the agents", async () => {
    const s = await setup({ agents: ["codex"] });
    const t = await s.intake("slack-intake", { delegate: undefined });

    const report = await s.runner.tick();

    expect(report.started).toEqual([]);
    expect(report.skipped).toEqual([{ task: t.identifier, reason: "launch_failed" }]);
    expect(s.alerts.join("\n")).toMatch(/Claude Code/);
  });

  it("confines a bundle that carries the text of tasks an intake filed", async () => {
    const s = await setup();
    const bundle = await s.intake("triage");
    const member = await s.intake("slack-intake", { state: "Backlog" });
    await s.w.store.updateTask(member.id, { parentId: bundle.id }, { kind: "system", name: "triage" });

    await s.runner.tick();

    expect(confined(s.w)).toBe(true);
  });

  it("keeps what a later session would load read-only at any depth of the folder", async () => {
    const s = await setup();
    await s.intake();

    await s.runner.tick();

    expect(s.settings().permissions.deny).toEqual(
      expect.arrayContaining(["**/.claude/**", "**/.mcp.json", "**/.vscode/**", "**/.codex/**", "**/.grok/**", "**/.husky/**", "**/.githooks/**", "**/.envrc"].map((p) => `Edit(/${s.app}/${p})`)),
    );
  });

  it("removes the pane's files, with the ledger's address, once its tab is closed", async () => {
    const s = await setup();
    const t = await s.intake();
    await s.runner.tick();
    const tmp = s.claudeEnv().CLAUDE_CODE_TMPDIR!;
    const settingsFile = valuesOf(s.claudeArgs(), "--settings")[0]!;
    const hookVars = /^\. '?([^' ]+)'? &&/.exec(s.settings().hooks.PreToolUse[0].hooks[0].command)![1]!;
    const bin = s.claudeEnv().PATH!.split(":")[0]!;
    await s.runner.tick();
    expect([tmp, settingsFile, hookVars, bin].filter(existsSync)).toHaveLength(4); // still at work

    const task = (await s.w.store.getTask(t.id))!;
    await s.w.store.submitForReview(t.id, "claude-code", { note: "done" }, { runId: task.lease!.runId });
    await s.runner.tick();

    expect([tmp, settingsFile, hookVars, bin].filter(existsSync)).toEqual([]);
  });

  it.each([
    ["the setting is off", { sandbox: undefined }, "slack-intake", "claude-code"],
    ["intakeTasks is false", { sandbox: { intakeTasks: false } }, "slack-intake", "claude-code"],
    ["the person filed it", {}, null, "claude-code"],
    ["another job filed it", {}, "comment-orders", "claude-code"],
    ["it is delegated to another agent", {}, "slack-intake", "codex"],
  ])("starts the pane as before when %s", async (_, extra, actor, delegate) => {
    const s = await setup(extra as never);
    await s.intake(actor, { delegate });

    expect((await s.runner.tick()).started).toHaveLength(1);

    expect(confined(s.w)).toBe(false);
  });

  it("confines a worktree task in its worktree, with the repository's git folder read-only", async () => {
    const s = await setup({ projects: { "repo-app": { worktree: true } } });
    const repo = real(mkRepo(s.w, "repo-app"));
    await s.intake("slack-intake", { project: "repo-app" });

    expect((await s.runner.tick()).started).toHaveLength(1);

    expect(s.w.fakes.herdr().tabs.at(-1)!.cwd).toContain("repo-app.wt/ex-1");
    const { filesystem } = s.settings().sandbox;
    expect(filesystem.allowRead).toContain(`${repo}/.git`);
    expect(filesystem.denyWrite).toEqual(expect.arrayContaining([`${repo}/.git`, `${repo}.wt/ex-1/.git`]));
    expect(git(`${repo}.wt/ex-1`, "rev-parse", "--abbrev-ref", "HEAD")).toBe("wk/ex-1");
    expect(s.claudeArgs().at(-1)).toContain("cannot commit");
  });

  async function refused(s: Awaited<ReturnType<typeof setup>>, t: Task, because: RegExp) {
    const report = await s.runner.tick();
    expect(report.skipped).toEqual([{ task: t.identifier, reason: "launch_failed" }]);
    expect(s.alerts.join("\n")).toMatch(because);
    expect(s.w.fakes.herdr().tabs.filter((x) => x.label === t.identifier)).toEqual([]);
    expect((await s.w.store.getTask(t.id))!.state.name).toBe("Todo");
  }

  it.each([
    ["no agent port is set", { SWARM_BOARD_AGENT_PORT: "" }, /SWARM_BOARD_AGENT_PORT/],
    ["the agent port is the person's own", { SWARM_BOARD_AGENT_PORT: "4517" }, /SWARM_BOARD_AGENT_PORT/],
    ["nothing answers on the agent port", { SWARM_BOARD_AGENT_PORT: "1" }, /agent port/],
  ])("does not start the task at all when %s", async (_, env, because) => {
    const s = await setup({}, env as Record<string, string>);
    await refused(s, await s.intake(), because);
  });

  it("does not take another server on that port for the agent port", async () => {
    const s = await setup({}, { SWARM_BOARD_AGENT_PORT: await listen('{"ok":true}') });
    await refused(s, await s.intake(), /agent port/);
  });

  it.each(["localhost", "127.0.0.1", "*", "10.0.0.1", "api.localhost", "[::1]", "example.com:4517", "a.local"])("does not start the task when tools.json allows %s", async (domain) => {
    const s = await setup({ sandbox: { intakeTasks: true, allowedDomains: [domain] } });
    await refused(s, await s.intake(), /allowedDomains/);
  });

  it("does not start a task whose folder holds what the sandbox must keep closed", async () => {
    const s = await setup();
    const t = await s.intake();
    const runner = createRunner({
      store: s.w.store, org: "EX", stateDir: `${s.app}/state`, now: () => s.w.clock.now, platform: "darwin",
      env: { ...s.w.fakes.env, SWARM_BOARD_DB: s.w.dbPath, SWARM_BOARD_AGENT_PORT: s.port }, sandbox: { intakeTasks: true }, onAlert: (m) => s.alerts.push(m),
    });
    await refused({ ...s, runner }, t, /confine/);
  });

  it("does not start the task where the sandbox was never checked", async () => {
    const s = await setup({ platform: "linux" });
    await refused(s, await s.intake(), /macOS/);
  });
});
