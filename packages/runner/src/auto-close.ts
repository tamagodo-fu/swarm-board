// Auto close (worker K): twice a day (12:00 and 19:00 in Japan) claude -p reads, with read-only tools, the
// deliverables of tasks nobody is working on, and sorts each into done / open / superseded / unknown.
// done (with a URL as evidence) → Done, undoable with z. superseded → a comment for the person. The rest: nothing.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Actor, StateName, Store, Task } from "@swarm-board/core";
import { autoClosePrompt } from "./auto-close-prompt.ts";
import { claudeOnce } from "./claude-once.ts";
import { jstDay } from "./decision-loop.ts";
import type { Env } from "./exec.ts";
import { loadOrgJudgment } from "./judgment-skill.ts";
import { parseJsonReply } from "./llm.ts";

export interface AutoCloseOptions {
  store: Store;
  org: string;
  env: Env;
  stateDir: string;
  /** Hours (Japan time) to run at. Default [12, 19]. */
  hours?: number[];
  /** Tasks judged per run. Default 30. */
  limit?: number;
  /** Tasks per claude call. Default 5. */
  batch?: number;
  model?: string;
  onAlert?: (message: string) => void;
  now?: () => Date;
}

export interface AutoCloseReport {
  closed: string[];
  proposed: string[];
}

type Result = "done" | "open" | "superseded" | "unknown";
interface Verdict {
  task: string;
  result: Result;
  state: string;
  evidence: string;
  reason: string;
}

interface CloseState {
  /** The last slot run ("YYYY-MM-DDTHH" in Japan time). */
  slot?: string;
  /** Per task id: when it was last judged open / unknown / superseded. */
  judgedAt?: Record<string, string>;
}

const SYSTEM: Actor = { kind: "system", name: "auto-close" };
const STATES: StateName[] = ["Triage", "Backlog", "Todo", "In Review"];
const SKIP_MS = 3 * 24 * 3600_000;
const JST_MS = 9 * 3600_000;
const MAX = 300;

export const AUTO_CLOSE_TOOLS = [
  "Bash(gh pr view:*)",
  "Bash(gh issue view:*)",
  ...["slack_search_public_and_private", "slack_search_public", "slack_read_thread", "slack_read_channel"].map((t) => `mcp__claude_ai_Slack__${t}`),
  ...["search_files", "read_file_content", "get_file_metadata", "get_file_permissions"].map((t) => `mcp__claude_ai_Google_Drive__${t}`),
  ...["list_events", "get_event"].map((t) => `mcp__claude_ai_Google_Calendar__${t}`),
];

const str = (x: unknown) => (typeof x === "string" ? x.trim().split("\n")[0]!.slice(0, MAX) : "");
const isUrl = (s: string) => /^https?:\/\/\S+$/.test(s);

function parseVerdicts(text: string): Verdict[] {
  const results = parseJsonReply(text).results;
  if (!Array.isArray(results)) throw new Error("the reply has no results array");
  return results.flatMap((raw) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const result = r.result;
    if (result !== "done" && result !== "open" && result !== "superseded" && result !== "unknown") return [];
    return [{ task: str(r.task), result, state: str(r.state), evidence: str(r.evidence), reason: str(r.reason) }];
  });
}

/** The latest run time (12:00 / 19:00 Japan time) at or before `d`, as "YYYY-MM-DDTHH". */
function slotOf(d: Date, hours: number[]): string {
  const local = new Date(d.getTime() + JST_MS);
  const h = local.getUTCHours();
  const today = [...hours].sort((a, b) => b - a).find((x) => x <= h);
  if (today !== undefined) return `${jstDay(d)}T${String(today).padStart(2, "0")}`;
  return `${jstDay(new Date(d.getTime() - 24 * 3600_000))}T${String(Math.max(...hours)).padStart(2, "0")}`;
}

