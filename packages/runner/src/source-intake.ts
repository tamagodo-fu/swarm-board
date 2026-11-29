// Intake per source (worker P): Gmail, GitHub and Gemini meeting notes every hour, Apple Notes / Drive / Calendar once a day.
// Like the Slack intake, one `claude -p` reads (or only judges what the runner read) and replies JSON; the runner
// files what needs the person as Triage tasks, deduplicated by source link against every task of the org.
// State: <stateDir>/intake/<org>.<source>.json (watermark, handled ids); runs: <stateDir>/intake/<org>.runs.jsonl.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Actor, Store } from "@swarm-board/core";
import { claudeOnce, type ClaudeUsage } from "./claude-once.ts";
import type { Env } from "./exec.ts";
import { createGithub, labelGmailThreads, READ_LABEL, readAppleNotes } from "./intake-io.ts";
import { loadOrgJudgment } from "./judgment-skill.ts";
import { fileFound, knownSourceKeys, lineKey, noteKey, sourceKey } from "./intake-ledger.ts";
import { SOURCES, namesPerson, promptFor, type Person, type SourceName, type SourceSpec } from "./intake-sources.ts";
import { parseJsonReply } from "./llm.ts";

export type { SourceName } from "./intake-sources.ts";

export interface SourceIntakeJob {
  source: SourceName;
  person: Person;
  everyMs?: number;
  model?: string;
  project?: string;
  /** owner/repo whose issues assigned to the person are read (GitHub). */
  githubRepo?: string;
  /** The old job's state.json: its watermark and handled ids are read once, on the first run. */
  legacyStateFile?: string;
}

export interface SourceIntakeOptions extends SourceIntakeJob {
  store: Store;
  org: string;
  env: Env;
  stateDir: string;
  onAlert?: (message: string) => void;
  now?: () => Date;
}

export interface SourceIntakeReport {
  source: SourceName;
  /** Things not handled by an earlier run. */
  items: number;
  filed: number;
  /** Found already settled (not filed). */
  resolved: number;
}

interface Item {
  id: string;
  url: string | null;
  key: string;
  status: "action" | "resolved" | "none";
  title: string;
  quote: string;
  kind: "schedule" | "reply" | null;
  attended: boolean | null;
}

interface Stamp {
  at?: string;
  syncedAt?: string;
  processed?: string[];
}

const DAY_MS = 24 * 3600_000;
const FIRST_LOOKBACK_MS = DAY_MS;
/** Handled ids kept (newest last). */
const MAX_PROCESSED = 20_000;
/** Handled ids named in the prompt so the agent skips them. */
const MAX_HINTS = 300;
const line = (x: unknown, max: number) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, max) : "");

