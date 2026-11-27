// How each agent kind is started in a herdr pane (interactive, subscription login).
import { randomUUID } from "node:crypto";
import { shq } from "./exec.ts";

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
}

export interface Launch {
  /** Shell command line typed into the pane. */
  command: string;
  /** Session id we chose up front (null when the agent picks its own). */
  sessionId: string | null;
}

// `env -u ANTHROPIC_API_KEY`: the pane's shell may inherit a key from the herdr server even when ours has none.
export const NO_KEY = "env -u ANTHROPIC_API_KEY";

export const DEFAULT_AGENTS = ["claude-code", "codex", "grok"] as const;

export function launchFor(agent: string, input: LaunchInput): Launch {
  const prompt = shq(input.prompt);
  switch (agent) {
    case "claude-code": {
      const sessionId = randomUUID();
      const model = `${input.model ? ` --model ${shq(input.model)}` : ""}${input.effort ? ` --effort ${shq(input.effort)}` : ""}`;
      return {
        // No permission prompts: the guard hook (in the settings) allows every call it does not stop (packages/guard autonomy.ts).
        command: `${NO_KEY} claude --session-id ${sessionId}${model} --settings ${shq(input.claudeSettings)} -- ${prompt}`,
        sessionId,
      };
    }
    case "codex": {
      // -c values are TOML; a JSON string is a valid TOML basic string.
      const set = Object.entries(input.vars).map(([k, v]) => `-c ${shq(`shell_environment_policy.set.${k}=${JSON.stringify(v)}`)}`);
      return { command: [NO_KEY, "codex", ...set, "--", prompt].join(" "), sessionId: null };
    }
    case "grok": {
      const sessionId = randomUUID();
      return { command: `${NO_KEY} grok --session-id ${sessionId} -- ${prompt}`, sessionId };
    }
    default:
      throw new Error(`unknown agent profile: ${agent}`);
  }
}
