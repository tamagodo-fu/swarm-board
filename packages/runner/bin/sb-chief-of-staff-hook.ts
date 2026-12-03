#!/usr/bin/env node
// Hook of the Chief of Staff's chat in herdr: `sb-chief-of-staff-hook <user-prompt|stop|tool|permission|session-start|session-end>`
// reads Claude Code's hook JSON on stdin.
// Env (the Chief of Staff tab's): SWARM_BOARD_DB (or SWARM_BOARD_DATABASE_URL), SWARM_BOARD_ORG, SWARM_BOARD_STATE_DIR.
// A failure never blocks the chat: it is reported on stderr and the hook exits 0.
import { openStoreFromEnv } from "@swarm-board/guard";
import { onWindowPermission, onWindowPrompt, onWindowSession, onWindowStop, onWindowTool } from "../src/chief-of-staff-window.ts";

async function readStdin(): Promise<string> {
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

async function main(): Promise<void> {
  const env = process.env;
  const org = env.SWARM_BOARD_ORG;
  const stateDir = env.SWARM_BOARD_STATE_DIR;
  if (!org || !stateDir) return;
  const input = JSON.parse((await readStdin()) || "{}") as Record<string, unknown>;
  const str = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  const print = (out: object | null) => out && process.stdout.write(JSON.stringify(out));
  const event = process.argv[2];
  // These need no ledger.
  if (event === "tool") return void print(onWindowTool(stateDir, org, input));
  if (event === "permission") return void print(onWindowPermission(stateDir, org));
  if (event === "session-start" || event === "session-end") {
    return onWindowSession(stateDir, org, event === "session-start" ? "start" : "end", { session_id: str("session_id"), reason: str("reason") });
  }
  const store = await openStoreFromEnv(env);
  try {
    if (event === "user-prompt") print(await onWindowPrompt(store, stateDir, org, { prompt: str("prompt") }));
    else if (event === "stop") await onWindowStop(store, stateDir, org, { last_assistant_message: str("last_assistant_message") });
  } finally {
    await store.close();
  }
}

main().catch((e: unknown) => {
  process.stderr.write(`sb-chief-of-staff-hook: ${e instanceof Error ? e.message : String(e)}\n`);
});
