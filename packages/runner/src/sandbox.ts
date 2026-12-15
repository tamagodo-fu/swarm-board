// The confined Claude Code pane (tools.json `sandbox.intakeTasks`), for tasks an intake filed: they carry text
// other people wrote (mail, Slack…). Claude Code's sandbox covers shell commands only, so the pane also drops the
// person's settings (hooks and plugins with them), every MCP server and the web tools, and keeps its file tools
// to the working folder. Its `sb` talks to the server's agent port with the run's token. Checked on macOS with
// Claude Code 2.1.332; anything it cannot set up stops the start (never an unconfined pane instead).
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Store, Task } from "@swarm-board/core";
import { chatFilesDir, ledgerFromEnv, NO_RESUME_DIALOG, resumeOrFresh } from "@swarm-board/cli";
import { issueAgentToken } from "./agent-token.ts";
import { run, shq, type Env } from "./exec.ts";
import { claudeHookSettings } from "./hooks-settings.ts";
import { INTAKE_ACTOR } from "./ledger-cases.ts";
import type { OrgConfig } from "./org-config.ts";
import { hasTab } from "./tabs.ts";

export type SandboxConfig = NonNullable<OrgConfig["sandbox"]>;

const INSTALL = fileURLToPath(new URL("../../..", import.meta.url));
const CLIENT = fileURLToPath(new URL("./pane-sb.mjs", import.meta.url));
/** What the pane may use. Nothing that reaches out or starts another agent: those run outside the sandbox. */
const TOOLS = "Bash,Read,Edit,Write,Glob,Grep,AskUserQuestion";
/** In the working folder, what a later, unconfined program or agent would run or follow on its own. Claude Code
 * applies these Edit rules to shell commands too (checked with the real one). */
const PROTECTED = [
  ".git", "**/.git", "**/.git/**",
  ...[".claude/**", ".codex/**", ".grok/**", ".cursor/**", ".copilot/**", ".github/copilot/**", ".github/hooks/**", ".vscode/**", ".husky/**", ".githooks/**", ".mcp.json", ".envrc"].flatMap((p) => [p, `**/${p}`]),
  "**/CLAUDE.md", "**/CLAUDE.local.md", "**/AGENTS.md",
];
/** A host name with a real top-level domain: no IP address, no loopback name, no port, no bare `*`. */
const DOMAIN = /^(\*\.)?([a-z0-9-]+\.)+[a-z]{2,}$/i;

/** The task carries text an intake took in: an intake filed it, or a task under it (a bundle copies the titles
 * and sources of its members). */
export async function fromIntake(store: Store, task: Task): Promise<boolean> {
  const under = (await store.listTasks(task.orgId, { includeCanceled: true })).filter((t) => t.parentId === task.id);
  for (const t of [task, ...under]) {
    const created = (await store.listEvents(t.id)).find((e) => e.type === "created");
    if (created?.actor.kind === "system" && INTAKE_ACTOR.test(created.actor.name)) return true;
  }
  return false;
}

// What each confined launch made, one file per run, so that it goes when the task's tab does.
const recordsOf = (stateDir: string) => join(stateDir, "confined");

/** Removes the files of confined panes that are closed: one holds where the ledger is. */
export function removeClosedPanes(stateDir: string): void {
  let files: string[];
  try {
    files = readdirSync(recordsOf(stateDir)).filter((f) => f.endsWith(".json"));
  } catch {
    return;
  }
  for (const file of files) {
    const record = join(recordsOf(stateDir), file);
    const made = JSON.parse(readFileSync(record, "utf8")) as { taskId: string; paths: string[] };
    if (hasTab(stateDir, made.taskId)) continue;
    for (const path of [...made.paths, record]) rmSync(path, { recursive: true, force: true });
  }
}

/** The real path, also of something not there yet. */
function real(path: string): string {
  const full = resolve(path);
  return existsSync(full) ? realpathSync(full) : join(real(dirname(full)), basename(full));
}
const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}${sep}`);

async function agentPort(env: Env): Promise<number> {
  const port = Number(env.SWARM_BOARD_AGENT_PORT || 0);
  if (!port || port === Number(env.SWARM_BOARD_PORT || 4517)) {
    throw new Error("set SWARM_BOARD_AGENT_PORT (for the server and the runner) to a port other than SWARM_BOARD_PORT");
  }
  const answer = await fetch(`http://127.0.0.1:${port}/agent/health`, { signal: AbortSignal.timeout(3000) })
    .then((r) => r.json() as Promise<{ swarmBoardAgent?: boolean }>)
    .catch(() => null);
  if (answer?.swarmBoardAgent !== true) throw new Error(`the server's agent port ${port} does not answer: start the server with SWARM_BOARD_AGENT_PORT=${port}`);
  return port;
}

