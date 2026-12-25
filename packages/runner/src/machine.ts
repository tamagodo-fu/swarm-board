// One ledger, two machines (`runner.elsewhere` on the ledger's, `runner.only` on the other). herdr pane ids are per
// machine, so a run's pane may be typed into, sent keys or watched only by the machine whose runner started it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ledgerOf } from "@swarm-board/cli";
import type { Task } from "@swarm-board/core";
import type { Env } from "./exec.ts";
import { runningPane } from "./chief-of-staff-route.ts";

export interface Machine {
  /** Delegates and projects another machine's runner starts. */
  elsewhere?: readonly string[];
  /** Set on that other machine: the only delegates and projects it starts. */
  only?: readonly string[];
}

const ELSEWHERE_NOTICE =
  "この agent は別のマシンで動いているので、pane には届けていません。タスクの経緯には残っています。急ぐ時は、そのマシンの herdr の pane で直接伝えてください";

/** For an org whose ledger is on the other machine: the runner there takes what is written in it to the pane. */
const PASSED_ON = {
  say: "この agent は別のマシンで動いています。そのマシンの runner が、まもなく pane に届けます",
  stop: "止めました。この agent は別のマシンで動いているので、そのマシンの runner が、まもなく tab を閉じます",
};

/** What the person is told of words or a stop for a task that runs on another machine. */
export function elsewhereNotice(env: Env, task: Pick<Task, "identifier">, kind: "say" | "stop"): string {
  return ledgerOf(env, orgKeyOf(task))?.kind === "ssh" ? PASSED_ON[kind] : ELSEWHERE_NOTICE;
}

const orgKeyOf = (task: Pick<Task, "identifier">) => task.identifier.slice(0, task.identifier.lastIndexOf("-"));

export function runsHere(task: Pick<Task, "delegate" | "project">, m: Machine): boolean {
  const names = [task.delegate, task.project].filter((n): n is string => !!n);
  return m.only ? names.some((n) => m.only!.includes(n)) : !names.some((n) => m.elsewhere?.includes(n));
}

/** The pane of the task's running agent on this machine: every way of typing into it asks here. */
export function paneHere(task: Task, m: Machine): string | null {
  return runsHere(task, m) ? runningPane(task) : null;
}

/** What this machine runs of the task's org, from the org's tools.json. An org whose ledger is on another machine is run
 * over there: here, only what `runner.only` names. */
export function machineOf(env: Env, task: Pick<Task, "identifier">): Machine {
  const key = orgKeyOf(task);
  const { elsewhere, only } = runnerConfig(env, key);
  return { elsewhere, ...(ledgerOf(env, key)?.kind === "ssh" ? { only: only ?? [] } : {}) };
}

function runnerConfig(env: Env, orgKey: string): Machine {
  if (!env.SWARM_BOARD_ORGS_DIR) return {};
  try {
    return (JSON.parse(readFileSync(join(env.SWARM_BOARD_ORGS_DIR, orgKey.toLowerCase(), "tools.json"), "utf8")) as { runner?: Machine }).runner ?? {};
  } catch {
    return {};
  }
}
