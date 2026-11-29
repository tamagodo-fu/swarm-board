// The herdr tabs the runner opened, one file per run under <stateDir>/herdr-tabs/. Only these are ever
// closed: a tab the human opened is never in here, whatever its label.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Ask, Store, Task } from "@swarm-board/core";
import { listLateNotes } from "@swarm-board/guard";
import type { Herdr } from "./herdr.ts";

export interface OpenedTab {
  tab: string;
  taskId: string;
  runId: string;
}

const dirOf = (stateDir: string) => join(stateDir, "herdr-tabs");

export function rememberTab(stateDir: string, opened: OpenedTab): void {
  mkdirSync(dirOf(stateDir), { recursive: true });
  writeFileSync(join(dirOf(stateDir), `${opened.runId}.json`), JSON.stringify(opened));
}

export function forgetTab(stateDir: string, runId: string): void {
  rmSync(join(dirOf(stateDir), `${runId}.json`), { force: true });
}

function openedTabs(stateDir: string): OpenedTab[] {
  let files: string[];
  try {
    files = readdirSync(dirOf(stateDir)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  return files.map((f) => JSON.parse(readFileSync(join(dirOf(stateDir), f), "utf8")) as OpenedTab);
}

/** The tab the runner opened for the run, if it remembers one. */
export function tabOfRun(stateDir: string, runId: string): string | null {
  return openedTabs(stateDir).find((t) => t.runId === runId)?.tab ?? null;
}

/** The runner remembers an open tab of the task. */
export function hasTab(stateDir: string, taskId: string): boolean {
  return openedTabs(stateDir).some((t) => t.taskId === taskId);
}

/** The tab's run is over: it is not the task's current run any more (submitted, expired, stopped, given back,
 * or another run started), or the task is Done / Canceled. */
function runIsOver(task: Task, runId: string): boolean {
  if (task.state.type === "completed" || task.state.type === "canceled") return true;
  const run = task.runs.find((r) => r.id === runId);
  return !run || run.status !== "running" || task.lease?.runId !== runId;
}

/** The run's agent waits on the human: an ask of the run is open, or its answer is still to be typed into the pane. */
async function waitsOnHuman(store: Store, stateDir: string, openAsks: readonly Ask[], runId: string): Promise<boolean> {
  if (openAsks.some((a) => a.runId === runId)) return true;
  for (const note of listLateNotes(stateDir)) {
    if (note.runId === runId) return true;
    if (!note.runId && (await store.getAsk(note.askId))?.runId === runId) return true;
  }
  return false;
}

/** Closes one tab the runner opened and forgets it. A tab the human already closed counts as closed.
 * Any other failure alerts and keeps the record, so a later tick tries again. */
async function closeOpened(herdr: Herdr, stateDir: string, opened: OpenedTab, label: string, alert: (message: string) => void): Promise<boolean> {
  try {
    await herdr.closeTab(opened.tab);
  } catch (err) {
    if (!/tab_not_found/.test(String(err))) {
      alert(`${label}: could not close herdr tab ${opened.tab}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }
  forgetTab(stateDir, opened.runId);
  return true;
}

/** Before a task starts again: closes the tabs the runner opened for its earlier runs. */
export async function closeEarlierTabs(herdr: Herdr, stateDir: string, task: Task, alert: (message: string) => void): Promise<void> {
  for (const opened of openedTabs(stateDir)) {
    if (opened.taskId === task.id) await closeOpened(herdr, stateDir, opened, task.identifier, alert);
  }
}

/** Closes the runner's tabs whose run is over, in the org. Returns the tab ids closed. */
export async function closeFinishedTabs(
  store: Store,
  herdr: Herdr,
  stateDir: string,
  orgId: string,
  alert: (message: string) => void,
): Promise<string[]> {
  const closed: string[] = [];
  const openAsks = await store.listOpenAsks(orgId);
  for (const opened of openedTabs(stateDir)) {
    const task = await store.getTask(opened.taskId);
    if (!task || task.orgId !== orgId || !runIsOver(task, opened.runId)) continue;
    if (await waitsOnHuman(store, stateDir, openAsks, opened.runId)) continue;
    if (await closeOpened(herdr, stateDir, opened, task.identifier, alert)) closed.push(opened.tab);
  }
  return closed;
}
