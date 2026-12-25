// What orgs/<org>/tools.json says the runner does for an org.
import { deliveryProblems, type DeliveryConfig } from "@swarm-board/cli";
import { SOURCE_NAMES, type Person, type SourceName } from "./intake-sources.ts";
import type { ChiefOfStaffOptions } from "./chief-of-staff.ts";
import type { SourceIntakeJob } from "./source-intake.ts";

export interface SlackIntakeJob {
  /** The person's Slack user id: whose mentions and DMs are read. */
  userId: string;
  /** Default 15 minutes. */
  everyMs?: number;
  model?: string;
  /** Project the filed tasks go to (an agent can only be started for a task with one). */
  project?: string;
  /** The line an agent's Slack message opens with (set from `slack.prefix`). */
  slackPrefix?: string;
  /** Who the person is (set from `intake.person`). */
  person?: Person;
  /** state.json of an earlier job that did the same reading: its Slack watermark and handled messages are read once. */
  legacyStateFile?: string;
}

export interface OrgConfig {
  /** `intakeTasks: true`: the Claude Code pane of a task an intake filed runs confined (sandbox.ts). Needs the
   * server's agent port (SWARM_BOARD_AGENT_PORT). `allowedDomains`: hosts its shell commands may also reach.
   * Off by default; macOS only. */
  sandbox?: { intakeTasks?: boolean; allowedDomains?: string[] };
  /** A browser profile the person signed in to once (agent-browser, docs/browser.md): an agent's pane drives it as the
   * person, except for a task an intake filed. `session`: the agent-browser session its panes share (default "swarm-board").
   * `playwrightProfile`: a second profile, signed in to once with playwright-cli, for recording and watched work. */
  browser?: { profile: string; session?: string; playwrightProfile?: string };
  /** Per project (repository folder name). `worktree: true`: each task runs in a git worktree of its own, made
   * from main as `<checkout>.wt/<identifier>`. The default is true for `systemProject` only. */
  projects?: Record<string, { worktree?: boolean }>;
  /** `idleMinutes`: an idle pane (no submit, no ask) is nudged after this (default 20); `afterNudgeMinutes`: stopped after this more (default 20). */
  runner?: {
    maxConcurrent?: number;
    agents?: string[];
    elsewhere?: string[];
    only?: string[];
    idleMinutes?: number;
    afterNudgeMinutes?: number;
    codexOnClaudeLimit?: boolean;
    claudeOnCodexLimit?: boolean;
    /** Local Ollama model used via Pi, with an optional tag. Omit to disable local text tasks. */
    localTextModel?: string;
    localReplyDrafts?: boolean;
    localBrowserUrls?: string[];
  };
  /** The Chief of Staff's model. `arrangeInbox: true`: the screen and the Slack DM show what waits on you in its order. Off by default.
   * `elsewhere: true`: the board with the Chief of Staff is on another machine; this one's runner only answers the org's Slack DM. */
  chiefOfStaff?: Pick<ChiefOfStaffOptions, "provider" | "model" | "fallback" | "arrangeInbox"> & { elsewhere?: boolean };
  /** The old name of `chiefOfStaff` (its model only), still read; `chiefOfStaff` wins where both say. */
  secretary?: Pick<ChiefOfStaffOptions, "provider" | "model" | "fallback">;
  triage?: { model?: string; perTick?: number };
  /** Folders that hold your repositories: a task's project is `<folder>/<project>`. Default `["~/src"]`. */
  projectRoots?: string[];
  /** Mail domains of your organisation: who counts as inside it (scheduling). Default: the person's own domain. */
  internalDomains?: string[];
  /** Weekly (Monday 09:00 Japan time): file the week's important decisions as candidates for gbrain `decisions/`. Off by default; needs the gbrain MCP server. */
  decisionsProposal?: { enabled?: boolean; model?: string };
  /** Daily: answered questions of the same kind (three or more) are filed as proposed decision rules. On by default. */
  ruleProposals?: { enabled?: boolean; model?: string };
  /** `import.command` prints initiatives as JSON (run at start, then hourly, in the org folder). `updates`: the weekly
   * draft of each Active initiative's update, for the person to approve (on unless `enabled: false`). */
  initiatives?: { import?: { command: string }; updates?: { enabled?: boolean; model?: string; hour?: number } };
  autoClose?: { enabled?: boolean; hours?: number[]; limit?: number; model?: string };
  slackIntake?: { enabled?: boolean } & Partial<SlackIntakeJob>;
  /** Which account each sign-in of the org is, by name and never with a secret. `github`: the agents' gh uses it. All of
   * them are listed as what to sign in to again when the org moves to another machine (cli/src/org-places.ts). */
  accounts?: Record<string, string>;
  /** `autoSend: true`: agents send internal Slack themselves, each message opening with `prefix`. Default false: each send needs the person's permission, else it stays a draft the person sends. */
  slack?: { autoSend?: boolean; prefix?: string };
  /** After the person approves an output with a send still to do: "send" = an agent sends it, "draft" = done unsent,
   * the person sends it. Per kind in `byKind`. Absent: send (`sb init` writes draft). Read by cli/src/delivery.ts. */
  delivery?: DeliveryConfig;
  /** The weekly crux review (Monday 08:00 Japan time): an agent diagnoses the week against the org's goals and proposes
   * at most three tasks in Triage. Off by default. `project`: the repository folder that holds the org's facts. */
  cruxReview?: { enabled?: boolean; hour?: number; project?: string };
  /** Activity-driven review (legacy hour is ignored): improves the judgement rules and the agents' skills and prompts. Off by default. */
  shapingReview?: { enabled?: boolean; evolution?: boolean; model?: string; hour?: number };
  /** Archive / reject comments with instructions become tasks (on by default). */
  commentOrders?: { enabled?: boolean; model?: string };
  /** The project (repository folder name) for tasks about swarm-board itself: system feedback and judgement-skill
   * proposals. Default: the folder name of the repository the runner runs from. */
  systemProject?: string;
  /** Intake per source (Gmail, GitHub, Apple Notes, Drive, Calendar): a source runs when listed under `sources`. */
  intake?: Partial<Omit<SourceIntakeJob, "source" | "everyMs">> & {
    sources?: Partial<Record<SourceName, { enabled?: boolean; everyMs?: number; model?: string }>>;
  };
}

