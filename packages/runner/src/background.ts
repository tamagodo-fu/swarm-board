// Slow model jobs of the resident runner (worker J): drafting/judging Triage tasks,
// and (worker K) the twice-a-day auto close, in its own lane so its long run never holds up triage.
// They run beside the main tick, so a minutes-long claude -p never delays starting agents.
import { createFeedbackMonitor } from "./learning-feedback.ts";
import { join } from "node:path";
import type { Store } from "@swarm-board/core";
import { createAutoClose } from "./auto-close.ts";
import { createCommentOrders } from "./comment-orders.ts";
import { createCruxReview } from "./crux-review.ts";
import { createInitiativeDrafts } from "./initiative-drafts.ts";
import { claudeRuleProposer, createRuleProposals } from "./rule-proposal.ts";
import type { SlackIntakeJob } from "./org-config.ts";
import { createSlackIntake } from "./slack-intake.ts";
import { createSourceIntake, type SourceIntakeJob } from "./source-intake.ts";
import { scoreLine } from "./judgment-eval.ts";
import { createShapingReview } from "./shaping-review.ts";
import { run, type Env } from "./exec.ts";
import { ensureSbShim } from "./runner.ts";
import { createTriage } from "./triage.ts";

export interface BackgroundOptions {
  store: Store;
  org: string;
  env: Env;
  stateDir: string;
  triage?: { model?: string; perTick?: number };
  /** tools.json `projectRoots`: triage gives a task without a project one of these folders. */
  projectRoots?: readonly string[];
  /** Pick up the person's Slack mentions and DMs. */
  slackIntake?: SlackIntakeJob | null;
  /** Pick up the person's to-dos from Gmail, GitHub, Apple Notes, Drive, Calendar and Gemini meeting notes (one lane each). */
  intakes?: SourceIntakeJob[];
  /** Close tasks found finished outside, at 12:00 / 19:00 Japan time. */
  autoClose?: { hours?: number[]; limit?: number; model?: string } | null;
  /** Review new evidence from the person's handling. */
  shapingReview?: { evolution?: boolean; model?: string; project?: string } | null;
  /** File proposed decision rules from questions of the same kind (daily). */
  ruleProposals?: { model?: string } | null;
  /** Turn the person's archive / reject comments into tasks when they hold instructions. On unless null. */
  commentOrders?: { systemProject?: string; model?: string } | null;
  /** Draft each Active initiative's weekly update for the person. */
  initiativeDrafts?: { model?: string; hour?: number } | null;
  /** File the weekly crux review on Monday morning. */
  cruxReview?: { hour?: number; project?: string } | null;
  onAlert?: (message: string) => void;
  log?: (message: string) => void;
}

/** worker I's `sb rules search`. Null when it is missing or finds nothing. */
export function sbRulesSearch(stateDir: string, env: Env, org: string) {
  return async (text: string): Promise<string | null> => {
    const query = text.split("\n")[0]!.slice(0, 200);
    const sb = join(ensureSbShim(stateDir), "sb");
    const out = await run(sb, ["rules", "search", query, "--limit", "5"], { ...env, SWARM_BOARD_ORG: org }, { timeoutMs: 30_000 }).catch(() => "");
    return out.trim() || null;
  };
}

