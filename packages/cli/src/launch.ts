// How each agent kind is started in a herdr pane (interactive, subscription login), and how its variables reach
// the pane. Used by the runner for a task's agent, and by `sb helper` for a helper session beside it.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One shell word. */
export function shq(s: string): string {
  return /^[A-Za-z0-9_\-.,/:=@%+]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

export interface LaunchInput {
  prompt: string;
  /** Claude Code settings file holding the swarm-board hooks. */
  claudeSettings: string;
  /** Variables the pane has (SWARM_BOARD_*, PATH). Codex builds its shell's environment from its own
   * config, not the pane's, so they are handed to it again as `shell_environment_policy.set`. */
  vars: Record<string, string>;
  /** Claude Code only: `--model` (e.g. "sonnet"). Other agents pick their own. */
  model?: string;
  /** Claude Code only: `--effort` (low / medium / high / xhigh). */
  effort?: string | null;
  /** The id of an earlier session to open again (`prompt` is then only what happened since). */
  resume?: string;
}

export interface Launch {
  /** Shell command line typed into the pane. */
  command: string;
  /** Session id we chose up front (null when the agent picks its own). */
  sessionId: string | null;
}

// `env -u ANTHROPIC_API_KEY`: the pane's shell may inherit a key from the herdr server even when ours has none.
export const NO_KEY = "env -u ANTHROPIC_API_KEY";

// An old, large session otherwise opens with a "resume from summary?" dialog, and nobody sits at the pane.
export const NO_RESUME_DIALOG = "CLAUDE_CODE_RESUME_TOKEN_THRESHOLD=1000000000";

/** Runs `resume`; when it fails right away (the session cannot be opened), leaves `marker` and runs `fresh`.
 * A later failure is the agent's own end, not a failed resume. */
export function resumeOrFresh(resume: string, fresh: string, marker: string): string {
  return `t=$(date +%s)\n${resume} || if [ $(($(date +%s) - t)) -lt 20 ]; then : > ${shq(marker)}; ${fresh}; fi`;
}

export const DEFAULT_AGENTS = ["claude-code", "codex", "grok"] as const;

/** Executors that run in the Cursor CLI, and the model each one is. The cursor-* ones are not in DEFAULT_AGENTS:
 * they get only the tasks delegated to them by name. */
export const CURSOR_MODELS: Record<string, string> = { grok: "grok-4.7-high", "cursor-carbon": "gemini-4-carbon-high", "cursor-neon": "gemini-4-neon-high" };

/** Executors that run in the Copilot CLI, and the model each one is. Not in DEFAULT_AGENTS, like the Cursor ones. */
export const COPILOT_MODELS: Record<string, string> = { "copilot-carbon": "gemini-4-carbon", "copilot-neon": "gemini-4-neon" };

// What would put the pane on another account, another provider, another settings folder (and so without the guard's
// hook), or let every tool run.
const COPILOT_UNSET = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN", "COPILOT_HOME", "COPILOT_ALLOW_ALL", "COPILOT_PROVIDER_BASE_URL"]
  .map((name) => `-u ${name}`)
  .join(" ");

export function launchFor(agent: string, input: LaunchInput): Launch {
  const prompt = shq(input.prompt);
  switch (agent) {
    case "claude-code": {
      const sessionId = input.resume ?? randomUUID();
      const env = input.resume ? `${NO_KEY} ${NO_RESUME_DIALOG}` : NO_KEY;
      const session = input.resume ? `--resume ${shq(sessionId)}` : `--session-id ${sessionId}`;
      const model = `${input.model ? ` --model ${shq(input.model)}` : ""}${input.effort ? ` --effort ${shq(input.effort)}` : ""}`;
      return {
        // No permission prompts: the guard hook (in the settings) allows every call it does not stop (packages/guard autonomy.ts).
        command: `${env} claude ${session}${model} --settings ${shq(input.claudeSettings)} -- ${prompt}`,
        sessionId,
      };
    }
    case "codex": {
      // -c values are TOML; a JSON string is a valid TOML basic string.
      const set = Object.entries(input.vars).map(([k, v]) => `-c ${shq(`shell_environment_policy.set.${k}=${JSON.stringify(v)}`)}`);
      if (input.resume) return { command: [NO_KEY, "codex", "resume", ...set, "--", shq(input.resume), prompt].join(" "), sessionId: input.resume };
      return { command: [NO_KEY, "codex", ...set, "--", prompt].join(" "), sessionId: null };
    }
    case "grok":
    case "cursor-carbon":
    case "cursor-neon":
      // No --force: Cursor's own permissions still decide what runs, beside the guard hook.
      return { command: `${NO_KEY} -u CURSOR_API_KEY cursor-agent --model ${CURSOR_MODELS[agent]} -- ${prompt}`, sessionId: null };
    case "copilot-carbon":
    case "copilot-neon":
      // No --allow-all: Copilot's own permissions still decide what runs. --no-auto-update keeps the installed
      // version, whose hooks were checked. Questions go to the board (`sb ask`), not to the pane.
      return { command: `${NO_KEY} ${COPILOT_UNSET} copilot --model ${COPILOT_MODELS[agent]} --no-ask-user --no-auto-update -i ${prompt}`, sessionId: null };
    default:
      throw new Error(`unknown agent profile: ${agent}`);
  }
}

// A database URL holds a password, and `ps` shows every argument: it must not go to `herdr tab create --env`
// or `codex -c`. Instead the pane reads it from a file only the person can read, then deletes the file, so it is
// in the environment of the pane's shell and of what the shell starts (Codex hands that on to its own commands:
// its shell_environment_policy inherits everything unless the person narrowed it).

const isSecret = (name: string, value: string) => name === "SWARM_BOARD_DATABASE_URL" || /^postgres(ql)?:\/\//.test(value);

/** The variables that may be arguments (`open`), and those that must not (`secret`). */
export function splitSecrets(vars: Record<string, string>): { open: Record<string, string>; secret: Record<string, string> } {
  const entries = Object.entries(vars);
  return {
    open: Object.fromEntries(entries.filter(([k, v]) => !isSecret(k, v))),
    secret: Object.fromEntries(entries.filter(([k, v]) => isSecret(k, v))),
  };
}

/** What to type into the pane to run `script` with `secret` in the environment. `file` holds them until the pane reads it. */
export function paneCommand(script: string, secret: Record<string, string>, file: string): string {
  const run = `sh '${script}'`;
  const lines = Object.entries(secret).map(([k, v]) => `export ${k}=${shq(v)}`);
  if (!lines.length) return run;
  rmSync(file, { force: true });
  writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600, flag: "wx" });
  return `. '${file}' && rm -f '${file}' && ${run}`;
}

// ---- the record of what a run's pane was given, for `sb helper` (which must not take it from its caller) ----
export interface RunVars {
  /** The variables the pane got as arguments. */
  open: Record<string, string>;
  /** The secret ones, as sha256 of their values: the helper takes them from its pane only when they match. */
  secrets: Record<string, string>;
}
export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const runVarsPath = (stateDir: string, runId: string) => join(stateDir, "launch", `${runId}.vars.json`);

export function writeRunVars(stateDir: string, runId: string, open: Record<string, string>, secret: Record<string, string>): void {
  mkdirSync(join(stateDir, "launch"), { recursive: true });
  const secrets = Object.fromEntries(Object.entries(secret).map(([k, v]) => [k, sha256(v)]));
  writeFileSync(runVarsPath(stateDir, runId), JSON.stringify({ open, secrets } satisfies RunVars), { mode: 0o600 });
}

export function readRunVars(stateDir: string, runId: string): RunVars | null {
  if (!/^[\w-]+$/.test(runId)) return null;
  try {
    return JSON.parse(readFileSync(runVarsPath(stateDir, runId), "utf8")) as RunVars;
  } catch {
    return null;
  }
}
