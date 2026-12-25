// The runner: on each tick, returns expired tasks to Todo and starts claimable ones.
import { runsHere } from "./machine.ts";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SwarmBoardError, type ClaimResult, type Org, type Store, type Task, type TaskEvent } from "@swarm-board/core";
import { ERRAND_LABEL, FROM_CHIEF_OF_STAFF_LABEL, listTaskFiles, orgSkillExtra, writeRunVars, resumeOrFresh, NOW_LABEL, PROPOSAL_LABEL, writeStartQueue, type QueueRun } from "@swarm-board/cli";
import type { Env } from "./exec.ts";
import type { Person } from "./intake-sources.ts";
import { createHerdr, type Herdr, type HerdrPlace } from "./herdr.ts";
import { writeClaudeSettings } from "./hooks-settings.ts";
import { relayLateAnswers } from "./late-answers.ts";
import { relayRemoteComments } from "./remote-comments.ts";
import { claudeWorkersHeld, heldUntil } from "./model-limits.ts";
import { EXPLORE_LABEL } from "./triage.ts";
import { choosePaneModel, launchedLine, DEFAULT_EFFORT, EFFORT_LINE, MODEL_LINE, type PaneModel, type PaneModelChoice } from "./pane-model.ts";
import { createPaneWatch, modelAvailable, stalledAlert, type StallOptions } from "./pane-watch.ts";
import { paneCommand, splitSecrets } from "./pane-secrets.ts";
import { copilotGuardProblem, copilotHooked } from "./copilot-guard.ts";
import { cursorGuardInstalled } from "./cursor-guard.ts";
import { COPILOT_MODELS, CURSOR_MODELS, DEFAULT_AGENTS, launchFor } from "./profiles.ts";
import { isSplitParent } from "./shape.ts";
import { createPaneTalk } from "./pane-talk.ts";
import { recordRunOutputs } from "./run-outputs.ts";
import { handoverLines } from "./handover-prompt.ts";
import { recordFallbacks, recordSession, resumableSession } from "./resume.ts";
import { changedSince, resumePrompt } from "./resume-prompt.ts";
import { agentPrompt, feedbackSinceSubmission, goCommentOf, slackRepliesSinceSubmission, sendWithdrawn } from "./prompt.ts";
import { createChatTab, WORKSPACE } from "./chief-of-staff-tab.ts";
import { closeEarlierTabs, closeFinishedTabs, forgetTab, hasTab, rememberTab, tabOfRun } from "./tabs.ts";
import { createProjectChooser } from "./project-choice.ts";
import { choreDir, DEFAULT_PROJECT_ROOTS, projectDir, REPO_NAME } from "./workdir.ts";
import { ensureWorktree, removeDoneWorktrees } from "./worktree.ts";
import type { OrgConfig } from "./org-config.ts";
import { confinedLaunch, fromIntake, removeClosedPanes } from "./sandbox.ts";
import { INTAKE_ACTOR } from "./ledger-cases.ts";
import { LocalSkillError, skillBody, skillRequest } from "./local-skills.ts";
import { localRequest, runLocalText } from "./local-text.ts";
import { allowedReplyOrigin, localReplyRequest } from "./local-reply.ts";
import { localBrowserUrl, readLocalBrowserPage } from "./local-browser.ts";

export interface RunnerOptions {
  /** Keep the Chief of Staff's chat tab in the swarm-board workspace (the resident runner turns it on). */
  chiefOfStaffTab?: boolean;
  store: Store;
  /** Org id or key. */
  org: string;
  /** Environment of the runner. PATH finds herdr/claude/codex; SWARM_BOARD_DB / _DATABASE_URL are passed to panes. */
  env: Env;
  /** Where the runner keeps its own files (hook settings). */
  stateDir: string;
  /** Root of `orgs/<org>/` (instructions.md, context/, tools.json). */
  orgsDir?: string;
  /** Agent guide handed to every agent. */
  agentGuide?: string;
  /** The person's Slack user id, for the kind procedures. */
  slackUserId?: string;
  /** tools.json `slack.autoSend`: agents may send internal Slack themselves. Off = Slack stops at a draft. */
  slackAutoSend?: boolean;
  /** The account the org's agents use GitHub as (tools.json `accounts.github`). */
  githubAccount?: string;
  /** tools.json `slack.prefix`: the line such a message opens with. */
  slackPrefix?: string;
  /** tools.json `projectRoots`: where a task's project directory is looked for. */
  projectRoots?: readonly string[];
  /** tools.json `intake.person`, for the kind procedures. */
  person?: Person;
  /** tools.json `internalDomains`, for the kind procedures. */
  internalDomains?: readonly string[];
  /** tools.json `decisionsProposal.enabled`: the agent of that task gets the gbrain writing rules. */
  decisionsProposal?: boolean;
  /** tools.json `systemProject`: its agents get the rules for changing swarm-board itself. Default: this repository's folder name. */
  systemProject?: string;
  /** tools.json `projects`. */
  projects?: OrgConfig["projects"];
  /** tools.json `sandbox`. */
  sandbox?: OrgConfig["sandbox"];
  /** tools.json `browser`. */
  browser?: OrgConfig["browser"];
  /** The OS the panes run on. Default: this process's. */
  platform?: string;
  /** Default assignment order when a task has no delegate. */
  agents?: readonly string[];
  /** tools.json `runner.elsewhere`: delegates and projects another machine's runner takes. Their tasks wait in Todo for it:
   * this runner never starts them, and neither watches their panes nor counts them against its slots. */
  elsewhere?: readonly string[];
  /** tools.json `runner.only`, on that other machine: the delegates and projects it takes, and nothing else. It starts them
   * with the agents of `agents` (a delegate named here is a machine's name, not an agent), and does no org-wide work. */
  only?: readonly string[];
  /** While Claude Code is usage-limited, start eligible tasks on Codex, then on Grok. Return along that chain as each limit lifts. */
  codexOnClaudeLimit?: boolean;
  /** tools.json `runner.claudeOnCodexLimit`: while Codex is on its limit, its tasks start on Claude Code. */
  claudeOnCodexLimit?: boolean;
  /** Max tasks running at once in this org. Default 4. */
  maxConcurrent?: number;
  /** Optional local model for short self-contained text tasks. */
  localTextModel?: string;
  localReplyDrafts?: boolean;
  localBrowserUrls?: readonly string[];
  herdr?: Herdr;
  /** Clock for lease expiry checks (tests share the store's fake clock). */
  now?: () => Date;
  /** Called with a human-readable alert (API key found, launch failed…). */
  onAlert?: (message: string) => void;
  /** When an idle pane is nudged and then stopped (tools.json `runner.idleMinutes` / `runner.afterNudgeMinutes`). */
  stalled?: StallOptions;
}

