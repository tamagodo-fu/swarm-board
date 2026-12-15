// A Copilot pane is held only by the hook the person put in their own ~/.copilot/hooks/. The CLI runs a call whose
// hook times out, and settings can turn hooks off, so the runner starts one only when neither can happen.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface Hooks {
  hooks?: { PreToolUse?: Array<{ command?: string; timeoutSec?: number }> };
}
interface Settings {
  disableAllHooks?: boolean;
  disabledHooks?: unknown[];
}

/** agents/copilot/hooks.json: longer than the guard waits for the person. */
const MIN_TIMEOUT_SEC = 3600;

/** The CLI writes `//` comment lines into its JSON files. */
const readJsonc = (path: string): unknown => JSON.parse(readFileSync(path, "utf8").replace(/^\s*\/\/.*$/gm, ""));

/** Whether the person's Copilot hooks hold calls with the guard for as long as it waits. */
export function copilotHooked(home: string): boolean {
  const dir = join(home, ".copilot", "hooks");
  if (!existsSync(dir)) return false;
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .some((f) => {
      try {
        const { hooks } = readJsonc(join(dir, f)) as Hooks;
        return !!hooks?.PreToolUse?.some((h) => /sb-guard\.ts copilot\b/.test(h.command ?? "") && (h.timeoutSec ?? 0) >= MIN_TIMEOUT_SEC);
      } catch {
        // The CLI skips a file it cannot read, so it holds nothing.
        return false;
      }
    });
}

/** The folder and those above it, up to the repository's top (the folder alone outside one). */
function repoFolders(cwd: string): string[] {
  const up = [cwd];
  while (!existsSync(join(up.at(-1)!, ".git"))) {
    const parent = dirname(up.at(-1)!);
    if (parent === up.at(-1)) return [cwd];
    up.push(parent);
  }
  return up;
}

function turnsHooksOff(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    const settings = readJsonc(path) as Settings;
    return settings.disableAllHooks === true || !!settings.disabledHooks?.length;
  } catch {
    // What it says is not known: not started.
    return true;
  }
}

/** Why a Copilot pane in `cwd` would not be held by the guard, or null. */
export function copilotGuardProblem(home: string, cwd: string): string | null {
  if (!copilotHooked(home)) return `the guard hook with timeoutSec ${MIN_TIMEOUT_SEC} is not in ~/.copilot/hooks/`;
  const names = [".github/copilot/settings.json", ".github/copilot/settings.local.json", ".claude/settings.json", ".claude/settings.local.json"];
  const files = [join(home, ".copilot", "settings.json"), ...repoFolders(cwd).flatMap((dir) => names.map((n) => join(dir, n)))];
  const off = files.find(turnsHooksOff);
  return off ? `${off} turns hooks off or cannot be read` : null;
}