function parseReply(text: string, perLine: boolean, bad: (what: string) => void): Item[] {
  const r = parseJsonReply(text);
  if (r.ok !== true || !Array.isArray(r.items)) throw new Error(line(r.error, 300) || "the reply has no items array");
  return r.items.flatMap((raw): Item[] => {
    const i = (raw ?? {}) as Record<string, unknown>;
    const id = typeof i.id === "number" ? String(i.id) : line(i.id, 300);
    const url = typeof i.url === "string" && /^https:\/\/[^\s<>"]+$/.test(i.url.trim()) ? i.url.trim() : null;
    const { status } = i;
    const title = line(i.title, 200);
    const quote = line(i.quote, 500);
    if (!id || (status !== "action" && status !== "resolved" && status !== "none") || (status === "action" && !title)) {
      bad(`unusable item: ${line(JSON.stringify(raw), 200)}`);
      return [];
    }
    const kind = i.kind === "schedule" || i.kind === "reply" ? i.kind : null;
    const key = !url ? noteKey(id, quote) : perLine ? lineKey(url, quote) : sourceKey(url);
    return [{ id, url, key, status, title, quote, kind, attended: typeof i.attended === "boolean" ? i.attended : null }];
  });
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The old job's watermark and handled ids for `source` (and, for Gmail, the threads its helper labeled). */
function readLegacy(path: string, spec: SourceSpec, source: SourceName, env: Env): { watermark?: string; processed?: string[] } {
  const file = path.replace(/^~(?=\/)/, env.HOME ?? "~");
  const state = readJson(file);
  if (!state) return {};
  const done = (state.processed ?? {}) as Record<string, unknown>;
  const ids = spec.legacy.processed.flatMap((k) => (Array.isArray(done[k]) ? (done[k] as unknown[]) : []));
  if (source === "gmail") {
    const labeled = readJson(join(dirname(file), "gmail-labeled.json"))?.labeled;
    if (Array.isArray(labeled)) ids.push(...labeled);
  }
  const watermark = spec.legacy.watermark ? state[spec.legacy.watermark] : undefined;
  return {
    watermark: typeof watermark === "string" && !Number.isNaN(Date.parse(watermark)) ? watermark : undefined,
    processed: [...new Set(ids.filter((x) => typeof x === "string" || typeof x === "number").map(String))],
  };
}

export function createSourceIntake(opts: SourceIntakeOptions) {
  const { store, source } = opts;
  const spec: SourceSpec = SOURCES[source];
  const now = opts.now ?? (() => new Date());
  const alert = (m: string) => opts.onAlert?.(`${spec.label} intake: ${m}`);
  const everyMs = opts.everyMs ?? spec.everyMs;
  const actor: Actor = { kind: "system", name: `intake-${source}` };
  const dir = join(opts.stateDir, "intake");
  const stampFile = join(dir, `${opts.org}.${source}.json`);
  const github = source === "github" && opts.githubRepo ? createGithub(opts.env, opts.githubRepo, opts.person.github) : null;

  function readStamp(): Stamp {
    try {
      return JSON.parse(readFileSync(stampFile, "utf8")) as Stamp;
    } catch {
      return {};
    }
  }
  function writeStamp(patch: Stamp): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(stampFile, JSON.stringify({ ...readStamp(), ...patch }));
  }

  async function collect(onUsage: (u: ClaudeUsage) => void, report: SourceIntakeReport): Promise<void> {
    const org = await store.getOrg(opts.org);
    if (!org) throw new Error(`org not found: ${opts.org}`);
    const started = now();
    let stamp = readStamp();
    if (!stamp.syncedAt) {
      // First run: carry over the old job's watermark and handled ids (its file is only read).
      const old = opts.legacyStateFile ? readLegacy(opts.legacyStateFile, spec, source, opts.env) : {};
      stamp = { syncedAt: old.watermark ?? new Date(started.getTime() - FIRST_LOOKBACK_MS).toISOString(), processed: old.processed ?? [] };
      writeStamp(stamp);
    }
    const syncedAt = stamp.syncedAt!;
    const processed = new Set(stamp.processed ?? []);
    const skip = spec.hintIds ? [...processed].slice(-MAX_HINTS) : [];
    const { text: gathered, ids: given } = await gather(syncedAt, started, processed);
    if (gathered === "") {
      // The runner read nothing new: no call.
      writeStamp({ syncedAt: started.toISOString() });
      return;
    }
    const text = await claudeOnce(promptFor(spec, { person: opts.person, since: syncedAt, now: started.toISOString(), skip, gathered }, loadOrgJudgment(opts.env, opts.org).part("intake")), {
      env: opts.env,
      cwd: opts.stateDir,
      tools: [],
      allowedTools: spec.tools,
      noMcp: spec.tools.length === 0,
      model: opts.model,
      onUsage,
    });
    // Where the runner read the source itself, only ids it gave count: a reply steered by an issue body cannot
    // name another issue (or a gh option) to file or label.
    const items = parseReply(text, !!spec.personsLines, alert).filter((i) => {
      if (given && !given.has(i.id)) {
        alert(`the reply names an id it was not given: ${i.id.slice(0, 100)}`);
        return false;
      }
      return !processed.has(i.id);
    });
    const known = knownSourceKeys(await store.listTasks(org.id, { includeCanceled: true }));
    const filed: string[] = [];
    for (const item of items) {
      report.items++;
      if (item.status === "resolved") report.resolved++;
      if (item.status !== "action" || known.has(item.key)) continue;
      // Meeting notes: only a line that names the person, of a meeting they attended (the reply says so).
      if (spec.personsLines && (item.attended !== true || !namesPerson(item.quote, opts.person))) continue;
      await fileFound(store, org.id, { ...item, source: item.url ?? `${spec.label}: ${item.id}` }, { label: spec.label, at: started.toISOString(), project: opts.project, actor });
      known.add(item.key);
      filed.push(item.id);
      report.filed++;
    }
    const kept = spec.rememberIds ? [...new Set([...processed, ...items.map((i) => i.id)])].slice(-MAX_PROCESSED) : [];
    writeStamp({ syncedAt: started.toISOString(), processed: kept });
    await markRead(items.map((i) => i.id), filed);
  }

  /** What the runner reads itself: text "" = nothing new, null = the agent reads with its tools; `ids` = the only ids a reply may name. */
  async function gather(syncedAt: string, started: Date, processed: Set<string>): Promise<{ text: string | null; ids: Set<string> | null }> {
    if (source === "github") {
      if (!opts.githubRepo) throw new Error("githubRepo is not set");
      const issues = (await github!.openIssues()).filter((i) => Number.isInteger(i.number) && !processed.has(String(i.number)));
      return { text: issues.length ? JSON.stringify(issues) : "", ids: new Set(issues.map((i) => String(i.number))) };
    }
    if (source === "appleNotes") {
      const days = Math.max(1, Math.ceil((started.getTime() - Date.parse(syncedAt)) / DAY_MS));
      return { text: (await readAppleNotes(opts.env, days)).trim(), ids: null };
    }
    return { text: null, ids: null };
  }

  /** The old job's "already read" markers. A failure only alerts: the runner's own state already holds the ids. */
  async function markRead(read: string[], filed: string[]): Promise<void> {
    try {
      if (source === "gmail" && read.length) await labelGmailThreads(read, { env: opts.env, cwd: opts.stateDir, model: opts.model });
      if (source === "github" && filed.length) await github!.markRead(filed);
    } catch (err) {
      alert(`could not put the ${READ_LABEL} label: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** One run now. Null when it failed (alerted; the watermark does not move). */
  async function run(): Promise<SourceIntakeReport | null> {
    const at = now().toISOString();
    const t0 = Date.now();
    const report: SourceIntakeReport = { source, items: 0, filed: 0, resolved: 0 };
    let usage: ClaudeUsage | null = null;
    let error: string | null = null;
    try {
      await collect((u) => (usage = u), report);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      alert(`failed: ${error}`);
    }
    const used = usage as ClaudeUsage | null;
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      join(dir, `${opts.org}.runs.jsonl`),
      `${JSON.stringify({ at, ms: Date.now() - t0, ok: !error, ...report, tokens: used?.tokens ?? null, costUsd: used?.costUsd ?? null, ...(error ? { error: error.slice(0, 500) } : {}) })}\n`,
    );
    return error ? null : report;
  }

  return {
    /** Runs when `everyMs` has passed since the last try; otherwise null. */
    async tick(): Promise<SourceIntakeReport | null> {
      if (now().getTime() - (Date.parse(readStamp().at ?? "") || 0) < everyMs) return null;
      writeStamp({ at: now().toISOString() });
      return run();
    },
    run,
  };
}