export interface Started {
  task: string;
  agent: string;
  workspace: string;
  tab: string;
  pane: string;
  sessionId: string | null;
}

export interface TickReport {
  stopped: null | "anthropic_api_key";
  expired: string[];
  /** On Hold tasks whose day came, moved back to Todo. */
  resumed: string[];
  /** Leases renewed because their agent is still alive in its pane (it did not heartbeat). */
  kept: string[];
  /** Runs the runner stopped (back to Todo): on a usage limit, or idle without submitting or asking. */
  stalled: Array<{ task: string; reason: "limit" | "idle" }>;
  /** Idle panes asked once to submit, ask or go on. */
  nudged: string[];
  /** Panes held by a dialog the board does not know, told to the person in the Chief of Staff's conversation. */
  blocked: string[];
  /** Ask ids whose late answer was typed into the agent's session. */
  relayed: string[];
  /** Tasks that got what was said in their pane as comments (pane-talk.ts). */
  talk: string[];
  /** Tasks that got a finished run's final output as the agent's comment (runs that ended without sb submit). */
  outputs: string[];
  /** herdr tabs closed because their run is over (submitted, expired, stopped, Done / Canceled), unless it waits on the human. */
  closed: string[];
  started: Started[];
  localStarted: string[];
  skipped: Array<{ task: string; reason: "capacity" | "no_project_dir" | "launch_failed" | "model_limit" | "elsewhere" }>;
}

/** A task whose runs ended this many times within the window is held instead of started again. */
const RESTART_LIMIT = 3;
const RESTART_WINDOW_MS = 3_600_000;
const RUNNER = { kind: "system", name: "runner" } as const;
const LOCAL_AGENT = "local-text";
// Each inference starts an Ollama server. Share one slot across the orgs in this runner process.
let localInUse = false;

type LocalWork =
  | { kind: "text" | "reply"; request: string }
  | { kind: "browser"; url: string; question: string; requirements: string; allowedUrls: readonly string[] };

function browserWork(task: Task, allowedUrls: readonly string[]): LocalWork | null {
  const url = localBrowserUrl(task.description);
  const question = task.description.split(/\r?\n/).slice(1).join("\n").trim() || task.title.trim();
  if (!url || !allowedUrls.includes(url) || question.length > 1000 || task.project || task.parentId || task.output ||
    task.sendPermitted || task.drafting || task.heldByHand || task.labels.length || task.attachments.length ||
    task.premises.length || task.children.length || task.relations.length || (task.estimate != null && task.estimate !== 1)) return null;
  const definition = task.definition;
  const requirements = definition ? [definition.outcome, ...definition.acceptance].join("\n") : "";
  if (definition && (requirements.length > 400 ||
    !/^(?:テキスト|本文|文章|plain text|text)$/i.test(definition.deliverableForm.trim()))) return null;
  return { kind: "browser", url, question, requirements, allowedUrls };
}

function localHistory(task: Task, events: TaskEvent[], work: LocalWork): boolean {
  const created = events.find((event) => event.type === "created");
  if (created?.actor.kind !== "human" && created?.actor.kind !== "system") return false;
  if (work.kind === "reply" && !allowedReplyOrigin(task, created)) return false;
  if (work.kind === "browser" && created.actor.kind !== "human") return false;
  if (work.kind === "text" && created.actor.kind === "system" && INTAKE_ACTOR.test(created.actor.name)) return false;
  return !events.some((event) => {
    const body = event.body.trim();
    const triage = event.actor.kind === "system" && event.actor.name === "triage";
    if (event.type === "feedback" || event.type === "rejected" || event.type === "submitted" || event.type === "claimed") return true;
    if (event.actor.kind === "human" && event.type !== "created" && body) return true;
    if (event.type === "approved_definition") return !!body && !triage;
    if (event.type !== "comment" || !body) return false;
    // Triage writes informational comments and a default Sonnet line for ordinary work.
    const model = MODEL_LINE.exec(body)?.[1];
    return !triage || EFFORT_LINE.test(body) || (!!model && model !== "sonnet");
  });
}