export function createBackground(opts: BackgroundOptions) {
  const log = opts.log ?? (() => undefined);
  const triage = createTriage({
    store: opts.store,
    org: opts.org,
    env: opts.env,
    stateDir: opts.stateDir,
    ...opts.triage,
    projectRoots: opts.projectRoots,
    rulesSearch: sbRulesSearch(opts.stateDir, opts.env, opts.org),
    onAlert: opts.onAlert,
  });
  const autoClose = opts.autoClose ? createAutoClose({ store: opts.store, org: opts.org, env: opts.env, stateDir: opts.stateDir, ...opts.autoClose, onAlert: opts.onAlert }) : null;
  const common = { store: opts.store, org: opts.org, env: opts.env, stateDir: opts.stateDir, onAlert: opts.onAlert };
  const intake = opts.slackIntake ? createSlackIntake({ ...common, ...opts.slackIntake }) : null;
  const monitor = opts.shapingReview?.evolution ? createFeedbackMonitor({ ...common, project: opts.shapingReview.project }) : null;
  const review = opts.shapingReview ? createShapingReview({ ...common, ...opts.shapingReview, onAgentTask: id => log("agent improvement: " + id) }) : null;
  const orders = opts.commentOrders === null ? null : createCommentOrders({ ...common, ...opts.commentOrders });
  const drafts = opts.initiativeDrafts ? createInitiativeDrafts({ ...common, ...opts.initiativeDrafts }) : null;
  const crux = opts.cruxReview ? createCruxReview({ store: opts.store, org: opts.org, env: opts.env, stateDir: opts.stateDir, ...opts.cruxReview }) : null;
  const ruleProposals = opts.ruleProposals
    ? createRuleProposals({ store: opts.store, org: opts.org, env: opts.env, stateDir: opts.stateDir, proposer: claudeRuleProposer({ env: opts.env, cwd: join(opts.stateDir, "rule-proposals", "work"), model: opts.ruleProposals.model }) })
    : null;
  let busy = false;

  /** A job in its own lane: skipped while its previous run is still going. Never throws. */
  function lane(name: string, tick: () => Promise<unknown>): () => void {
    let running = false;
    return () => {
      if (running) return;
      running = true;
      void tick()
        .catch((e: unknown) => opts.onAlert?.(`${name}: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => (running = false));
    };
  }
  const lanes = [
    lane("feedback monitor", async () => {
      const filed = await monitor?.tick();
      if (filed?.length) log("learning reviews: " + filed.join(", "));
    }),
    lane("auto close", async () => {
      const r = await autoClose?.tick();
      if (r && (r.closed.length || r.proposed.length)) log(`auto-close: ${JSON.stringify(r)}`);
    }),
    lane("Slack intake", async () => {
      const r = await intake?.tick();
      if (r?.messages) log(`slack-intake: ${JSON.stringify(r)}`);
    }),
    lane("shaping", async () => {
      const reviewed = await review?.tick();
      if (reviewed) {
        log(`shaping review: ${JSON.stringify({ metrics: reviewed.metrics, filed: reviewed.filed })}`);
        log(`judgment scores: ${scoreLine(reviewed.judgment.scores)}${reviewed.judgment.proposal ? ` / proposal: ${scoreLine(reviewed.judgment.proposal)}` : ""}${reviewed.judgment.skipped ? ` (${reviewed.judgment.skipped})` : ""}`);
      }
    }),
    ...(opts.intakes ?? []).map((job) => {
      const intake = createSourceIntake({ ...common, ...job });
      return lane(`${job.source} intake`, async () => {
        const r = await intake.tick();
        if (r?.items) log(`intake: ${JSON.stringify(r)}`);
      });
    }),
    lane("initiative updates", async () => {
      const drafted = await drafts?.tick();
      if (drafted?.length) log(`initiative drafts: ${JSON.stringify(drafted)}`);
    }),
    lane("crux review", async () => {
      const filed = await crux?.tick();
      if (filed) log(`crux review: ${filed}`);
    }),
    lane("rule proposals", async () => {
      const filed = await ruleProposals?.tick();
      if (filed) log(`rule proposal: ${filed}`);
    }),
    lane("comment orders", async () => {
      const filed = await orders?.tick();
      if (filed?.length) log(`comment-orders: ${JSON.stringify(filed)}`);
    }),
  ];

  return {
    triage,
    /** Starts one round unless the previous one is still running. Never throws. */
    kick(): void {
      for (const kick of lanes) kick();
      if (busy) return;
      busy = true;
      void (async () => {
        const judged = await triage.draft();
        if (judged.length) log(`triage: ${JSON.stringify(judged)}`);
      })()
        .catch((e: unknown) => opts.onAlert?.(`background: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => (busy = false));
    },
  };
}
