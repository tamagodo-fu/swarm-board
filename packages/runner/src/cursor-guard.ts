// A Cursor pane is held only by the hook the person put in their own ~/.cursor/hooks.json. Without it the executor
// would send and publish unasked, so the runner does not start one.
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface Hooks {
  hooks?: { preToolUse?: Array<{ command?: string; failClosed?: boolean }> };
}

/** Whether the person's Cursor hooks hold calls with the guard, and block when it fails. */
export function cursorGuardInstalled(home: string): boolean {
  try {
    const { hooks } = JSON.parse(readFileSync(join(home, ".cursor", "hooks.json"), "utf8")) as Hooks;
    return !!hooks?.preToolUse?.some((h) => h.failClosed === true && /sb-guard\.ts cursor\b/.test(h.command ?? ""));
  } catch {
    // No file, or one that cannot be read: not installed.
    return false;
  }
}
