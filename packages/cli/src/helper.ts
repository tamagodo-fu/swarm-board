// `sb helper`: a task's agent starts a helper session (Claude Code or Codex) beside itself, for research, a review
// or work in parallel. The helper opens in a pane split from the agent's own, so the runner closes it with the
// task's tab. It runs as the same run and under the same agent name, so the guard holds it as it holds the agent,
// the lease stays the agent's, and the person's messages still go to the agent's pane. A pane split from another
// does not get the tab's variables (herdr), so they are handed to it here, the secret ones through a file. They are
// taken from what the runner recorded for the run (writeRunVars), not from the caller's environment: a caller
// that set SWARM_BOARD_SLACK_AUTO_SEND or another SWARM_BOARD_DB would otherwise start a helper the guard holds less.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { SwarmBoardError } from "@swarm-board/core";
import { launchFor, paneCommand, readRunVars, sha256 } from "./launch.ts";

export const HELPER_KINDS = { claude: "claude-code", codex: "codex" } as const;
export type HelperKind = keyof typeof HELPER_KINDS;

/** Runs `herdr <args>` and returns its JSON reply. */
export type HerdrCall = (args: string[]) => Promise<{ result?: Record<string, unknown> }>;

export interface HelperInput {
  kind: HelperKind;
  /** What the helper is asked to do. */
  request: string;
  /** The task, for the helper's preamble (identifier). */
  task: string;
  env: Record<string, string | undefined>;
  stateDir: string;
  cwd: string;
  herdr: HerdrCall;
  /** Claude Code only. */
  model?: string;
  direction?: "right" | "down";
}

export interface HelperStarted {
  pane: string;
  kind: HelperKind;
}

/** The helper's first words: it helps, it does not take the task. */
export function helperPrompt(task: string, agent: string, request: string): string {
  return [
    `You are a helper of the ${agent} agent working on swarm-board task ${task}, started by it in the pane beside its own.`,
    "Do only what it asks below. Do not run sb claim, sb submit, sb ask or sb heartbeat: the task, its lease and the person are the main agent's.",
    "Do not send, post, publish, push or delete anything outside this machine: leave that to the main agent. End with a short report of what you found or changed; the main agent reads this pane.",
    "",
    "Request from the main agent:",
    request,
  ].join("\n");
}

export async function startHelper(input: HelperInput): Promise<HelperStarted> {
  const { env } = input;
  const taskId = env.SWARM_BOARD_TASK;
  const runId = env.SWARM_BOARD_RUN;
  const agent = env.SWARM_BOARD_AGENT;
  const pane = env.HERDR_PANE_ID;
  if (!taskId || !runId || !agent || !pane) {
    throw new SwarmBoardError("validation", "sb helper starts a helper beside a task's agent: run it in the agent's herdr pane (SWARM_BOARD_TASK, SWARM_BOARD_RUN, SWARM_BOARD_AGENT and HERDR_PANE_ID are needed)");
  }
  if (!input.request.trim()) throw new SwarmBoardError("validation", "say what the helper should do (--prompt TEXT, or - for stdin)");
  const claudeSettings = join(input.stateDir, "claude-settings.json");
  if (input.kind === "claude" && !existsSync(claudeSettings)) {
    throw new SwarmBoardError("validation", `no guard settings at ${claudeSettings}: the runner writes them when it starts an agent`);
  }

  const record = readRunVars(input.stateDir, runId);
  if (!record || record.open.SWARM_BOARD_TASK !== taskId || record.open.SWARM_BOARD_RUN !== runId || record.open.SWARM_BOARD_AGENT !== agent) {
    throw new SwarmBoardError("validation", `no record of what the runner gave run ${runId}: sb helper starts helpers only beside an agent the runner started`);
  }
  // The ledger this call checked the lease in is the one the runner gave the run.
  for (const k of ["SWARM_BOARD_DB", "SWARM_BOARD_PG_SCHEMA", "SWARM_BOARD_ONLY_ORG", "SWARM_BOARD_STATE_DIR"]) {
    if ((env[k] ?? "") !== (record.open[k] ?? "")) throw new SwarmBoardError("validation", `${k} is not what the runner gave this run`);
  }
  if (!!env.SWARM_BOARD_DATABASE_URL !== !!record.secrets?.SWARM_BOARD_DATABASE_URL) throw new SwarmBoardError("validation", "SWARM_BOARD_DATABASE_URL is not what the runner gave this run");
  const open = record.open;
  const secret: Record<string, string> = {};
  for (const [k, hash] of Object.entries(record.secrets ?? {})) {
    const v = env[k];
    if (v === undefined || sha256(v) !== hash) throw new SwarmBoardError("validation", `${k} is not what the runner gave this run`);
    secret[k] = v;
  }
  const launch = launchFor(HELPER_KINDS[input.kind], {
    prompt: helperPrompt(input.task, agent, input.request),
    claudeSettings,
    vars: open,
    model: input.kind === "claude" ? input.model : undefined,
  });

  const dir = join(input.stateDir, "launch");
  mkdirSync(dir, { recursive: true });
  const id = `${runId}.helper-${randomBytes(3).toString("hex")}`;
  const script = join(dir, `${id}.sh`);
  writeFileSync(script, `${launch.command}\n`, { mode: 0o700 });

  const envArgs = Object.entries(open).flatMap(([k, v]) => ["--env", `${k}=${v}`]);
  const split = await input.herdr(["pane", "split", pane, "--direction", input.direction ?? "right", "--cwd", input.cwd, "--no-focus", ...envArgs]);
  const made = (split.result?.pane as { pane_id?: string } | undefined)?.pane_id;
  if (!made) throw new SwarmBoardError("validation", "herdr did not say which pane it split off");
  await input.herdr(["pane", "run", made, paneCommand(script, secret, join(dir, `${id}.vars.sh`))]);
  return { pane: made, kind: input.kind };
}