export interface ConfinedInput {
  env: Env;
  config: SandboxConfig;
  stateDir: string;
  orgsDir?: string;
  platform: string;
  /** The pane's folder. */
  cwd: string;
  taskId: string;
  runId: string;
  /** The variables an ordinary pane of this run gets. The guard keeps getting them; the pane does not. */
  vars: Record<string, string>;
  prompt: string;
  model?: string;
  effort?: string | null;
  /** An earlier session to open again first, with what happened since; `prompt` is for when it cannot be. */
  resume?: { sessionId: string; prompt: string; marker: string };
}

/** Writes the pane's settings and its `sb`, and returns the command line (a launch like `launchFor`). */
export async function confinedLaunch(i: ConfinedInput): Promise<{ command: string; sessionId: string; freshSessionId?: string }> {
  if (i.platform !== "darwin") throw new Error("the confined pane was checked on macOS only");
  const domains = i.config.allowedDomains ?? [];
  const bad = domains.filter((d) => !DOMAIN.test(d) || /\.(localhost|local)$/i.test(d));
  if (bad.length) throw new Error(`sandbox.allowedDomains takes host names only (no addresses, ports or local names): ${bad.join(", ")}`);
  const port = await agentPort(i.env);

  const home = real(i.env.HOME ?? "/");
  const cwd = real(i.cwd);
  const ledger = ledgerFromEnv(i.env);
  const db = ledger.kind === "sqlite" ? ["", "-wal", "-shm", "-journal"].map((s) => `${real(ledger.path)}${s}`) : [];
  const orgs = [i.orgsDir, i.env.SWARM_BOARD_ORGS_DIR].flatMap((d) => (d ? [real(d)] : []));
  const stateDir = real(i.stateDir);
  const closed = [...new Set([stateDir, real(chatFilesDir(i.stateDir)), real(INSTALL), ...orgs, ...db])];
  const overlap = [...closed, join(home, ".claude")].find((p) => within(cwd, p) || within(p, cwd));
  if (overlap || within(home, cwd)) throw new Error(`cannot confine a pane in ${cwd}: it would open ${overlap ?? home}`);

  // A worktree keeps its git data in the main checkout: readable (git log, diff), never writable.
  const common = await run("git", ["-C", cwd, "-c", "core.fsmonitor=false", "rev-parse", "--path-format=absolute", "--git-common-dir"], i.env)
    .then((out) => real(out.trim()), () => null);
  const gitDirs = [join(cwd, ".git"), ...(common ? [common] : [])];

  // The pane's own folder, beside the state folder (which it cannot read): its sb.
  const paneDir = join(`${stateDir}-sandbox`, i.runId);
  const bin = join(paneDir, "bin");
  mkdirSync(bin, { recursive: true });
  // Its temporary files. The path must be short: with a long one Claude Code goes back to the shared folder.
  const tmp = realpathSync(mkdtempSync("/tmp/sb-pane-"));
  const hookVars = join(stateDir, "launch", `${i.runId}.hook.sh`);
  const settingsFile = join(stateDir, "launch", `${i.runId}.settings.json`);
  mkdirSync(recordsOf(stateDir), { recursive: true });
  writeFileSync(join(recordsOf(stateDir), `${i.runId}.json`), JSON.stringify({ taskId: i.taskId, paths: [hookVars, settingsFile, paneDir, tmp] }));
  const client = join(paneDir, "pane-sb.mjs");
  copyFileSync(CLIENT, client);
  const node = real(process.execPath);
  for (const name of ["sb", "swarm-board"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\nexec ${shq(node)} ${shq(client)} "$@"\n`);
    chmodSync(join(bin, name), 0o755);
  }

  // Where the guard (a hook, outside the sandbox) finds the ledger. A file, so no password shows in `ps`.
  mkdirSync(join(stateDir, "launch"), { recursive: true });
  const { PATH: _, ...vars } = i.vars;
  const kept = { ...vars, ...Object.fromEntries(["SWARM_BOARD_ORGS_DIR", "SWARM_BOARD_PORT"].flatMap((k) => (i.env[k] ? [[k, i.env[k]!]] : []))) };
  writeFileSync(hookVars, Object.entries(kept).map(([k, v]) => `export ${k}=${shq(v)}\n`).join(""), { mode: 0o600 });

  // Claude Code's own temporary folder is shared by all the person's sessions unless moved (CLAUDE_CODE_TMPDIR).
  const uid = process.getuid!();
  const shared = [`/private/tmp/claude-${uid}`, `/tmp/claude-${uid}`];
  /** `//abs/path` is an absolute path in a permission rule. */
  const rules = (tool: string, path: string) => [`${tool}(/${path})`, `${tool}(/${path}/**)`];
  const settings = {
    ...claudeHookSettings(process.execPath, `. ${shq(hookVars)} && `),
    autoMemoryEnabled: false,
    permissions: {
      deny: [
        ...["Read", "Edit"].flatMap((tool) => [`${tool}(~/.claude/**)`, `${tool}(~/.claude.json)`, ...closed.flatMap((p) => rules(tool, p))]),
        ...PROTECTED.map((p) => `Edit(/${cwd}/${p})`),
      ],
    },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      filesystem: {
        denyRead: [home, "/Users", "/private/tmp", "/private/var/folders", "/Volumes", ...closed],
        allowRead: [cwd, paneDir, tmp, node, ...(common && !closed.some((p) => within(common, p)) ? [common] : [])],
        allowWrite: [tmp],
        denyWrite: [...shared, ...closed, bin, client, ...gitDirs],
      },
      network: { allowedDomains: [`127.0.0.1:${port}`, ...domains], strictAllowlist: true },
    },
  };
  writeFileSync(settingsFile, JSON.stringify(settings, null, 2), { mode: 0o600 });

  const token = issueAgentToken(i.stateDir, { taskId: i.taskId, runId: i.runId, agent: "claude-code" });
  const set = (k: string, v: string) => `${k}=${shq(v)}`;
  const sessionId = randomUUID();
  // `env -i`: the person's shell may hold tokens, and the sandbox hides no variable.
  const claude = (session: string, prompt: string, extra: string[] = []) => [
    "env -i",
    'HOME="$HOME" USER="$USER" LOGNAME="$USER" SHELL="$SHELL" TERM="${TERM:-xterm-256color}" LANG="${LANG:-en_US.UTF-8}" HERDR_PANE_ID="${HERDR_PANE_ID-}"',
    `PATH=${shq(bin)}:"$PATH"`,
    set("TMPDIR", tmp),
    set("CLAUDE_CODE_TMPDIR", tmp),
    set("TMPPREFIX", join(tmp, "zsh")),
    set("GIT_CONFIG_GLOBAL", "/dev/null"),
    ...["SWARM_BOARD_TASK", "SWARM_BOARD_RUN", "SWARM_BOARD_AGENT", "SWARM_BOARD_ORG"].map((k) => set(k, i.vars[k]!)),
    set("SWARM_BOARD_AGENT_URL", `http://127.0.0.1:${port}`),
    set("SWARM_BOARD_AGENT_TOKEN", token),
    ...extra,
    // --restricted: no user / project / local settings, and the file tools stay in the working folder.
    `claude --restricted --tools ${shq(TOOLS)} --strict-mcp-config --permission-mode auto ${session}`,
    ...(i.model ? [`--model ${shq(i.model)}`] : []),
    ...(i.effort ? [`--effort ${shq(i.effort)}`] : []),
    `--settings ${shq(settingsFile)} -- ${shq(prompt)}`,
  ].join(" ");
  const fresh = claude(`--session-id ${sessionId}`, i.prompt);
  if (!i.resume) return { command: fresh, sessionId };
  const resumed = claude(`--resume ${shq(i.resume.sessionId)}`, i.resume.prompt, [NO_RESUME_DIALOG]);
  return { command: resumeOrFresh(resumed, fresh, i.resume.marker), sessionId: i.resume.sessionId, freshSessionId: sessionId };
}