const PASSED_ENV = ["SWARM_BOARD_DB", "SWARM_BOARD_DATABASE_URL", "SWARM_BOARD_PG_SCHEMA", "SWARM_BOARD_ONLY_ORG", "SWARM_BOARD_ORGS_DIR"] as const;

const SB_BIN = fileURLToPath(new URL("../../cli/src/bin.ts", import.meta.url));

/** Writes `<stateDir>/bin/sb` (and `swarm-board`) so a pane can run sb without a global install. Returns the dir. */
export function ensureSbShim(stateDir: string, nodeBin = process.execPath): string {
  const dir = join(stateDir, "bin");
  mkdirSync(dir, { recursive: true });
  const script = `#!/bin/sh\nexec ${JSON.stringify(nodeBin)} ${JSON.stringify(SB_BIN)} "$@"\n`;
  for (const name of ["sb", "swarm-board"]) {
    writeFileSync(join(dir, name), script);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

/** Variables every pane of the org gets: the org, the ledger, the state dir and a PATH with sb. */
export function orgVars(env: Env, stateDir: string, orgKey: string): Record<string, string> {
  const vars: Record<string, string> = { SWARM_BOARD_ORG: orgKey, SWARM_BOARD_STATE_DIR: stateDir };
  for (const k of PASSED_ENV) if (env[k]) vars[k] = env[k]!;
  vars.PATH = [ensureSbShim(stateDir), env.PATH].filter(Boolean).join(":");
  return vars;
}

/** agent-browser's variables for a pane that may drive the person's signed-in browser. Page text comes fenced, as data.
 * With `playwrightProfile`, playwright-cli's too: its snapshots and recordings go to `<stateDir>/browser-output/<task>`
 * (owner-only), not the worktree it runs in. */
function browserOf(cfg: OrgConfig["browser"], home: string, stateDir: string, task: Task): { session: string; playwright: boolean; vars: Record<string, string> } | undefined {
  if (!cfg?.profile) return undefined;
  const session = cfg.session || "swarm-board";
  const expand = (p: string) => p.replace(/^~(?=\/)/, home);
  const vars: Record<string, string> = { AGENT_BROWSER_SESSION: session, AGENT_BROWSER_PROFILE: expand(cfg.profile), AGENT_BROWSER_CONTENT_BOUNDARIES: "1" };
  if (cfg.playwrightProfile) {
    const output = join(stateDir, "browser-output");
    mkdirSync(output, { recursive: true, mode: 0o700 });
    chmodSync(output, 0o700);
    Object.assign(vars, {
      PLAYWRIGHT_CLI_SESSION: session,
      PLAYWRIGHT_MCP_USER_DATA_DIR: expand(cfg.playwrightProfile),
      PLAYWRIGHT_MCP_OUTPUT_DIR: join(output, task.identifier.toLowerCase()),
    });
  }
  return { session, playwright: !!cfg.playwrightProfile, vars };
}

export function createRunner(opts: RunnerOptions) {
  const { store, env } = opts;
  const herdr = opts.herdr ?? createHerdr(env);
  const agents = opts.agents ?? DEFAULT_AGENTS;
  const maxConcurrent = opts.maxConcurrent ?? 4;
  const alert = opts.onAlert ?? (() => undefined);
  const home = env.HOME ?? "";
  const now = opts.now ?? (() => new Date());
  /** Whether the task is this runner's to start and to watch: the other machine's are not, by delegate or project. */
  const mine = (task: Task): boolean => runsHere(task, opts);
  const paneWatch = createPaneWatch(store, herdr, opts.stateDir, opts.stalled, mine);
  const paneTalk = createPaneTalk(store, { claudeProjectsDir: join(home, ".claude", "projects"), now });
  const chooseProject = createProjectChooser({ store, env, stateDir: opts.stateDir, projectRoots: opts.projectRoots });
  let localRun: Promise<void> | undefined;

  async function settleLocal(): Promise<void> {
    await localRun;
  }

  async function finishLocal(claim: ClaimResult, work: LocalWork, model: string): Promise<void> {
    const { task, run } = claim;
    const ref = { runId: run.id };
    try {
      const events = await store.listEvents(task.id);
      const claimed = events.find((event) => event.type === "claimed" && event.data.runId === run.id);
      if (!claimed || events.at(-1)?.seq !== claimed.seq || listTaskFiles(opts.stateDir, task.id).length) {
        throw new SwarmBoardError("conflict", "task changed");
      }
      const selected = skillRequest(task.title);
      const skill = selected ? skillBody(home, task.project, opts.projectRoots, selected.name) : null;
      let request: string;
      let note = "ローカルモデルで作成しました。";
      if (work.kind === "browser") {
        const page = await readLocalBrowserPage(work.url, work.allowedUrls);
        request = JSON.stringify({ operation: "answer-browser-read", question: work.question, requirements: work.requirements, text: page.text });
        note = "公開ページを参照し、ローカルモデルで作成しました。\n" + work.url;
      } else {
        request = work.request;
        if (work.kind === "reply") note = "ローカルモデルで返信の下書きを作成しました。送信は行っていません。";
      }
      const body = skill ? await runLocalText(request, model, skill) : await runLocalText(request, model);
      if (listTaskFiles(opts.stateDir, task.id).length) throw new SwarmBoardError("conflict", "task files changed");
      await store.submitForReview(task.id, LOCAL_AGENT, {
        output: { body },
        noSlackDraft: "ローカルモデルは文面を作るだけ",
        note,
        expectedRevision: { version: task.version, eventSeq: claimed.seq },
      }, ref);
    } catch (err) {
      if (err instanceof SwarmBoardError && err.code === "lease_not_held") return;
      const failure = err instanceof LocalSkillError ? "指定したスキルの場所、名前、サイズを確認してください。" : err instanceof SwarmBoardError && err.code === "conflict"
        ? "処理中にタスクが変わったため、ローカル処理を取り消しました。"
        : "ローカル処理に失敗しました。";
      const reason = failure + (work.kind === "browser"
        ? "タスクの URL と許可リストを確認してください。ペインで続ける場合は Browser-Read: の行を削除して担当エージェントを指定してください。"
        : "続けるには担当エージェントを指定してください。");
      alert(`${task.identifier}: ${reason}`);
      try {
        await store.agentMove(task.id, "Backlog", { agent: LOCAL_AGENT, run: ref, reason });
      } catch (moveError) {
        if (!(moveError instanceof SwarmBoardError && moveError.code === "lease_not_held")) {
          alert(`${task.identifier}: ローカル処理の失敗後にタスクを保留できませんでした。`);
        }
      }
    }
  }

  async function tryLocal(task: Task, report: TickReport): Promise<"started" | "skipped" | "normal"> {
    const browserUrls = opts.localBrowserUrls;
    const browser = browserUrls !== undefined && task.description.startsWith("Browser-Read:");
    const blockedBrowser = () => {
      if (!browser) return "normal" as const;
      report.skipped.push({ task: task.identifier, reason: "launch_failed" });
      return "skipped" as const;
    };
    // An interrupted run may have expired back to Todo. An explicit assignment can take it up.
    if (!task.delegate && !task.output && task.runs.some((run) => run.agent === LOCAL_AGENT)) {
      report.skipped.push({ task: task.identifier, reason: "launch_failed" });
      return "skipped";
    }
    const model = opts.localTextModel;
    if (!model || task.delegate || task.runs.length || task.state.name !== "Todo") return blockedBrowser();
    const selected = skillRequest(task.title);
    // The project only scopes the selected instructions. It grants no workspace access.
    const input = selected ? { ...task, title: selected.title, project: null } : task;
    let work: LocalWork | null = null;
    if (browser) {
      if (Array.isArray(browserUrls)) work = browserWork(input, browserUrls);
    } else {
      const reply = opts.localReplyDrafts === true ? localReplyRequest(input) : null;
      const request = reply ?? localRequest(input);
      if (request) work = { kind: reply ? "reply" : "text", request };
    }
    if (!work) return blockedBrowser();
    try {
      if (listTaskFiles(opts.stateDir, task.id).length) return blockedBrowser();
      const events = await store.listEvents(task.id);
      const lastEvent = events.at(-1);
      if (!lastEvent || (selected && events.find((event) => event.type === "created")?.actor.kind !== "human") ||
        !localHistory(input, events, work) || (work.kind !== "reply" && await fromIntake(store, task))) {
        return blockedBrowser();
      }
      if (localInUse) {
        report.skipped.push({ task: task.identifier, reason: "capacity" });
        return "skipped";
      }
      localInUse = true;
      const claim = await store.claimTask(task.id, {
        agent: LOCAL_AGENT,
        defaultDelegate: null,
        expectedRevision: { version: task.version, eventSeq: lastEvent.seq },
      }).catch((error: unknown) => {
        localInUse = false;
        throw error;
      });
      localRun = finishLocal(claim, work, model).finally(() => {
        localInUse = false;
        localRun = undefined;
      });
      report.localStarted.push(task.identifier);
      return "started";
    } catch {
      alert(`${task.identifier}: ローカル処理を開始できませんでした。`);
      report.skipped.push({ task: task.identifier, reason: "launch_failed" });
      return "skipped";
    }
  }

  /** The task with the project its content points to. A failed judgement never keeps it from starting. */
  async function withProject(org: Org, task: Task): Promise<Task> {
    if (task.project) return task;
    try {
      const project = await chooseProject(task, org.key, await store.listEvents(task.id));
      return project ? (await store.getTask(task.id))! : task;
    } catch (err) {
      alert(`${task.identifier}: could not judge its project, starting without one: ${err instanceof Error ? err.message : String(err)}`);
      return task;
    }
  }

  async function resolveOrg(): Promise<Org> {
    const org = await store.getOrg(opts.org);
    if (!org) throw new Error(`org not found: ${opts.org}`);
    return org;
  }

  /** The tasks whose run takes a slot. An agent that only waits for the human's answer holds its tab, not a slot: new work still starts. */
  async function slotHolders(orgId: string): Promise<Task[]> {
    const busy = await store.listTasks(orgId, { states: ["In Progress"] });
    const waiting = new Set((await store.listOpenAsks(orgId)).map((a) => a.taskId));
    return busy.filter((t) => t.lease && !waiting.has(t.id) && mine(t));
  }

  function countByAgent(holders: Task[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const t of holders) counts.set(t.lease!.agent, (counts.get(t.lease!.agent) ?? 0) + 1);
    return counts;
  }

  /** What runs and what waits, for the screen, Slack and the Chief of Staff (`<stateDir>/queue/<org>.json`). */
  async function writeQueue(org: Org, skipped: TickReport["skipped"], line: Task[]): Promise<void> {
    const running: QueueRun[] = (await slotHolders(org.id)).map((t) => {
      const run = t.runs.find((r) => r.id === t.lease!.runId);
      return { taskId: t.id, identifier: t.identifier, agent: t.lease!.agent, tab: tabOfRun(opts.stateDir, t.lease!.runId), workspace: run?.herdrWorkspace ?? null };
    });
    const reasons = new Map(skipped.map((s) => [s.task, s.reason]));
    const waiting = line.filter((t) => reasons.has(t.identifier)).map((t, i) => ({ taskId: t.id, identifier: t.identifier, position: i + 1, reason: reasons.get(t.identifier)! }));
    try {
      writeStartQueue(opts.stateDir, { org: org.key, at: now().toISOString(), maxConcurrent, projectRoots: opts.projectRoots ?? DEFAULT_PROJECT_ROOTS, running, waiting });
    } catch (err) {
      alert(`could not write the start line: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Its tasks run in a worktree of their own. A judgement-rules proposal changes no code, so it needs none. */
  const usesWorktree = (task: Task) =>
    !task.labels.includes(PROPOSAL_LABEL) &&
    !!task.project &&
    (opts.projects?.[task.project]?.worktree ?? task.project === (opts.systemProject ?? REPO_NAME));

  /** The task's delegate, else the least busy agent in the default order. Without the guard hook the order leaves out
   * the Cursor and Copilot executors: a claim would put one's name on the task, and every later start would fail the same way.
   * Null: no executor is left. */
  function pickAgent(task: Task, counts: Map<string, number>): string | null {
    if (task.delegate && !opts.only?.includes(task.delegate)) return task.delegate;
    const usable = agents.filter((a) => (!(a in CURSOR_MODELS) || cursorGuardInstalled(home)) && (!(a in COPILOT_MODELS) || copilotHooked(home)));
    return usable.sort((a, b) => (counts.get(a) ?? 0) - (counts.get(b) ?? 0))[0] ?? null;
  }

  // The chat is Claude Code: an org that runs only other agents (codex only, say) gets no chat tab.
  const chatTab = opts.chiefOfStaffTab && (opts.agents ?? DEFAULT_AGENTS).includes("claude-code")
    ? createChatTab({ store, herdr, stateDir: opts.stateDir, env, vars: (key) => orgVars(env, opts.stateDir, key), projectRoots: opts.projectRoots, codexOnClaudeLimit: opts.codexOnClaudeLimit, now, alert })
    : null;

  /** A tab named after the task, in the one `swarm-board` workspace (made if missing, with a tab that shows the Chief of Staff). */
  async function openTab(task: Task, cwd: string, vars: Record<string, string>): Promise<HerdrPlace> {
    const existing = (await herdr.listWorkspaces()).find((w) => w.label === WORKSPACE);
    if (existing) return herdr.createTab({ workspace: existing.workspace, cwd, label: task.identifier, env: vars });
    const place = await herdr.createWorkspace({ cwd, label: WORKSPACE, env: vars });
    await herdr.renameTab(place.tab, task.identifier);
    return place;
  }

  /** The human asked the Chief of Staff for it: say in the conversation where its agent started. */
  async function sayWhereItRuns(org: Org, task: Task, s: Started): Promise<void> {
    const [who, done] = task.labels.includes(ERRAND_LABEL) ? ["worker", "終わる"] : ["dev", "直し終わる"];
    const body = `${task.identifier} の ${who} を起こしました(herdr の workspace ${WORKSPACE} の tab「${task.identifier}」、${s.tab})。${done}と Inbox にレビュー待ちで届きます。`;
    await store.addOrgMessage(org.id, { author: "chief-of-staff", body, refs: [task.identifier] }).catch((err: unknown) => {
      alert(`${task.identifier}: could not say where its agent started: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  async function start(org: Org, task: Task, agent: string, dir: string, model: PaneModelChoice | null, confined: boolean, defaultDelegate: string): Promise<Started> {
    const claim: ClaimResult = await store.claimTask(task.id, { agent, defaultDelegate });
    let place: HerdrPlace | null = null;
    const varsFile = join(opts.stateDir, "launch", `${claim.run.id}.vars.sh`);
    try {
      if (agent in CURSOR_MODELS && !cursorGuardInstalled(home)) {
        throw new Error(`${agent}: the guard hook is not in ~/.cursor/hooks.json (see swarm-board-setup), so nothing would hold its sends`);
      }
      const vars: Record<string, string> = { ...orgVars(env, opts.stateDir, org.key), SWARM_BOARD_TASK: task.id, SWARM_BOARD_RUN: claim.run.id, SWARM_BOARD_AGENT: agent };
      if (opts.slackAutoSend) vars.SWARM_BOARD_SLACK_AUTO_SEND = "1";
      if (opts.slackPrefix) vars.SWARM_BOARD_SLACK_PREFIX = opts.slackPrefix;
      // Text other people wrote (an intake's) never gets the person's signed-in browser, confined or not.
      const browser = opts.browser && !confined && !(await fromIntake(store, task)) ? browserOf(opts.browser, home, opts.stateDir, task) : undefined;
      if (browser) Object.assign(vars, browser.vars);
      const { open, secret } = splitSecrets(vars);
      writeRunVars(opts.stateDir, claim.run.id, open, secret);
      await closeEarlierTabs(herdr, opts.stateDir, task, alert);
      const worktree = usesWorktree(task) ? await ensureWorktree(env, opts.stateDir, dir, task) : undefined;
      // The folder's own settings count too, so this waits for the worktree.
      const unheld = agent in COPILOT_MODELS ? copilotGuardProblem(home, worktree?.path ?? dir) : null;
      if (unheld) throw new Error(`${agent}: ${unheld} (see swarm-board-setup), so nothing would hold its sends`);
      place = await openTab(task, worktree?.path ?? dir, open);
      rememberTab(opts.stateDir, { tab: place.tab, taskId: task.id, runId: claim.run.id });
      const events = await store.listEvents(task.id);
      const { output } = claim.task;
      const approved = output?.send && (await store.checkGrant(task.id, "output", output)).ok;
      const approvedSend = approved ? output.send : undefined;
      const withdrawnSend = !approved && sendWithdrawn(claim.task, events);
      const cwd = worktree?.path ?? dir;
      const earlier = resumableSession({ env, stateDir: opts.stateDir, task: claim.task, runId: claim.run.id, agent, cwd, confined });
      const marker = recordSession(opts.stateDir, claim.run.id, { cwd, confined });
      const files = listTaskFiles(opts.stateDir, task.id);
      const resume = earlier && {
        sessionId: earlier.sessionId,
        prompt: resumePrompt({
          task: claim.task,
          events,
          since: earlier.since,
          files: confined ? [] : files,
          approvedSend,
          withdrawnSend,
          // A confined pane is given no guide or org files, so it has none to read again.
          changedGuides: confined
            ? []
            : changedSince(
                [
                  opts.agentGuide,
                  orgSkillExtra(opts.orgsDir, org.key, "swarm-board-work")?.file,
                  opts.orgsDir && join(opts.orgsDir, org.key.toLowerCase(), "instructions.md"),
                ],
                earlier.since,
              ),
        }),
        marker,
      };
      const prompt = agentPrompt({
        org,
        claim,
        approvedSend,
        withdrawnSend,
        orgsDir: opts.orgsDir,
        agentGuide: opts.agentGuide,
        slackUserId: opts.slackUserId,
        slackAutoSend: opts.slackAutoSend,
        slackPrefix: opts.slackPrefix,
        githubAccount: opts.githubAccount,
        internalDomains: opts.internalDomains,
        person: opts.person,
        decisionsProposal: opts.decisionsProposal,
        systemProject: opts.systemProject ?? REPO_NAME,
        worktree,
        choreDir: task.project ? undefined : dir,
        feedback: feedbackSinceSubmission(events),
        comments: handoverLines(events),
        goComment: goCommentOf(events),
        slackReplies: slackRepliesSinceSubmission(events),
        confined,
        files,
        browserSession: browser?.session,
        playwrightCli: browser?.playwright,
      });
      const paneLaunch = (): { command: string; sessionId: string | null; freshSessionId?: string | null } => {
        const input = { claudeSettings: writeClaudeSettings(join(opts.stateDir, "claude-settings.json")), vars: open, model: model?.model, effort: model?.effort };
        const fresh = launchFor(agent, { ...input, prompt });
        if (!resume) return fresh;
        const again = launchFor(agent, { ...input, prompt: resume.prompt, resume: resume.sessionId });
        return { command: resumeOrFresh(again.command, fresh.command, marker), sessionId: again.sessionId, freshSessionId: fresh.sessionId };
      };
      const launch = confined
        ? await confinedLaunch({
            env, config: opts.sandbox!, stateDir: opts.stateDir, orgsDir: opts.orgsDir, platform: opts.platform ?? process.platform,
            cwd, taskId: task.id, runId: claim.run.id, vars, prompt, model: model?.model, effort: model?.effort, resume: resume ?? undefined,
          })
        : paneLaunch();
      // Should the resume fail in the pane, the ledger is told the new session's id (recordFallbacks).
      if (resume) recordSession(opts.stateDir, claim.run.id, { cwd, confined, fresh: launch.freshSessionId ?? null });
      if (model) await store.comment(task.id, launchedLine(agent, model), RUNNER);
      await store.updateRun(claim.run.id, { herdrWorkspace: place.workspace, herdrPane: place.pane, sessionId: launch.sessionId });
      // A long command typed into a pane gets cut, so the pane only runs a short `sh <file>`.
      const script = join(opts.stateDir, "launch", `${claim.run.id}.sh`);
      mkdirSync(join(opts.stateDir, "launch"), { recursive: true });
      writeFileSync(script, `${launch.command}\n`, { mode: 0o700 });
      await herdr.runInPane(place.pane, paneCommand(script, secret, varsFile));
      await chatTab?.keep(org, place.workspace);
      return { task: task.identifier, agent, ...place, sessionId: launch.sessionId };
    } catch (err) {
      rmSync(varsFile, { force: true });
      // Only this launch's own lease: if it already lapsed, the launch error is still what gets reported.
      await store.releaseLease(task.id, agent, "launch_failed", { runId: claim.run.id }).catch(() => undefined);
      if (place) {
        // Best effort: the launch error is what gets reported.
        await herdr.closeTab(place.tab).catch(() => undefined);
        forgetTab(opts.stateDir, claim.run.id);
      }
      throw err;
    }
  }

  /** Claude Code's model for the task, away from a model on its usage limit. "held": every model it could use is. */
  async function modelFor(task: Task, agent: string): Promise<PaneModelChoice | null | "held"> {
    if (agent !== "claude-code") return heldUntil(opts.stateDir, agent, now()) ? "held" : null;
    const choice = choosePaneModel(await store.listEvents(task.id), task.labels.includes(EXPLORE_LABEL));
    const free = modelAvailable(opts.stateDir, choice.model, now());
    if (!free) return "held";
    const effort = choice.effort ?? DEFAULT_EFFORT;
    return free.note ? { ...choice, effort, model: free.model as PaneModel, reason: `${choice.reason}。${free.note}` } : { ...choice, effort };
  }

  /** Claude held: Codex, else Grok (intake stays on Claude). Codex held: Claude Code. Null: skip for the limit. */
  function limitStandIn(preferred: string, held: boolean, intake: boolean): "codex" | "grok" | "claude-code" | null {
    if (held && preferred === "codex" && opts.claudeOnCodexLimit === true) return "claude-code";
    if (!held || preferred !== "claude-code" || intake || opts.codexOnClaudeLimit !== true) return null;
    if (!heldUntil(opts.stateDir, "codex", now())) return "codex";
    if (cursorGuardInstalled(home) && !heldUntil(opts.stateDir, "grok", now())) return "grok";
    return null;
  }

  /** Stop a pane that is only covering for another agent's limit, once a better agent in that chain is free. */
  async function releaseStandIns(orgId: string): Promise<void> {
    if (opts.codexOnClaudeLimit !== true && opts.claudeOnCodexLimit !== true) return;
    const claudeFree = !claudeWorkersHeld(opts.stateDir, now());
    const codexFree = !heldUntil(opts.stateDir, "codex", now());
    for (const task of await store.listTasks(orgId, { states: ["In Progress"] })) {
      const agent = task.lease?.agent;
      if (opts.claudeOnCodexLimit === true && codexFree && agent === "claude-code" && task.delegate === "codex" && mine(task)) {
        await store.stop(task.id, { comment: "runner が止めて Todo に戻しました: Codex の利用上限が解けたので、Codex で起こし直します。", actor: RUNNER }).catch(() => undefined);
        continue;
      }
      if (opts.codexOnClaudeLimit !== true) continue;
      // On the other machine, a delegate in runner.only names the machine: a stand-in is an agent not in its agents.
      const standIn = opts.only && (!task.delegate || opts.only.includes(task.delegate)) ? agents.includes("claude-code") && !agents.includes(agent!) : task.delegate === "claude-code";
      if (!standIn || (agent !== "codex" && agent !== "grok") || !mine(task)) continue;
      const backToClaude = claudeFree;
      const backToCodex = agent === "grok" && codexFree && !claudeFree;
      if (!backToClaude && !backToCodex) continue;
      const comment = backToClaude
        ? "runner が止めて Todo に戻しました: Claude Code の利用上限が解けたので、Claude Code で起こし直します。"
        : "runner が止めて Todo に戻しました: Codex の利用上限が解けたので、Grok を止めて Codex で起こし直します。Claude Code の上限が解けたら Claude Code に戻します。";
      await store.stop(task.id, { comment, actor: RUNNER }).catch(() => undefined);
    }
  }

  /** A task whose runs keep ending without a submission (lease expired, stopped) is not opened in a new tab again: it goes On Hold with one comment. */
  async function holdIfRestartedTooOften(task: Task): Promise<boolean> {
    const since = new Date(now().getTime() - RESTART_WINDOW_MS).toISOString();
    const ended = (await store.listEvents(task.id)).filter((e) => (e.type === "lease_expired" || e.type === "stopped") && e.createdAt >= since);
    if (ended.length < RESTART_LIMIT) return false;
    const comment = `${RESTART_WINDOW_MS / 3_600_000} 時間に ${ended.length} 回、起動し直しても実行が終わりました(lease 切れ・停止)。tab を開き直し続けないよう、保留にしました。agent の pane が落ちる、ログインや許可で止まる、などが原因の可能性があります。直したら Todo に戻してください。`;
    await store.move(task.id, "Backlog", { comment, actor: RUNNER });
    alert(`${task.identifier}: ${comment}`);
    return true;
  }

  async function tick(): Promise<TickReport> {
    const org = await resolveOrg();
    const report: TickReport = { stopped: null, expired: [], resumed: [], kept: [], stalled: [], nudged: [], blocked: [], relayed: [], talk: [], outputs: [], closed: [], started: [], localStarted: [], skipped: [] };
    const watched = await paneWatch.tick(org.id, now());
    report.kept = watched.kept;
    report.nudged = watched.nudged;
    report.blocked = watched.blocked;
    report.stalled = watched.stalled.map(({ task, reason }) => ({ task, reason }));
    if (watched.stalled.length) alert(stalledAlert(watched.stalled));
    report.expired = (await store.expireLeases(org.id)).map((t) => t.identifier);
    report.resumed = (await store.resumeDue(org.id)).map((t) => t.identifier);
    report.relayed = [...(await relayLateAnswers(store, herdr, opts.stateDir, org.id)), ...(await relayRemoteComments(store, herdr, opts.stateDir, org.id, mine))];
    await recordFallbacks(store, opts.stateDir);
    report.talk = await paneTalk.tick(org.id).catch((err: unknown) => {
      alert(`could not copy what was said in panes: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    });
    report.outputs = await recordRunOutputs(store, org.id, { claudeProjectsDir: join(home, ".claude", "projects"), now: now() });
    await releaseStandIns(org.id);
    report.closed = await closeFinishedTabs(store, herdr, opts.stateDir, org.id, alert);
    removeClosedPanes(opts.stateDir);
    await removeDoneWorktrees(store, env, opts.stateDir, org.id).catch((err: unknown) => {
      alert(`could not remove finished worktrees: ${err instanceof Error ? err.message : String(err)}`);
    });
    if (env.ANTHROPIC_API_KEY) {
      alert("ANTHROPIC_API_KEY is set: agents would bill the API instead of the subscription. Not starting anything.");
      return { ...report, stopped: "anthropic_api_key" };
    }
    await chatTab?.keep(org);
    const counts = countByAgent(await slotHolders(org.id));
    let running = [...counts.values()].reduce((a, b) => a + b, 0);
    const line = byUrgency((await store.listClaimable(org.id)).filter((t) => !isSplitParent(t)));
    for (const task of line) {
      // An errand does not wait for a slot: the human is waiting for it now.
      const errand = task.labels.includes(ERRAND_LABEL);
      if (!mine(task)) {
        // The other machine's runner says nothing of the main one's tasks: they are not waiting on it.
        if (!opts.only) report.skipped.push({ task: task.identifier, reason: "elsewhere" });
        continue;
      }
      if (running >= maxConcurrent && !errand) {
        report.skipped.push({ task: task.identifier, reason: "capacity" });
        continue;
      }
      if (!errand && (await holdIfRestartedTooOften(task))) continue;
      const local = await tryLocal(task, report);
      if (local !== "normal") {
        if (local === "started") running++;
        continue;
      }
      // A pane task that names a project waits for its folder.
      if (task.project && !projectDir(home, task.project, opts.projectRoots)) {
        report.skipped.push({ task: task.identifier, reason: "no_project_dir" });
        continue;
      }
      // Text from an intake runs confined, which only Claude Code can: nobody else gets it unless the person says so.
      const intake = opts.sandbox?.intakeTasks === true && (await fromIntake(store, task));
      if (intake && !task.delegate && !(opts.agents ?? DEFAULT_AGENTS).includes("claude-code")) {
        alert(`${task.identifier}: not started: it came from an intake and Claude Code is not one of the agents`);
        report.skipped.push({ task: task.identifier, reason: "launch_failed" });
        continue;
      }
      const preferred = intake && !task.delegate ? "claude-code" : pickAgent(task, counts);
      if (!preferred) {
        report.skipped.push({ task: task.identifier, reason: "launch_failed" });
        continue;
      }
      const own = await modelFor(task, preferred);
      const standIn = limitStandIn(preferred, own === "held", intake);
      const model = standIn === "claude-code" ? await modelFor(task, standIn) : own;
      if (model === "held" && (!standIn || standIn === "claude-code")) {
        report.skipped.push({ task: task.identifier, reason: "model_limit" });
        continue;
      }
      const agent = standIn ?? preferred;
      try {
        if (standIn && hasTab(opts.stateDir, task.id)) throw new Error("waiting for the previous task tab to close");
        // An errand is not work on a repository: judging one would only delay it (and could bring in a worktree).
        const ready = errand ? task : await withProject(org, task);
        // Its project, judged just now, may be one another machine takes.
        if (!mine(ready)) {
          report.skipped.push({ task: task.identifier, reason: "elsewhere" });
          continue;
        }
        const cwd = projectDir(home, ready.project, opts.projectRoots) ?? choreDir(home, ready.identifier, opts.projectRoots);
        const started = await start(org, ready, agent, cwd, model === "held" ? null : model, intake && agent === "claude-code", preferred);
        report.started.push(started);
        // 「今すぐ」 is still on it only at its first start (used up below).
        if ((errand || task.labels.includes(FROM_CHIEF_OF_STAFF_LABEL)) && task.labels.includes(NOW_LABEL)) await sayWhereItRuns(org, task, started);
        // The mark is used up: a later send-back does not jump the line again.
        if (task.labels.includes(NOW_LABEL)) await store.updateTask(task.id, { labels: task.labels.filter((l) => l !== NOW_LABEL) }, RUNNER);
        counts.set(agent, (counts.get(agent) ?? 0) + 1);
        running++;
      } catch (err) {
        alert(`${task.identifier}: could not start ${agent}: ${err instanceof Error ? err.message : String(err)}`);
        report.skipped.push({ task: task.identifier, reason: "launch_failed" });
      }
    }
    await writeQueue(org, report.skipped, line);
    return report;
  }

  return { tick, settleLocal };
}

/** 「今すぐ」first and put-off tasks (後回し) last, in the order they were put off. Between: priority (1 Urgent … 4 Low,
 * none last), then what the person touched last (a fresh go or send-back before old ones). */
export function byUrgency(tasks: Task[]): Task[] {
  const rank = (t: Task) => [t.labels.includes(NOW_LABEL) ? 0 : 1, t.priority === 0 ? 5 : t.priority];
  const putOff = (t: Task) => (t.labels.includes(NOW_LABEL) ? "" : (t.putOffAt ?? ""));
  return [...tasks].sort((a, b) => {
    const [ra, rb] = [rank(a), rank(b)];
    return ra[0]! - rb[0]! || putOff(a).localeCompare(putOff(b)) || ra[1]! - rb[1]! || b.stateChangedAt.localeCompare(a.stateChangedAt);
  });
}
