// The weekly shaping review (worker O): due every Wednesday morning (Japan time); a week whose Wednesday was
// missed (the machine slept, the review is new) is run on the first tick after. Count how triage's judgements
// and each pane model did, then improve the judgement skill (judgment-loop.ts):
// score it on the person's handling, and file one Triage task with a rewrite only when the rewrite scores higher.
// Then file one task to improve the agents' skills and prompts from what the person said (agent-improve.ts).
// Nothing here changes a rule, skill or prompt by itself; the person's go does.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { initiativeKeyOf, type Initiative, type Store, type Task, type TaskEvent } from "@swarm-board/core";
import { fileAgentImprovement } from "./agent-improve.ts";
import type { Env } from "./exec.ts";
import { improveJudgment, type ImproveResult } from "./judgment-loop.ts";
import { orgJudgmentDir, templateDir } from "./judgment-skill.ts";
import { scoreLine } from "./judgment-eval.ts";
import { LABELS } from "./shape.ts";
import { REPO_NAME } from "./workdir.ts";

export interface ShapingReviewOptions {
  store: Store;
  org: string;
  env: Env;
  stateDir: string;
  /** Model that writes the skill's rewrite (default sonnet); the cases are judged again on `evalModel` (default haiku). */
  model?: string;
  evalModel?: string;
  /** The judgement template folder (default: the shipped one, or SWARM_BOARD_JUDGMENT_DIR). */
  skillDir?: string;
  /** tools.json `systemProject`: project of the proposal task (default: the runner's repository folder name). */
  project?: string;
  /** Hour (Japan time) on Wednesday. Default 10. */
  hour?: number;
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
const WEDNESDAY = 3;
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
  const hour = opts.hour ?? 10;
  const tokensOf = claudeSessionTokens(opts.env.HOME ?? "");
  const dir = join(opts.stateDir, "shaping", "reviews", opts.org);
  // a failed review leaves no file: without a pause every runner tick would pay for the model calls again
  let retryAt = 0;

  /** The latest Wednesday (Japan time, YYYY-MM-DD) whose hour has come. */
  function dueWednesday(at: Date): string {
    const jst = new Date(at.getTime() + JST_MS - hour * 3600_000);
    const back = (jst.getUTCDay() + 7 - WEDNESDAY) % 7;
    return new Date(jst.getTime() - back * DAY_MS).toISOString().slice(0, 10);
  }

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
    /** Runs the due week's review once. Null when it is done, or a failure is waiting to be retried. */
    async tick(): Promise<ReviewResult | null> {
      const until = dueWednesday(now());
      if (existsSync(join(dir, `${until}.json`)) || now().getTime() < retryAt) return null;
      retryAt = now().getTime() + RETRY_MS;
      const org = await store.getOrg(opts.org);
      if (!org) throw new Error(`org not found: ${opts.org}`);
      const since = new Date(Date.parse(`${until}T00:00:00Z`) - 7 * DAY_MS).toISOString().slice(0, 10);
      const from = new Date(Date.parse(`${since}T00:00:00Z`) - JST_MS).toISOString();
      const to = new Date(Date.parse(`${until}T00:00:00Z`) + DAY_MS - JST_MS).toISOString();
      const tasks = (await store.listTasks(org.id, { includeCanceled: true })).filter((t) => !t.labels.includes(LABELS.review));
      const events = new Map(await Promise.all(tasks.map(async (t) => [t.id, await store.listEvents(t.id)] as const)));
      const { metrics } = measure(tasks, await store.listInitiatives(org.id), events, from, to, since, until);
      const orgDir = orgJudgmentDir(opts.env, org.key);
      const improveAgents = (note: string) =>
        fileAgentImprovement({ store, org: opts.org, project: opts.project ?? REPO_NAME, orgDir: orgDir && dirname(orgDir), now }, [note]);
      let j: ImproveResult;
      try {
        j = await improveJudgment({
          store,
          org: opts.org,
          env: opts.env,
          stateDir: opts.stateDir,
          skillDir: opts.skillDir ?? templateDir(opts.env),
          orgDir,
          now,
          evalModel: opts.evalModel,
          proposeModel: opts.model,
          project: opts.project,
        });
      } catch (e) {
        // the two improvements do not wait on each other; this one is retried, and the open task is not doubled
        await improveAgents(`判断の規則の採点は失敗した(1 時間後にやり直す): ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
        throw e;
      }
      const agents = await improveAgents(
        `判断の規則の点数: ${scoreLine(j.current.scores)}。${j.filed ? `改善案を ${j.filed} に起票した` : `改善案は起票していない: ${j.skipped}`}`,
      );
      const judgment = { scores: j.current.scores, proposal: j.proposal?.scores ?? null, skipped: j.skipped };
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${until}.json`), JSON.stringify({ metrics, judgment, filed: [j.filed, agents] }, null, 2));
      return { metrics, filed: [j.filed, agents].filter((x): x is string => x !== null), judgment };
    },
  };
}
