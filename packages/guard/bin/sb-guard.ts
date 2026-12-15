#!/usr/bin/env node
// Hook entry for Claude Code / Codex / Grok / Cursor / Copilot: `sb-guard <claude|codex|grok|cursor|copilot>` reads the hook JSON on stdin.
// Env: SWARM_BOARD_DB (or SWARM_BOARD_DATABASE_URL), SWARM_BOARD_TASK, SWARM_BOARD_RUN, SWARM_BOARD_AGENT, HERDR_PANE_ID.
import { fromCopilot, toCopilot, unreadTool } from "../src/copilot.ts";
import { fromCursor, toCursor } from "../src/cursor.ts";
import { watchDismissal } from "../src/dismissed.ts";
import { boardAddress, installedFiles, openStoreFromEnv } from "../src/env.ts";
import { deny, handleHook, selfApprovalRefusal, type HookInput, type HookOutput } from "../src/hook.ts";

const AGENT_OF: Record<string, string> = { claude: "claude-code", codex: "codex", grok: "grok", cursor: "cursor", copilot: "copilot" };
/** The Copilot CLI runs the call when its hook times out (agents/copilot/hooks.json: 3600 s), so block before that. */
const COPILOT_HARD_MS = 3_550_000;

async function readStdin(): Promise<string> {
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

async function main(): Promise<number> {
  const dialect = process.argv[2] ?? "claude";
  const env = process.env;
  const taskId = env.SWARM_BOARD_TASK;
  const cursor = dialect === "cursor";
  const copilot = dialect === "copilot";
  if (copilot) {
    setTimeout(() => {
      process.stderr.write("sb-guard: out of the hook's time\n");
      process.exit(2);
    }, Number(env.SWARM_BOARD_GUARD_HARD_MS || COPILOT_HARD_MS)).unref();
  }
  const reply = (event: string, out: HookOutput) => {
    const answer = cursor ? toCursor(event, out) : dialect === "copilot" ? toCopilot(out) : out;
    if (answer) process.stdout.write(JSON.stringify(answer));
  };
  // Outside a swarm-board run there is nothing to guard: let the agent's own flow decide.
  if (!taskId && !env.SWARM_BOARD_AGENT) {
    reply("PreToolUse", null);
    return 0;
  }
  const raw: unknown = JSON.parse(await readStdin());
  const input = cursor ? fromCursor(raw) : copilot ? fromCopilot(raw as HookInput) : (raw as HookInput);
  // By the CLI's own name: the translated name of an MCP tool may have no hyphen.
  const unread = copilot && input.hook_event_name === "PreToolUse" ? unreadTool(raw as HookInput) : null;
  if (unread) {
    reply(input.hook_event_name, deny(input, unread));
    return 0;
  }
  const board = boardAddress(env);
  // Before the ledger is opened: the person may answer the pane's dialog while it opens.
  const dismissed = taskId && dialect === "claude" && input.hook_event_name === "PermissionRequest" ? watchDismissal() : undefined;
  if (!taskId) {
    // An agent's pane without a task: there is nothing to ask on, but it still may not take the person's place.
    const refused = input.hook_event_name === "PreToolUse" || input.hook_event_name === "PermissionRequest" ? selfApprovalRefusal(input, board, installedFiles(env)) : null;
    reply(input.hook_event_name, refused ? deny(input, refused.reason) : null);
    return 0;
  }
  const store = await openStoreFromEnv(env);
  try {
    const out = await handleHook(input, {
      store,
      dismissed,
      taskId,
      runId: env.SWARM_BOARD_RUN || null,
      pane: env.HERDR_PANE_ID || null,
      board,
      installed: installedFiles(env),
      agent: env.SWARM_BOARD_AGENT || AGENT_OF[dialect] || dialect,
      pollMs: Number(env.SWARM_BOARD_GUARD_POLL_MS || 1000),
      timeoutMs: Number(env.SWARM_BOARD_GUARD_TIMEOUT_MS || 3_500_000),
      renewMs: Number(env.SWARM_BOARD_GUARD_RENEW_MS || 120_000),
      stateDir: env.SWARM_BOARD_STATE_DIR || null,
      // Claude Code's own permissions decide what may run there; the others still ask before outside writes.
      autonomous: dialect === "claude",
      // Set by the runner from tools.json `slack.autoSend: true`; unset = Slack stops at a draft.
      slackAutoSend: env.SWARM_BOARD_SLACK_AUTO_SEND === "1",
      slackPrefix: env.SWARM_BOARD_SLACK_PREFIX || undefined,
    });
    reply(input.hook_event_name, out);
    return 0;
  } finally {
    await store.close();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`sb-guard: ${err instanceof Error ? err.message : String(err)}\n`);
    // Exit 2 = blocking error for PreToolUse in Claude Code / Codex / Cursor / Copilot: fail closed.
    process.exit(2);
  },
);
