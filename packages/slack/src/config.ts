// The bot's settings come from the environment only. Tokens are never stored in the repository.
import { homedir } from "node:os";
import { join } from "node:path";

export interface SlackConfig {
  /** App-level token for Socket Mode (xapp-). */
  appToken: string;
  /** Bot token (xoxb-). */
  botToken: string;
  /** The only Slack user who may act (U… / W…). */
  user: string;
  /** Org key. */
  org: string;
  stateDir: string;
  webUrl: string;
  /** How often the ledger's seq is checked, ms. */
  intervalMs: number;
}

const REQUIRED: Array<[string, RegExp, string]> = [
  ["SLACK_APP_TOKEN", /^xapp-/, "an app-level token (xapp-…)"],
  ["SLACK_BOT_TOKEN", /^xoxb-/, "a bot token (xoxb-…)"],
  ["SWARM_BOARD_SLACK_USER", /^[UW][A-Z0-9]+$/, "a Slack user ID (U…)"],
  ["SWARM_BOARD_SLACK_ORG", /\S/, "the key of the org whose Inbox the bot shows"],
];

/** The environment the bot opens the board with: its own org only, so that nothing of another org can reach this org's Slack. */
export const boardOf = (env: NodeJS.ProcessEnv, org: string): NodeJS.ProcessEnv => ({ ...env, SWARM_BOARD_ONLY_ORG: org });

export function readConfig(env: NodeJS.ProcessEnv): SlackConfig {
  const problems = REQUIRED.filter(([name, re]) => !re.test(env[name] ?? "")).map(([name, , what]) => `${name} must be ${what}`);
  if (problems.length) throw new Error(`sb-slack refuses to start: ${problems.join("; ")}`);
  return {
    appToken: env.SLACK_APP_TOKEN!,
    botToken: env.SLACK_BOT_TOKEN!,
    user: env.SWARM_BOARD_SLACK_USER!,
    org: env.SWARM_BOARD_SLACK_ORG!,
    stateDir: env.SWARM_BOARD_STATE_DIR || join(env.HOME || homedir(), ".local/state/swarm-board"),
    webUrl: (env.SWARM_BOARD_WEB_URL || `http://127.0.0.1:${env.SWARM_BOARD_PORT || 4517}`).replace(/\/$/, ""),
    intervalMs: Number(env.SWARM_BOARD_SLACK_INTERVAL_MS || 3000),
  };
}
