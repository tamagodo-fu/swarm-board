// The runner's start line, as it last saw it: `<stateDir>/queue/<org key>.json`, written on every tick.
// The server, Slack and the Chief of Staff read it to say whether a task the human moved on has started, or
// where it waits and why.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Task } from "@swarm-board/core";

/** Why a task that could start did not on the last tick (the runner's `skipped` reasons). */
export type WaitReason = "capacity" | "no_project_dir" | "model_limit" | "launch_failed" | "elsewhere";

export interface QueueRun {
  taskId: string;
  identifier: string;
  agent: string;
  /** The herdr tab the runner opened for the run (null when it does not know it). */
  tab: string | null;
  workspace: string | null;
}

export interface QueueWait {
  taskId: string;
  identifier: string;
  /** 1 = the next to start. */
  position: number;
  reason: WaitReason;
}

export interface StartQueue {
  org: string;
  /** When the runner wrote it. */
  at: string;
  maxConcurrent: number;
  /** tools.json `projectRoots`: where a task's project folder is looked for (to say why it is not found). */
  projectRoots?: readonly string[];
  /** Runs that take a slot (an agent waiting only on the human's answer does not). */
  running: QueueRun[];
  /** In the order the runner starts them. */
  waiting: QueueWait[];
}

export const queuePath = (stateDir: string, orgKey: string) => join(stateDir, "queue", `${orgKey}.json`);

export function writeStartQueue(stateDir: string, queue: StartQueue): void {
  const path = queuePath(stateDir, queue.org);
  mkdirSync(join(stateDir, "queue"), { recursive: true });
  // Readers never see a half-written file.
  writeFileSync(`${path}.tmp`, JSON.stringify(queue, null, 1));
  renameSync(`${path}.tmp`, path);
}

/** The last line the runner wrote, or null when it has not written one (or it cannot be read). */
export function readStartQueue(stateDir: string, orgKey: string): StartQueue | null {
  try {
    return JSON.parse(readFileSync(queuePath(stateDir, orgKey), "utf8")) as StartQueue;
  } catch {
    return null;
  }
}

export type StartStatus =
  | { kind: "started"; agent: string; tab: string | null; workspace: string | null }
  | { kind: "waiting"; position: number; reason: WaitReason; running: string[]; maxConcurrent: number; projectRoots?: readonly string[] }
  /** It can start, but the runner has not looked at it since it changed. */
  | { kind: "pending" }
  | { kind: "blocked"; by: string[] };

/** Whether the task started, or where it waits to. Null: it is not one that waits to start (Triage, In Review, Done, held by hand…). */
export function startStatus(task: Task, queue: StartQueue | null): StartStatus | null {
  if (task.lease) {
    const run = queue?.running.find((r) => r.taskId === task.id);
    const current = task.runs.find((r) => r.id === task.lease!.runId);
    return { kind: "started", agent: task.lease.agent, tab: run?.tab ?? null, workspace: run?.workspace ?? current?.herdrWorkspace ?? null };
  }
  const waits = task.state.name === "Todo" || (task.state.name === "In Progress" && !task.landing && !task.heldByHand);
  if (!waits) return null;
  if (task.blockedBy.length) return { kind: "blocked", by: task.blockedBy };
  if (!queue || queue.at < task.updatedAt) return { kind: "pending" };
  const w = queue.waiting.find((x) => x.taskId === task.id);
  if (!w) return { kind: "pending" };
  return { kind: "waiting", position: w.position, reason: w.reason, running: queue.running.map((r) => r.identifier), maxConcurrent: queue.maxConcurrent, projectRoots: queue.projectRoots };
}

const REASON: Record<Exclude<WaitReason, "capacity" | "no_project_dir" | "elsewhere">, string> = {
  model_limit: "使えるモデルが利用上限に達しています",
  launch_failed: "前回の起動に失敗しました。次の確認でやり直します",
};

/** One line for the human: 「起動しました(…)」 or 「起動待ち: N 番目(…)」. */
export function startLine(s: StartStatus): string {
  if (s.kind === "started") return `起動しました(herdr の tab${s.tab ? ` ${s.tab}` : ""} · ${s.agent})`;
  if (s.kind === "blocked") return `起動待ち: ${s.by.join(", ")} が終わるのを待っています`;
  if (s.kind === "pending") return "起動待ち: runner の次の確認(数十秒以内)で起動するか並ぶかが決まります";
  if (s.reason === "elsewhere") return "起動待ち: 担当名か project が別のマシンの runner に回っているので、そちらが起動します";
  const why =
    s.reason === "capacity"
      ? `同時 ${s.running.length} 本が動作中: ${s.running.join(", ")}`
      : s.reason === "no_project_dir"
        ? `プロジェクトのフォルダが ${s.projectRoots?.join(" and ") || "projectRoots のフォルダ"} に見つかりません`
        : REASON[s.reason];
  return `起動待ち: ${s.position} 番目(${why})`;
}
