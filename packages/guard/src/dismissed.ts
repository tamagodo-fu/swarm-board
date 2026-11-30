// Claude Code ends a PermissionRequest hook with SIGTERM when its dialog is settled without the hook (seen on
// 2.1.332): the person chose No or Esc (Claude Code goes on running), or the pane is closing (it exits within
// half a second). It kills the hook about a second later, so the answer has to be written before that.
import { execFileSync } from "node:child_process";
import type { Dismissal } from "./hook.ts";

/** Long enough for a closing Claude Code to be gone, short enough to leave time to write the ledger. */
const SETTLE_MS = 600;
const SHELL = /^-?(\S*\/)?(sh|bash|zsh|dash)(\s|$)/;

/** The first ancestor that is not a shell around the hook command: Claude Code itself. Null when unknown. */
function claudePid(): number | null {
  let pid = process.ppid;
  try {
    for (let depth = 0; depth < 4 && pid > 1; depth++) {
      const line = execFileSync("ps", ["-o", "ppid=,command=", "-p", String(pid)], { encoding: "utf8" }).trim();
      const [, parent, command] = /^(\d+)\s+(.*)$/.exec(line) ?? [];
      if (!command) return null;
      if (!SHELL.test(command)) return pid;
      pid = Number(parent);
    }
  } catch {
    // No `ps` to look with: whether the pane is closing stays unknown.
  }
  return null;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Takes over SIGTERM / SIGHUP: resolves with how the dialog ended instead of dying at once. */
export function watchDismissal(): Promise<Dismissal> {
  // Looked up now: by the time of the signal the shell between may be gone.
  const claude = claudePid();
  return new Promise((resolve) => {
    let signalled = false;
    for (const signal of ["SIGTERM", "SIGHUP"] as const) {
      process.on(signal, () => {
        if (signalled) return;
        signalled = true;
        // Unknown counts as refused: either way nothing runs.
        setTimeout(() => resolve(claude === null || alive(claude) ? "refused" : "closed"), SETTLE_MS);
      });
    }
  });
}
