#!/usr/bin/env node
// Hook of the secretary's chat in herdr: `sb-secretary-hook <user-prompt|stop>` reads Claude Code's hook JSON on stdin.
// Env (the secretary tab's): SWARM_BOARD_DB (or SWARM_BOARD_DATABASE_URL), SWARM_BOARD_ORG, SWARM_BOARD_STATE_DIR.
// A failure never blocks the chat: it is reported on stderr and the hook exits 0.
import { openStoreFromEnv } from "@swarm-board/guard";
import { onWindowPrompt, onWindowStop } from "../src/secretary-window.ts";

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
  const store = await openStoreFromEnv(env);
  try {
    if (process.argv[2] === "user-prompt") {
      const out = await onWindowPrompt(store, stateDir, org, { prompt: typeof input.prompt === "string" ? input.prompt : "" });
      if (out) process.stdout.write(JSON.stringify(out));
    } else if (process.argv[2] === "stop") {
      await onWindowStop(store, stateDir, org, { last_assistant_message: typeof input.last_assistant_message === "string" ? input.last_assistant_message : "" });
    }
  } finally {
    await store.close();
  }
}

main().catch((e: unknown) => {
  process.stderr.write(`sb-secretary-hook: ${e instanceof Error ? e.message : String(e)}\n`);
});