export function createAutoClose(opts: AutoCloseOptions) {
  const { store } = opts;
  const now = opts.now ?? (() => new Date());
  const alert = opts.onAlert ?? (() => undefined);
  const hours = opts.hours ?? [12, 19];
  const file = join(opts.stateDir, "auto-close", `${opts.org}.json`);

  function load(): CloseState {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as CloseState;
    } catch {
      return {};
    }
  }
  function save(patch: CloseState): void {
    mkdirSync(join(opts.stateDir, "auto-close"), { recursive: true });
    writeFileSync(file, JSON.stringify({ ...load(), ...patch }, null, 2));
  }

  /** ① overdue ② most important (none last) ③ oldest. */
  function byUrgency(today: string) {
    const rank = (t: Task) => (t.priority === 0 ? 5 : t.priority);
    const overdue = (t: Task) => (t.dueDate && t.dueDate < today ? 0 : 1);
    return (a: Task, b: Task) => overdue(a) - overdue(b) || rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt) || a.number - b.number;
  }

  async function candidates(orgId: string): Promise<Task[]> {
    const judgedAt = load().judgedAt ?? {};
    const t0 = now().getTime();
    const fresh = (t: Task) => t0 - (Date.parse(judgedAt[t.id] ?? "") || 0) > SKIP_MS;
    const tasks = await store.listTasks(orgId, { states: STATES });
    // A review whose approval would send is the person's: closing it here would drop the send.
    const toSend = (t: Task) => t.state.name === "In Review" && !!t.output?.send && t.sendsOnApproval !== false;
    return tasks
      // A local draft or failed local attempt waits for the person, not a cloud verdict.
      .filter((t) => t.runs.at(-1)?.agent !== "local-text")
      .filter((t) => !t.lease && !t.landing && !toSend(t) && !t.labels.includes("learning-review") && !t.labels.includes("judgment-proposal") && !t.labels.includes("decisions-proposal") && fresh(t))
      .sort(byUrgency(jstDay(now())))
      .slice(0, opts.limit ?? 30);
  }

  /** Applies one verdict. The task must still be as it was sent (else the next run looks again). */
  async function apply(task: Task, v: Verdict, report: AutoCloseReport, judged: Record<string, string>): Promise<void> {
    const current = await store.getTask(task.id);
    if (!current || current.version !== task.version) return;
    if (v.result === "done" && v.state && isUrl(v.evidence)) {
      await store.act(task.id, "done", { comment: `自動で完了: ${v.state} / 証拠: ${v.evidence}`, actor: SYSTEM, undoable: true });
      report.closed.push(task.identifier);
      return;
    }
    if (v.result === "superseded") {
      const why = v.reason || "前提が変わった";
      await store.comment(task.id, `前提消滅候補: ${why}(自動では閉じません。完了済み d か アーカイブ x で決めてください)`, SYSTEM);
      report.proposed.push(task.identifier);
    }
    judged[task.id] = now().toISOString();
  }

  async function judgeBatch(batch: Task[], report: AutoCloseReport, judged: Record<string, string>): Promise<void> {
    const withEvents = await Promise.all(batch.map(async (task) => ({ task, events: await store.listEvents(task.id) })));
    const text = await claudeOnce(autoClosePrompt(withEvents, jstDay(now()), loadOrgJudgment(opts.env, opts.org).part("auto-close")), {
      env: opts.env,
      cwd: opts.stateDir,
      tools: ["Bash"],
      allowedTools: AUTO_CLOSE_TOOLS,
      noMcp: false,
      model: opts.model,
    });
    const byId = new Map(batch.map((t) => [t.identifier, t]));
    for (const v of parseVerdicts(text)) {
      const task = byId.get(v.task);
      if (task) await apply(task, v, report, judged);
    }
  }

  async function tell(orgId: string, closed: string[]): Promise<void> {
    if (!closed.length) return;
    const lines = await Promise.all(closed.map(async (id) => `${id} ${(await store.getTask(id))?.title ?? ""}`.trim()));
    const body = `外で済んでいたので、自動で完了にした ${closed.length} 件: ${lines.join("、")}。戻すなら z(新しい順に 1 件ずつ戻ります)、確かめるなら開いて経緯の証拠を見てください。`;
    await store.addOrgMessage(orgId, { author: "chief-of-staff", body, refs: closed });
  }

  /** Judges up to `limit` tasks now. A failing batch is alerted; the others still run. */
  async function run(): Promise<AutoCloseReport> {
    const org = await store.getOrg(opts.org);
    if (!org) throw new Error(`org not found: ${opts.org}`);
    const tasks = await candidates(org.id);
    const report: AutoCloseReport = { closed: [], proposed: [] };
    const judged: Record<string, string> = { ...load().judgedAt };
    const size = opts.batch ?? 5;
    for (let i = 0; i < tasks.length; i += size) {
      try {
        await judgeBatch(tasks.slice(i, i + size), report, judged);
      } catch (err) {
        alert(`auto close failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    save({ judgedAt: judged });
    await tell(org.id, report.closed);
    return report;
  }

  return {
    /** Runs when a run time (12:00 / 19:00 Japan time) has come since the last run; otherwise null. */
    async tick(): Promise<AutoCloseReport | null> {
      const slot = slotOf(now(), hours);
      if (load().slot === slot) return null;
      save({ slot });
      try {
        return await run();
      } catch (err) {
        alert(`auto close failed: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
    },
    run,
  };
}
