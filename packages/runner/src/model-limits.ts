// Usage limits seen in agents' panes ("You've hit your Fable limit · resets 4pm"). Until the limit resets, the
// runner does not start a pane on that model. Kept in <stateDir>/model-limits.json: the limit is the account's,
// so it holds for every org and survives a runner restart.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TaskEvent } from "@swarm-board/core";

const LIMIT_LINE = /hit your [\w\s-]{0,30}limit|usage limit reached|limit reached\s*[·∙•-]?\s*resets/i;
/** Headless Chief of Staff and its chat tab share this hold while Claude Code is usage-limited. */
export const CHIEF_OF_STAFF_LIMIT = "chief-of-staff-claude";
const MODELS = new Set(["fable", "sonnet", "opus", "haiku"]);
/** When the reset time cannot be read, try again after this. */
const FALLBACK_MS = 60 * 60_000;
/** The longest hold, whatever the line says (Claude Code's longest limit is weekly). Text the agent printed must not hold a model longer. */
const MAX_HOLD_MS = 7 * 86_400_000;

/** The line of `tail` that says the agent hit a usage limit, if any. */
export function limitLine(tail: string): string | null {
  return tail.split("\n").map((l) => l.trim()).find((l) => LIMIT_LINE.test(l)) ?? null;
}

/** The model the line names ("hit your Fable limit" → fable), if it names one. */
export function limitedModel(line: string): string | null {
  const m = /hit your (\w+) limit/i.exec(line);
  const name = m?.[1]?.toLowerCase();
  return name && MODELS.has(name) ? name : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** How far (ms) `tz` is ahead of UTC at `at`. */
function offsetMs(tz: string, at: Date): number {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!) - Math.floor(at.getTime() / 60_000) * 60_000;
}

/** When the limit resets: "resets 4pm", "resets 4:30pm (Asia/Tokyo)", "resets Dec 1, 5am". Else an hour from now. */
export function resetTime(line: string, now: Date): Date {
  const m = /resets?(?:\s+at)?\s+(?:([a-z]{3})[a-z]*\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b(?:\s*\(([^)]+)\))?/i.exec(line);
  if (!m) return new Date(now.getTime() + FALLBACK_MS);
  const [, mon, day, h, min, ampm, zone] = m;
  const hour = (Number(h) % 12) + (ampm!.toLowerCase() === "pm" ? 12 : 0);
  let off: number;
  try {
    off = offsetMs(zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, now);
  } catch {
    // An unknown zone name: read the time in the runner's own zone.
    off = offsetMs(Intl.DateTimeFormat().resolvedOptions().timeZone, now);
  }
  const local = new Date(now.getTime() + off);
  const month = mon ? MONTHS.indexOf(mon.toLowerCase()) : -1;
  const dated = month >= 0;
  let at = Date.UTC(local.getUTCFullYear(), dated ? month : local.getUTCMonth(), dated ? Number(day) : local.getUTCDate(), hour, Number(min ?? 0)) - off;
  while (at <= now.getTime()) at += dated ? 365 * 86_400_000 : 86_400_000;
  return new Date(Math.min(at, now.getTime() + MAX_HOLD_MS));
}

type Limits = Record<string, string>;

const fileOf = (stateDir: string) => join(stateDir, "model-limits.json");

function read(stateDir: string): Limits {
  try {
    return JSON.parse(readFileSync(fileOf(stateDir), "utf8")) as Limits;
  } catch {
    return {};
  }
}

/** Do not start `key` (a Claude model, or another agent's name) before `until`. */
export function holdModel(stateDir: string, key: string, until: Date): void {
  mkdirSync(dirname(fileOf(stateDir)), { recursive: true });
  writeFileSync(fileOf(stateDir), JSON.stringify({ ...read(stateDir), [key]: until.toISOString() }));
}

/** Until when `key` is on its limit, or null when it can be used. */
export function heldUntil(stateDir: string, key: string, now: Date): Date | null {
  const until = read(stateDir)[key];
  return until && Date.parse(until) > now.getTime() ? new Date(until) : null;
}

export function claudeWorkersHeld(stateDir: string, now: Date): boolean {
  return Boolean(heldUntil(stateDir, "sonnet", now) && heldUntil(stateDir, "opus", now));
}

/** The Claude model a run was started on, from the runner's "claude-code を sonnet で起動" line. Null: the person's default. */
export function runModel(events: TaskEvent[], runStartedAt: string): string | null {
  for (const e of [...events].reverse()) {
    if (e.createdAt < runStartedAt) break;
    const m = e.type === "comment" && e.actor.kind === "system" ? /^\S+ を ([a-z]+) で起動/.exec(e.body) : null;
    if (m) return m[1]!;
  }
  return null;
}

/** "11/27 16:00" in Japan time, for the task's history. */
export const jst = (d: Date) =>
  new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
