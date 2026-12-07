// One ledger, two machines (`runner.elsewhere` on the ledger's, `runner.only` on the other). herdr pane ids are per
// machine, so a run's pane may be typed into, sent keys or watched only by the machine whose runner started it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Task } from "@swarm-board/core";
import type { Env } from "./exec.ts";
import { runningPane } from "./chief-of-staff-route.ts";

export interface Machine {
  /** Delegates and projects another machine's runner starts. */
  elsewhere?: readonly string[];
  /** Set on that other machine: the only delegates and projects it starts. */
  only?: readonly string[];
}

export const ELSEWHERE_NOTICE =
  "この agent は別のマシンで動いているので、pane には届けていません。タスクの経緯には残っています。急ぐ時は、そのマシンの herdr の pane で直接伝えてください";

export function runsHere(task: Pick<Task, "delegate" | "project">, m: Machine): boolean {
  const names = [task.delegate, task.project].filter((n): n is string => !!n);
  return m.only ? names.some((n) => m.only!.includes(n)) : !names.some((n) => m.elsewhere?.includes(n));
}

/** The pane of the task's running agent on this machine: every way of typing into it asks here. */
export function paneHere(task: Task, m: Machine): string | null {
  return runsHere(task, m) ? runningPane(task) : null;
}

/** The org's `runner.elsewhere`, from its tools.json (none without SWARM_BOARD_ORGS_DIR or the file). */
export function elsewhereOf(env: Env, orgKey: string): string[] {
  if (!env.SWARM_BOARD_ORGS_DIR) return [];
  try {
    const cfg = JSON.parse(readFileSync(join(env.SWARM_BOARD_ORGS_DIR, orgKey.toLowerCase(), "tools.json"), "utf8")) as { runner?: { elsewhere?: string[] } };
    return cfg.runner?.elsewhere ?? [];
  } catch {
    return [];
  }
}