export { isLocalInferenceModel as isLocalTextModel } from "./local-inference.ts";

function intakesFor(cfg: OrgConfig["intake"], problems: string[]): SourceIntakeJob[] {
  const { sources = {}, person, ...common } = cfg ?? {};
  if ("notion" in sources) problems.push("intake.sources.notion is no longer read (Notion is not an intake source): remove it from tools.json");
  const on = SOURCE_NAMES.filter((s) => sources[s] && sources[s].enabled !== false);
  if (!on.length) return [];
  if (!person?.name) {
    problems.push("intake.person.name is missing in tools.json: no source intake runs");
    return [];
  }
  return on.flatMap((source) => {
    if (source === "github" && !common.githubRepo) {
      problems.push("intake.githubRepo is missing in tools.json: the GitHub intake does not run");
      return [];
    }
    const { enabled: _, ...own } = sources[source]!;
    return [{ source, person, ...common, ...own }];
  });
}

/** The Chief of Staff's settings, from `chiefOfStaff` and the old `secretary` key. */
export const chiefOfStaffOf = (cfg: OrgConfig): NonNullable<OrgConfig["chiefOfStaff"]> => ({ ...cfg.secretary, ...cfg.chiefOfStaff });

/** The background jobs of one org, and what is wrong with the settings. */
export function jobsFor(cfg: OrgConfig) {
  const problems: string[] = [...deliveryProblems(cfg.delivery)];
  let slackIntake: SlackIntakeJob | null = null;
  if (cfg.slackIntake?.enabled) {
    const { enabled: _, userId, ...rest } = cfg.slackIntake;
    if (userId) slackIntake = { ...rest, userId, ...(cfg.slack?.prefix ? { slackPrefix: cfg.slack.prefix } : {}), ...(cfg.intake?.person?.name ? { person: cfg.intake.person } : {}) };
    else problems.push("slackIntake.userId is missing in tools.json: the Slack intake does not run");
  }
  const chiefOfStaff = chiefOfStaffOf(cfg);
  if (chiefOfStaff.provider === "codex" || chiefOfStaff.fallback?.provider === "codex") {
    problems.push("chiefOfStaff: codex cannot be held to the Chief of Staff's limits (which commands it runs), so claude answers: remove \"codex\" from tools.json");
  }
  if ("oneonone" in cfg) problems.push("oneonone is no longer part of swarm-board and is ignored: remove it from tools.json");
  return {
    autoClose: cfg.autoClose?.enabled ? { hours: cfg.autoClose.hours, limit: cfg.autoClose.limit, model: cfg.autoClose.model } : null,
    slackIntake,
    intakes: intakesFor(cfg.intake, problems),
    shapingReview: cfg.shapingReview?.enabled ? { ...(cfg.shapingReview.evolution === true ? { evolution: true } : {}), model: cfg.shapingReview.model, ...(cfg.systemProject ? { project: cfg.systemProject } : {}) } : null,
    commentOrders: cfg.commentOrders?.enabled === false ? null : { systemProject: cfg.systemProject, model: cfg.commentOrders?.model },
    initiativeDrafts: cfg.initiatives?.updates?.enabled === false ? null : { model: cfg.initiatives?.updates?.model, hour: cfg.initiatives?.updates?.hour },
    decisionsProposal: cfg.decisionsProposal?.enabled ? { model: cfg.decisionsProposal.model } : null,
    ruleProposals: cfg.ruleProposals?.enabled === false ? null : { model: cfg.ruleProposals?.model },
    cruxReview: cfg.cruxReview?.enabled ? { hour: cfg.cruxReview.hour, project: cfg.cruxReview.project } : null,
    problems,
  };
}
