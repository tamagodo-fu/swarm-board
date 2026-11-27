// Read-only numbers: tasks per kind (`sb kinds`) and the Slack intake's daily cost (`sb intake usage`).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SwarmBoardError } from "@swarm-board/core";
import { resolveOrg, type OpsContext } from "./ops.ts";

const jstDay = (iso: string) => new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(0, 10);

export interface Period {
  /** First and last day (Japan time), YYYY-MM-DD, both included. */
  since: string;
  until: string;
}

/** Default: the last 7 days. */
export function period(since?: string, until?: string): Period {
  for (const d of [since, until]) {
    if (d !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)))) {
      throw new SwarmBoardError("validation", `dates must be YYYY-MM-DD, got ${d}`);
    }
  }
  const last = until ?? jstDay(new Date().toISOString());
  return { since: since ?? jstDay(new Date(Date.parse(`${last}T00:00:00+09:00`) - 6 * 24 * 3600_000).toISOString()), until: last };
}

export interface KindCount {
  kind: string;
  /** Tasks created in the period. */
  filed: number;
  /** Asks (questions and permissions) opened in the period. */
  asks: number;
  /** Tasks the person rejected / archived in the period (undone actions do not count). */
  rejected: number;
  archived: number;
  /** Tasks that are Done and were completed in the period. */
  done: number;
}

export type SourceCount = Omit<KindCount, "kind"> & {
  /** From the task's `🔍 検知元: <source> / …` line, lower case without spaces ("applenotes"); "none" without one. */
  source: string;
};

const KINDS = ["oneonone", "reply", "schedule"];
const SOURCE = /^🔍 検知元: (.+?) \//m;

type Counts = Omit<KindCount, "kind">;
const zero = (): Counts => ({ filed: 0, asks: 0, rejected: 0, archived: 0, done: 0 });
/** Rows by name, "none" last. */
const sorted = (rows: Map<string, Counts>) => [...rows].sort(([a], [b]) => Number(a === "none") - Number(b === "none") || a.localeCompare(b));

/** The same numbers grouped by kind and by source. */
export async function kindCounts(ctx: OpsContext, p: Period): Promise<{ kinds: KindCount[]; sources: SourceCount[] }> {
  const org = await resolveOrg(ctx);
  const kinds = new Map<string, Counts>([...KINDS, "none"].map((k) => [k, zero()]));
  const sources = new Map<string, Counts>();
  const row = (rows: Map<string, Counts>, key: string) => rows.get(key) ?? rows.set(key, zero()).get(key)!;
  const inPeriod = (iso: string) => jstDay(iso) >= p.since && jstDay(iso) <= p.until;
  for (const task of await ctx.store.listTasks(org.id, { includeCanceled: true })) {
    const source = SOURCE.exec(task.description)?.[1]!.replace(/\s+/g, "").toLowerCase() ?? "none";
    const rs = [row(kinds, task.labels.find((l) => l.startsWith("kind="))?.slice(5) ?? "none"), row(sources, source)];
    const events = await ctx.store.listEvents(task.id);
    const undone = new Set(events.map((e) => e.undoesEventId));
    const mine = events.filter((e) => inPeriod(e.createdAt) && !undone.has(e.id));
    for (const r of rs) {
      if (inPeriod(task.createdAt)) r.filed++;
      if (task.state.name === "Done" && task.completedAt && inPeriod(task.completedAt)) r.done++;
      r.asks += mine.filter((e) => e.type === "ask_opened").length;
      for (const type of ["rejected", "archived"] as const) {
        if (mine.some((e) => e.type === type && e.actor.kind === "human")) r[type]++;
      }
    }
  }
  return {
    kinds: sorted(kinds).map(([kind, c]) => ({ kind, ...c })),
    sources: sorted(sources).map(([source, c]) => ({ source, ...c })),
  };
}

export interface IntakeDay {
  day: string;
  /** "slack", "gmail", "github", "appleNotes", "notion", "drive" or "calendar". */
  source: string;
  runs: number;
  failed: number;
  /** Successful runs that found no new message. */
  empty: number;
  messages: number;
  filed: number;
  resolved: number;
  tokens: { input: number; output: number; cacheWrite: number; cacheRead: number; total: number };
  costUsd: number;
}

interface RunRecord {
  at: string;
  ok: boolean;
  /** The other sources' records: which source, and `items` in place of `messages`. */
  source?: string;
  items?: number;
  messages?: number;
  filed: number;
  resolved: number;
  tokens: { input: number; output: number; cacheWrite: number; cacheRead: number } | null;
  costUsd: number | null;
}

function readLines(file: string): string[] {
  try {
    return readFileSync(file, "utf8").split("\n");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** The runner's records added up by day (Japan time) and source: the Slack intake's
 * (<state dir>/slack-intake/<org>.runs.jsonl) and the other sources' (<state dir>/intake/<org>.runs.jsonl). */
export async function intakeUsage(ctx: OpsContext, stateDir: string | undefined): Promise<IntakeDay[]> {
  const org = await resolveOrg(ctx);
  const dir = stateDir || join(homedir(), ".local/state/swarm-board");
  const lines = [
    ...readLines(join(dir, "slack-intake", `${org.key}.runs.jsonl`)).map((raw) => ({ raw, source: "slack" })),
    ...readLines(join(dir, "intake", `${org.key}.runs.jsonl`)).map((raw) => ({ raw, source: null })),
  ];
  const days = new Map<string, IntakeDay>();
  for (const { raw, source: slack } of lines) {
    let r: RunRecord;
    try {
      r = JSON.parse(raw) as RunRecord;
    } catch {
      continue; // an empty or cut-off line
    }
    const day = jstDay(r.at);
    const source = slack ?? r.source ?? "?";
    const found = r.messages ?? r.items ?? 0;
    let d = days.get(`${day} ${source}`);
    if (!d) {
      days.set(`${day} ${source}`, (d = { day, source, runs: 0, failed: 0, empty: 0, messages: 0, filed: 0, resolved: 0, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0 }, costUsd: 0 }));
    }
    d.runs++;
    if (!r.ok) d.failed++;
    else if (found === 0) d.empty++;
    d.messages += found;
    d.filed += r.filed;
    d.resolved += r.resolved;
    for (const k of ["input", "output", "cacheWrite", "cacheRead"] as const) {
      d.tokens[k] += r.tokens?.[k] ?? 0;
      d.tokens.total += r.tokens?.[k] ?? 0;
    }
    d.costUsd = Math.round((d.costUsd + (r.costUsd ?? 0)) * 1e6) / 1e6;
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day) || a.source.localeCompare(b.source));
}
