// Poll for new feedback independently of the cost-limited judgment replay.
import { createHash } from "node:crypto";
import { collectStrongJudgmentCases } from "./judgment-evolution.ts";
import { existsSync, renameSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { initiativeKeyOf, type Initiative, type Store, type Task, type TaskEvent } from "@swarm-board/core";
import { fileAgentImprovement } from "./agent-improve.ts";
import type { Env } from "./exec.ts";
import { WAITING_FOR_APPROVAL, improveJudgment, type ImproveResult } from "./judgment-loop.ts";
import { orgJudgmentDir, templateDir } from "./judgment-skill.ts";
import { collectOrgCases, type CaseSet } from "./judgment-eval.ts";
import { LABELS } from "./shape.ts";
import { REPO_NAME } from "./workdir.ts";

export interface ShapingReviewOptions {
  store: Store;
  org: string;
  env: Env;
  stateDir: string;
  /** Model that writes the skill's rewrite (default sonnet); the cases are judged again on `evalModel` (default haiku). */
  model?: string;
  evolution?: boolean;
  evalModel?: string;
  /** The judgement template folder (default: the shipped one, or SWARM_BOARD_JUDGMENT_DIR). */
  skillDir?: string;
  /** tools.json `systemProject`: project of the proposal task (default: the runner's repository folder name). */
  project?: string;
  onAgentTask?: (id: string) => void;
  onAlert?: (message: string) => void;
  now?: () => Date;
}

export interface ModelRow {
  model: string;
  tasks: number;
  /** Tasks whose first submission was accepted without feedback. */
  acceptedFirst: number;
  tokens: number;
}

export interface ReviewMetrics {
  since: string;
  until: string;
  /** Tasks triage put in the Inbox this week, and how many of them move an initiative. */
  inbox: { judged: number; withInitiative: number };
  /** Times the person changed a priority. */
  reprioritized: number;
  models: ModelRow[];
}

export interface ReviewResult {
  metrics: ReviewMetrics;
  /** The tasks filed, if any: the rules proposal and the skills and prompts improvement. */
  filed: string[];
  judgment: Pick<ImproveResult, "skipped"> & { scores: ImproveResult["current"]["scores"]; proposal: ImproveResult["current"]["scores"] | null };
}

const JST_MS = 9 * 3600_000;
const DAY_MS = 24 * 3600_000;
const POLL_MS = 300_000;

function evidence(cases: CaseSet): string[] {
  const digest = (row: unknown[]) => createHash("sha256").update(JSON.stringify(row)).digest("hex");
  return [
    ...cases.triage.map(c => digest(["triage", c.task, c.gold])),
    ...cases.chiefOfStaff.map(c => digest(["chief", c.id, c.gold])),
    ...cases.weekly.map(c => digest(["weekly", c.id, c.gold])),
    ...(["intake", "autoClose", "decisions"] as const).flatMap(k => cases[k].map(c => digest([k, c.id, c.keep, c.notes]))),
  ];
}
const RETRY_MS = 3600_000;
const JUDGED = /^重要度: /;
const LAUNCHED = /^\S+ を (\S+) で起動/;
const DECIDED = ["approved_output", "feedback", "rejected"];


/** Tokens of a Claude Code session, summed from its transcript (each assistant message once). */
function claudeSessionTokens(home: string) {
  return (sessionId: string): number | null => {
    const root = join(home, ".claude", "projects");
    if (!existsSync(root)) return null;
    for (const dir of readdirSync(root)) {
      const file = join(root, dir, `${sessionId}.jsonl`);
      if (!existsSync(file)) continue;
      const seen = new Map<string, number>();
      for (const line of readFileSync(file, "utf8").split("\n")) {
        try {
          const m = (JSON.parse(line) as { message?: { id?: string; usage?: Record<string, number> } }).message;
          const u = m?.usage;
          if (m?.id && u) seen.set(m.id, (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0));
        } catch {
          // a partial line while the session is still writing
        }
      }
      return [...seen.values()].reduce((a, b) => a + b, 0);
    }
    return null;
  };
}

export function createShapingReview(opts: ShapingReviewOptions) {
  const { store } = opts;
  const now = opts.now ?? (() => new Date());
  const tokensOf = claudeSessionTokens(opts.env.HOME ?? "");
  const dir = join(opts.stateDir, "shaping", "reviews", opts.org);
  // a failed review leaves no file: without a pause every runner tick would pay for the model calls again
  let retryAt = 0;

  let nextPoll = 0;
  let agentSeq = -1;
  let checkedSeq = -1;
  let refreshAt = 0;
  const checkpoint = join(dir, "activity-state.json");

  function measure(tasks: Task[], initiatives: Initiative[], events: Map<string, TaskEvent[]>, from: string, to: string, since: string, until: string): { metrics: ReviewMetrics } {
    const inWeek = (e: TaskEvent) => e.createdAt >= from && e.createdAt < to;
    const judged = tasks.filter((t) => events.get(t.id)!.some((e) => inWeek(e) && e.type === "comment" && e.actor.name === "triage" && JUDGED.test(e.body)));
    const reprioritized = tasks.flatMap((t) =>
      events.get(t.id)!.filter((e) => inWeek(e) && e.type === "updated" && e.actor.kind === "human" && (e.data.fields as string[] | undefined)?.includes("priority")),
    );
    const rows = new Map<string, ModelRow>();
    for (const t of tasks) {
      const evs = events.get(t.id)!;
      const launch = evs.find((e) => inWeek(e) && e.type === "comment" && e.actor.name === "runner" && LAUNCHED.test(e.body));
      if (!launch) continue;
      const model = LAUNCHED.exec(launch.body)![1]!;
      const submitted = evs.find((e) => e.type === "submitted" && e.seq > launch.seq);
      const decided = submitted && evs.find((e) => e.seq > submitted.seq && DECIDED.includes(e.type));
      const row = rows.get(model) ?? { model, tasks: 0, acceptedFirst: 0, tokens: 0 };
      rows.set(model, {
        ...row,
        tasks: row.tasks + 1,
        acceptedFirst: row.acceptedFirst + (decided?.type === "approved_output" ? 1 : 0),
        tokens: row.tokens + [...new Set(t.runs.flatMap((r) => r.sessionId ?? []))].reduce((n, id) => n + (tokensOf(id) ?? 0), 0),
      });
    }
    return {
      metrics: {
        since,
        until,
        inbox: { judged: judged.length, withInitiative: judged.filter((t) => initiativeKeyOf(t, initiatives)).length },
        reprioritized: reprioritized.length,
        models: [...rows.values()].sort((a, b) => a.model.localeCompare(b.model)),
      },
    };
  }

  return {
    async tick(): Promise<ReviewResult | null> {
      const at = now();
      const ms = at.getTime();
      if (ms < nextPoll) return null;
      nextPoll = ms + POLL_MS;
      const org = await store.getOrg(opts.org);
      if (!org) throw new Error(`org not found: ${opts.org}`);
      const seq = await store.latestSeq(org.id);
      const orgDir = orgJudgmentDir(opts.env, org.key);
      let agents: string | null = null;
      if (seq !== agentSeq) {
        agents = await fileAgentImprovement({
          store, org: opts.org, project: opts.project ?? REPO_NAME, env: opts.env, orgDir: orgDir && dirname(orgDir), now,
        }, []);
        agentSeq = seq;
        if (agents) opts.onAgentTask?.(agents);
      }
      if (ms < retryAt) return null;
      retryAt = ms + RETRY_MS;
      const idle = () => { retryAt = 0; return null; };
      if (seq === checkedSeq && ms < refreshAt) return idle();
      const last: { at: number; keys: string[]; evolution: boolean } | null = existsSync(checkpoint)
        ? JSON.parse(readFileSync(checkpoint, "utf8")) : null;
      if (last && ms < last.at + DAY_MS) return idle();
      const collect = opts.evolution ? collectStrongJudgmentCases : collectOrgCases;
      const keys = evidence(await collect({
        store, org: opts.org, stateDir: opts.stateDir, now: at,
        since: new Date(ms - 28 * DAY_MS).toISOString(), until: new Date(ms + 1).toISOString(),
      }));
      const seen = new Set(last?.evolution === !!opts.evolution ? last.keys : []);
      if (!keys.some(k => !seen.has(k))) {
        checkedSeq = seq;
        refreshAt = ms + RETRY_MS; // Some labels mature without a new event.
        return idle();
      }
      const until = new Date(ms + JST_MS).toISOString().slice(0, 10);
      const since = new Date(ms + JST_MS - 6 * DAY_MS).toISOString().slice(0, 10);
      const from = new Date(Date.parse(`${since}T00:00:00Z`) - JST_MS).toISOString();
      const to = new Date(ms + 1).toISOString();
      const tasks = (await store.listTasks(org.id, { includeCanceled: true })).filter((t) => !t.labels.includes(LABELS.review));
      const events = new Map(await Promise.all(tasks.map(async (t) => [t.id, await store.listEvents(t.id)] as const)));
      const { metrics } = measure(tasks, await store.listInitiatives(org.id), events, from, to, since, until);
      const j = await improveJudgment({
        store, org: opts.org, env: opts.env, stateDir: opts.stateDir,
        skillDir: opts.skillDir ?? templateDir(opts.env), orgDir, now: () => at,
        evolution: opts.evolution, evalModel: opts.evalModel, proposeModel: opts.model, project: opts.project,
      });
      const judgment = { scores: j.current.scores, proposal: j.proposal?.scores ?? null, skipped: j.skipped };
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${until}.json`), JSON.stringify({ metrics, judgment, filed: [j.filed, agents] }, null, 2));
      // Pending proposals must not consume the evidence that arrived while waiting for approval.
      if (j.skipped !== WAITING_FOR_APPROVAL) {
        writeFileSync(checkpoint + ".tmp", JSON.stringify({ at: ms, keys, evolution: !!opts.evolution }), { mode: 0o600 });
        renameSync(checkpoint + ".tmp", checkpoint);
      }
      checkedSeq = seq;
      refreshAt = ms + RETRY_MS;
      retryAt = 0;
      return { metrics, filed: [j.filed, agents].filter((x): x is string => x !== null), judgment };
    },
  };
}
