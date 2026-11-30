// The Claude Code settings file passed with `--settings`: swarm-board's hooks, nothing else.
// It is per-process (no change to ~/.claude).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { GUARD_BIN } from "@swarm-board/guard";
import { shq } from "./exec.ts";

/** Seconds Claude Code lets the guard wait for the human (the guard gives up a little earlier). */
export const ASK_HOOK_TIMEOUT_S = 3600;

/** `before`: shell run ahead of the guard (a confined pane's guard reads where the ledger is from a file). */
export function claudeHookSettings(nodeBin = process.execPath, before = "") {
  const guard = (timeout: number) => [{ type: "command", command: `${before}${shq(nodeBin)} ${shq(GUARD_BIN)} claude`, timeout }];
  return {
    hooks: {
      PreToolUse: [{ matcher: "*", hooks: guard(ASK_HOOK_TIMEOUT_S) }],
      PermissionRequest: [{ matcher: "*", hooks: guard(ASK_HOOK_TIMEOUT_S) }],
      PostToolUse: [{ matcher: "*", hooks: guard(15) }],
      // A call allowed in the pane's dialog may then fail: its request still has to leave the board.
      PostToolUseFailure: [{ matcher: "*", hooks: guard(15) }],
    },
  };
}

export function writeClaudeSettings(path: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(claudeHookSettings(), null, 2));
  return path;
}
