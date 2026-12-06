// A run that ends without `sb submit` (stopped, expired, given back) still leaves its final output on the task,
// as the agent's comment, so the next agent can take over. The final output is the last thing the agent said in
// its Claude Code session (~/.claude/projects/<dir>/<session id>.jsonl). A submitted run is recorded by `sb submit`.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { runOfComment, runOutputComment, shortRun, type RunEnd } from "@swarm-board/cli";
import type { Run, Store, TaskEvent } from "@swarm-board/core";
import { newestTranscriptLines } from "./transcript-lines.ts";

/** Only runs that ended this recently are looked at (older ones were recorded, or never will be). */
const WINDOW_MS = 24 * 3600_000;

/** The runner names sessions with a UUID (profiles.ts); anything else is not read. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function transcriptPath(projectsDir: string, sessionId: string): string | null {
  if (!SESSION_ID.test(sessionId) || !existsSync(projectsDir)) return null;
  for (const d of readdirSync(projectsDir)) {
    const p = join(projectsDir, d, `${sessionId}.jsonl`);
    if (existsSync(p)) return p;
  }
  return null;
}

/** The text of the agent's last message that has any (tool calls and thinking are skipped). */
export function lastAgentText(projectsDir: string, sessionId: string | null, since?: string): string | null {
  const path = sessionId && transcriptPath(projectsDir, sessionId);
  if (!path) return null;
  for (const line of newestTranscriptLines(path)) {
    let entry: { type?: string; timestamp?: string; isApiErrorMessage?: boolean; message?: { content?: unknown } };
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // a line being written, or not JSON
    }
    // A resumed session also holds the earlier runs' words: those are not this run's.
    if (since && entry.timestamp && Date.parse(entry.timestamp) < Date.parse(since)) return null;
    if (entry.type !== "assistant" || entry.isApiErrorMessage || !Array.isArray(entry.message?.content)) continue;
    const text = (entry.message.content as Array<{ type?: string; text?: string }>)
      .filter((c) => c.type === "text" && c.text?.trim())
      .map((c) => c.text!)
      .join("\n");
    if (text.trim()) return text;
  }
  return null;
}

function howItEnded(run: Run, events: readonly TaskEvent[]): RunEnd | "submitted" {
  if (run.status === "expired") return "expired";
  if (events.some((e) => e.type === "stopped" && e.data.runId === run.id)) return "stopped";
  if (events.some((e) => e.type === "submitted" && e.createdAt === run.endedAt)) return "submitted";
  return "ended";
}

/** Returns the identifiers of the tasks that got a run's final output. */
export async function recordRunOutputs(store: Store, orgId: string, opts: { claudeProjectsDir: string; now: Date }): Promise<string[]> {
  const recorded: string[] = [];
  const since = opts.now.getTime() - WINDOW_MS;
  for (const task of await store.listTasks(orgId, { includeCanceled: true })) {
    const ended = task.runs.filter((r) => r.status !== "running" && r.endedAt && Date.parse(r.endedAt) >= since);
    if (!ended.length) continue;
    const events = await store.listEvents(task.id);
    const done = new Set(events.filter((e) => e.type === "comment" && e.actor.kind === "agent").map((e) => runOfComment(e.body)));
    for (const run of ended.filter((r) => !done.has(shortRun(r.id)))) {
      const end = howItEnded(run, events);
      if (end === "submitted") continue;
      const text = lastAgentText(opts.claudeProjectsDir, run.sessionId, run.startedAt);
      if (!text) continue;
      await store.comment(task.id, runOutputComment(run.id, end, text), { kind: "agent", name: run.agent });
      recorded.push(task.identifier);
    }
  }
  return recorded;
}
