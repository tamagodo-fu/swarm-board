// A task that starts again opens the earlier run's session again, so that the talk goes on where it was. Only the
// talk: the run, its lease, variables and tab are new. What the runner keeps per run, in <stateDir>/sessions/:
// the folder the agent was started in (the ledger does not have it), and whether a resume fell back to a new session.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store, Task } from "@swarm-board/core";
import type { Env } from "./exec.ts";

export interface SessionRecord {
  cwd: string;
  /** The pane was confined (sandbox.ts). */
  confined: boolean;
  /** Set when the pane tries a resume first: the session id of the new session it falls back to (null: the agent picks). */
  fresh?: string | null;
}

/** Session ids go into a shell command and a path. The ledger's can come from an agent (`sb claim --session`). */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const dirOf = (stateDir: string) => join(stateDir, "sessions");
const recordPath = (stateDir: string, runId: string) => join(dirOf(stateDir), `${runId}.json`);
/** The pane's script makes this when its resume failed. */
const markerPath = (stateDir: string, runId: string) => join(dirOf(stateDir), `${runId}.fell-back`);

function readRecord(stateDir: string, runId: string): SessionRecord | null {
  try {
    return JSON.parse(readFileSync(recordPath(stateDir, runId), "utf8")) as SessionRecord;
  } catch {
    return null;
  }
}

/** Keeps the run's record. Returns the marker file of a failed resume. */
export function recordSession(stateDir: string, runId: string, record: SessionRecord): string {
  mkdirSync(dirOf(stateDir), { recursive: true });
  writeFileSync(recordPath(stateDir, runId), JSON.stringify(record));
  return markerPath(stateDir, runId);
}

/** Runs whose resume fell back get the new session's id in the ledger. */
export async function recordFallbacks(store: Store, stateDir: string): Promise<void> {
  if (!existsSync(dirOf(stateDir))) return;
  for (const file of readdirSync(dirOf(stateDir)).filter((f) => f.endsWith(".fell-back"))) {
    const runId = file.slice(0, -".fell-back".length);
    const record = readRecord(stateDir, runId);
    // A run of another org's ledger, or one that is gone, has nothing to update.
    if (record) await store.updateRun(runId, { sessionId: record.fresh ?? null }).catch(() => undefined);
    rmSync(join(dirOf(stateDir), file), { force: true });
  }
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

interface Account {
  accountUuid?: string;
  organizationUuid?: string;
}

const parsed = <T>(text: string): T | null => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

const textOf = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/** Whether Claude Code would hold the resume at "This session belongs to another account": a dialog nobody answers in
 * the runner's pane, whose default is Exit. Claude Code's own files, not a documented format: when either side cannot
 * be read, the answer is no and the session is resumed. */
function ofAnotherAccount(env: Env, transcript: string): boolean {
  const config = join(env.CLAUDE_CONFIG_DIR || (env.HOME ?? ""), ".claude.json");
  const now = parsed<{ oauthAccount?: Account }>(textOf(config))?.oauthAccount;
  const owner = textOf(transcript)
    .split("\n")
    .filter((line) => line.includes('"session-owner"'))
    .map((line) => parsed<Account & { type?: string }>(line))
    .findLast((entry) => entry?.type === "session-owner");
  if (!now?.accountUuid || !owner?.accountUuid) return false;
  return owner.accountUuid !== now.accountUuid || owner.organizationUuid !== now.organizationUuid;
}

/** Whether the CLI still has the session for this folder, and would go on in it. */
function sessionKept(env: Env, agent: string, cwd: string, sessionId: string): boolean {
  const home = env.HOME ?? "";
  // https://code.claude.com/docs/en/sessions: projects/<cwd, non-alphanumerics as ->/<id>.jsonl
  if (agent === "claude-code") {
    const transcript = join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects", real(cwd).replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
    return existsSync(transcript) && !ofAnotherAccount(env, transcript);
  }
  // codex: its id was found in its own session files, and `codex resume` fails at once when they are gone.
  return agent === "codex";
}

/** Codex picks its session id itself: it is in the rollout file (sessions/YYYY/MM/DD/rollout-*.jsonl, first line
 * `session_meta`) of the interactive session whose prompt is the one the runner gave for the task. */
function findCodexSession(env: Env, cwd: string, identifier: string, since: string): string | null {
  const root = join(env.CODEX_HOME || join(env.HOME ?? "", ".codex"), "sessions");
  if (!existsSync(root)) return null;
  const opening = `You are working on swarm-board task ${identifier}:`;
  const found: Array<{ id: string; at: number }> = [];
  for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(root, name);
    if (statSync(path).mtimeMs < Date.parse(since)) continue;
    const text = readFileSync(path, "utf8");
    if (!text.includes(opening)) continue;
    try {
      const { payload } = JSON.parse(text.slice(0, text.indexOf("\n"))) as { payload: { id: string; cwd: string; source: unknown; timestamp: string } };
      const at = Date.parse(payload.timestamp);
      // source "cli": not a subagent or `codex exec`, which may quote the prompt.
      if (payload.source === "cli" && at >= Date.parse(since) && real(payload.cwd) === real(cwd)) found.push({ id: payload.id, at });
    } catch {
      continue; // not a rollout file
    }
  }
  return found.sort((a, b) => a.at - b.at)[0]?.id ?? null;
}

/** The session of the task's last run, when this run can go on in it: same agent, same folder, equally confined,
 * still kept by the CLI, and of the account signed in now. `since` is when that run started. */
export function resumableSession(o: {
  env: Env;
  stateDir: string;
  task: Task;
  /** The run being started. */
  runId: string;
  agent: string;
  cwd: string;
  confined: boolean;
}): { sessionId: string; since: string } | null {
  const last = o.task.runs.filter((r) => r.id !== o.runId).sort((a, b) => a.startedAt.localeCompare(b.startedAt)).at(-1);
  if (!last || last.agent !== o.agent) return null;
  const record = readRecord(o.stateDir, last.id);
  if (!record || record.cwd !== o.cwd || record.confined !== o.confined) return null;
  const sessionId = last.sessionId ?? (o.agent === "codex" ? findCodexSession(o.env, o.cwd, o.task.identifier, last.startedAt) : null);
  if (!sessionId || !SESSION_ID.test(sessionId) || !sessionKept(o.env, o.agent, o.cwd, sessionId)) return null;
  return { sessionId, since: last.startedAt };
}
