// @swarm-board/core — public types and the Store interface.
// FROZEN at the end of stage 1 (2026-11-22). Ask the orchestrator before changing anything here.
//
// Conventions
// - Times are UTC ISO-8601 strings (`new Date().toISOString()`); dates (`dueDate`) are `YYYY-MM-DD`.
// - Every row belongs to one Org. Nothing crosses Orgs.
// - Task fields follow Linear's Issue (names and values). swarm-board-only fields come after.

// ---------- states (Linear's 7, with In Review as a second `started` state) ----------

export type StateType = "triage" | "backlog" | "unstarted" | "started" | "completed" | "canceled";
export type StateName = "Triage" | "Backlog" | "Todo" | "In Progress" | "In Review" | "Done" | "Canceled";
export interface WorkflowState {
  name: StateName;
  type: StateType;
}

/** 0 none, 1 urgent, 2 high, 3 medium, 4 low (Linear). */
export type Priority = 0 | 1 | 2 | 3 | 4;

export type ActorKind = "human" | "agent" | "system";
export interface Actor {
  kind: ActorKind;
  /** human: "you" (single user for now); agent: "claude-code" | "codex" | "grok" | …; system: "runner" etc. */
  name: string;
}

// ---------- org / project / initiative / agent ----------

/** The key that stands for every org at once. */
export const ALL_ORGS = "ALL";

export interface Org {
  id: string;
  /** Short key used in identifiers, e.g. "EX" → EX-8. Uppercase letters/digits. */
  key: string;
  name: string;
  createdAt: string;
}

/** A project is the directory an agent works in. `name` is the repository directory name, unchanged. */
export interface Project {
  id: string;
  orgId: string;
  name: string;
  createdAt: string;
}

/** Linear's Initiative statuses. */
export type InitiativeStatus = "Proposed" | "Planned" | "Active" | "Completed" | "Canceled";
export type InitiativeHealth = "onTrack" | "atRisk" | "offTrack";

/**
 * Linear's Initiative. Made here, or imported from outside: an imported one is read-only and has no status or
 * health of its own (they are kept where it comes from). Its updates still say how the work on this board is going.
 */
export interface Initiative {
  orgId: string;
  /** Unique in the org: "IN-<n>" when made here, the source's own key when imported. */
  key: string;
  name: string;
  description: string;
  owner: string | null;
  /** Null for imported ones. */
  status: InitiativeStatus | null;
  /** YYYY-MM-DD */
  targetDate: string | null;
  parentKey: string | null;
  /** Project names: their tasks belong to it, unless a task names an initiative itself. */
  projects: string[];
  imported: boolean;
  /** Imported, and the last import no longer had its key. */
  missingSince: string | null;
  /** The latest update's health; null = no update, or imported. */
  health: InitiativeHealth | null;
  latestUpdate: InitiativeUpdate | null;
  createdAt: string;
  updatedAt: string;
}
export interface InitiativeInput {
  name: string;
  description?: string;
  owner?: string | null;
  /** Default "Planned". */
  status?: InitiativeStatus;
  targetDate?: string | null;
  parentKey?: string | null;
  projects?: string[];
}
export type InitiativePatch = Partial<InitiativeInput>;
/** One entry of what the import command prints. */
export interface ImportedInitiative {
  key: string;
  name: string;
  description?: string | null;
  owner?: string | null;
  targetDate?: string | null;
  parentKey?: string | null;
}
export interface InitiativeChange {
  field: "status" | "owner" | "targetDate";
  from: string | null;
  to: string | null;
}
export interface InitiativeUpdate {
  id: string;
  orgId: string;
  initiativeKey: string;
  health: InitiativeHealth;
  body: string;
  /** A draft waits for the person; only posted ones are updates of the initiative. */
  state: "draft" | "posted" | "rejected";
  author: Actor;
  /** The person's words when they rejected the draft. */
  comment: string | null;
  /** What changed since the previous posted update (set when posted). */
  changes: InitiativeChange[];
  createdAt: string;
  postedAt: string | null;
}
export interface InitiativeUpdateInput {
  health: InitiativeHealth;
  body: string;
}

export interface Agent {
  id: string;
  orgId: string;
  /** "claude-code" | "codex" | "grok" | … — the value used in `Task.delegate`. */
  name: string;
  kind: string;
  config: Record<string, unknown>;
  createdAt: string;
}

// ---------- task ----------

export interface Definition {
  outcome: string;
  acceptance: string[];
  deliverableForm: string;
}

export interface Attachment {
  url: string;
  title: string;
  /** One-sentence quote from the source. */
  quote?: string;
}

export type RelationType = "blocks" | "related" | "duplicate";
export interface TaskRelation {
  id: string;
  type: RelationType;
  /** The other task. */
  taskId: string;
  identifier: string;
  /** "outgoing": this task → other (this blocks other). "incoming": other → this (this is blocked by other). */
  direction: "outgoing" | "incoming";
}

/** Where a send goes, as the agent names it (`sb submit --send-kind`): tools.json `delivery.byKind` is keyed by these. */
export const SEND_KINDS = ["slack-internal", "slack-external", "email-internal", "email-external", "github", "other"] as const;
export type SendKind = (typeof SEND_KINDS)[number];

export type SlackDraft =
  /** `opening`: how the saved draft begins, so a reader sees which words are in Slack. */
  | { state: "saved"; channel: string; threadTs: string | null; at: string; opening: string }
  | { state: "none"; reason: string };

/** What the agent hands in for review (the output "as it will arrive"). */
export interface Output {
  /** Destination in words, e.g. "reply in #ops 11/12 thread". */
  to?: string;
  body: string;
  /** A send in the person's name still to do. Approving the output lets the agent do exactly this, before Done. */
  send?: string;
  /** What kind of destination `send` goes to (none: "other"). */
  sendKind?: SendKind;
  /** Whether a Slack reply or draft in this output is in Slack. Set by the ledger at submission, never by the agent. */
  slackDraft?: SlackDraft;
  /** Anything else (links, files). */
  [k: string]: unknown;
}

export interface Lease {
  id: string;
  orgId: string;
  taskId: string;
  runId: string;
  agent: string;
  acquiredAt: string;
  expiresAt: string;
  releasedAt: string | null;
  releaseReason: "released" | "expired" | "submitted" | "archived" | "stopped" | "moved" | null;
}

export type RunStatus = "running" | "ended" | "expired";
export interface Run {
  id: string;
  orgId: string;
  taskId: string;
  agent: string;
  herdrWorkspace: string | null;
  herdrPane: string | null;
  sessionId: string | null;
  status: RunStatus;
  startedAt: string;
  endedAt: string | null;
}

export type AskKind = "question" | "permission";
export type AskStatus = "open" | "answered" | "allowed" | "denied" | "rejected" | "canceled";
/** An agent's ask, stored verbatim. swarm-board never rewrites the text. */
export interface Ask {
  id: string;
  orgId: string;
  taskId: string;
  runId: string | null;
  agent: string;
  kind: AskKind;
  /**
   * The agent's original payload. Conventions the core relies on:
   * - question: `options?: Array<{ label: string; description?: string }>` (option index answers pick `label`).
   * - permission: anything (command, tool input…); its hash is what a permission grant covers.
   */
  payload: Record<string, unknown>;
  status: AskStatus;
  /** question → { option?: number, text: string, comment?: string }; permission → { allow: boolean, comment?: string } */
  answer: AskAnswer | null;
  createdAt: string;
  answeredAt: string | null;
}
export interface AskAnswer {
  option?: number;
  text?: string;
  allow?: boolean;
  comment?: string;
  /** Set when the person answered the dialog in the agent's pane, not on the board. */
  via?: "pane";
}

export interface Grant {
  id: string;
  orgId: string;
  taskId: string;
  /** "output" (approved review output) or "permission" (allowed permission ask). */
  scope: string;
  /** sha256 hex of the approved content (see `contentHash`). */
  contentHash: string;
  sourceAskId: string | null;
  expiresAt: string;
  createdAt: string;
  revokedAt: string | null;
}

export type EffectStatus = "proposed" | "approved" | "executing" | "executed" | "failed" | "canceled";
/** An outside write to perform on the agent's behalf after human approval. Nothing performs them yet. */
export interface Effect {
  id: string;
  orgId: string;
  taskId: string;
  /** e.g. "slack.post" */
  kind: string;
  /** e.g. Slack channel/thread */
  target: string;
  payload: Record<string, unknown>;
  contentHash: string;
  status: EffectStatus;
  /** Approved effects may run only at/after this time (the undo window). */
  notBefore: string | null;
  approvedAt: string | null;
  executedAt: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
}
export interface EffectInput {
  kind: string;
  target: string;
  payload: Record<string, unknown>;
}

export interface Task {
  // --- Linear Issue fields ---
  id: string;
  orgId: string;
  /** `<org key>-<number>`, e.g. "EX-8". */
  identifier: string;
  number: number;
  title: string;
  /** Markdown background. */
  description: string;
  state: WorkflowState;
  priority: Priority;
  estimate: number | null;
  /** YYYY-MM-DD */
  dueDate: string | null;
  assignee: string | null;
  /** Agent the work is delegated to. */
  delegate: string | null;
  /** The initiative named on the task itself; it wins over the project's (see `initiativesOf`). */
  initiative: string | null;
  /** Project name (= repository directory name). */
  project: string | null;
  labels: string[];
  parentId: string | null;
  /** Child task ids. */
  children: string[];
  relations: TaskRelation[];
  attachments: Attachment[];
  /** When the person put it off (後回し): it waits behind everything else until they act on it. */
  putOffAt: string | null;
  /** YYYY-MM-DD: the day this On Hold task goes back to Todo by itself. Null outside On Hold, or with no day. */
  resumeOn: string | null;
  /** On Hold goes back to Todo once every predecessor (`blockedBy`) is finished; with `resumeOn` too, both must hold. */
  resumeAfter: boolean;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  canceledAt: string | null;
  archivedAt: string | null;
  // --- swarm-board only ---
  definition: Definition | null;
  premises: string[];
  /** Latest submitted output (null until the agent submits). */
  output: Output | null;
  /** With `output.send`: the person's approval lets an agent send it by default (StoreOptions.sendsOnApproval). */
  sendsOnApproval?: boolean;
  /** With `output.send`: approved and not done yet: the agent that works on the task (now or next) may send exactly it. */
  sendPermitted?: boolean;
  /** True while an agent is (re)drafting the definition in Triage. */
  drafting: boolean;
  /** When the task entered its current state. */
  stateChangedAt: string;
  /** The human put it in In Progress by hand: the runner does not start an agent on it. */
  heldByHand: boolean;
  /** Identifiers of `blocks` predecessors that are not Done/Canceled yet. Empty = unblocked. */
  blockedBy: string[];
  /** Active (unreleased, unexpired) lease, if any. */
  lease: Lease | null;
  runs: Run[];
  asks: Ask[];
  effects: Effect[];
  /** True when the output was approved and approved effects are waiting/being sent (Landing). */
  landing: boolean;
  /** Optimistic-concurrency counter; bumps on every change. */
  version: number;
  /** Id in the system it was imported from (e.g. "tracker:1209876543"); unique per org. Null for native tasks. */
  externalId: string | null;
}

export interface TaskInput {
  title: string;
  description?: string;
  priority?: Priority;
  estimate?: number | null;
  dueDate?: string | null;
  assignee?: string | null;
  delegate?: string | null;
  initiative?: string | null;
  /** Project name; created in the org if it does not exist. */
  project?: string | null;
  labels?: string[];
  parentId?: string | null;
  attachments?: Attachment[];
  definition?: Definition | null;
  premises?: string[];
  /** Default "Triage". Only Triage/Backlog/Todo are accepted at creation (an agent or the system needs a definition for Todo). */
  state?: Extract<StateName, "Triage" | "Backlog" | "Todo">;
}
/**
 * Migration input. Any state is accepted and the Todo gate (definition/attachment) is not applied.
 * Importing the same `externalId` again updates that task instead of creating another.
 * Omitted fields keep their current value on re-import.
 */
export interface ImportTaskInput extends Omit<TaskInput, "state"> {
  externalId: string;
  state: StateName;
  output?: Output | null;
  putOffAt?: string | null;
  createdAt?: string;
  startedAt?: string | null;
  completedAt?: string | null;
  canceledAt?: string | null;
  stateChangedAt?: string;
}

/** Tasks filed for the person with a definition no model redrafts: the weekly and learning proposals. Their comments
 * go with the go or the reject, so they never go back to drafting. */
export const FIXED_DEFINITION_LABELS: readonly string[] = ["learning-review", "decisions-proposal", "shaping-review", "judgment-proposal", "rule-proposal"];
/** Field edits (not state changes). Setting `definition` ends drafting. */
export type TaskPatch = Partial<Omit<TaskInput, "state">>;

export interface TaskFilter {
  states?: StateName[];
  project?: string;
  /** Tasks of this initiative (named on the task, or through its project). */
  initiative?: string;
  delegate?: string;
  includeCanceled?: boolean;
}

// ---------- events (append-only history) ----------

export type EventType =
  | "created"
  | "updated"
  | "definition_set"
  | "comment"
  | "slack_draft_saved"
  | "state_changed"
  | "approved_definition"
  | "approved_output"
  | "feedback"
  | "rejected"
  | "archived"
  | "completed_by_human"
  | "restored"
  | "snoozed"
  | "unsnoozed"
  | "claimed"
  | "lease_renewed"
  | "lease_released"
  | "lease_expired"
  | "submitted"
  | "ask_opened"
  | "ask_answered"
  | "permission_used"
  | "effect_executed"
  | "effect_failed"
  | "dependency_resolved"
  | "handoffs_attached"
  | "relation_added"
  | "relation_removed"
  | "undo"
  | "imported"
  | "initiative_changed"
  | "org_message"
  | "stopped";

export interface TaskEvent {
  id: string;
  orgId: string;
  taskId: string | null;
  /** Per-org monotonic sequence. */
  seq: number;
  type: EventType;
  actor: Actor;
  /** Human-readable line for the history view (comment text, FB, reason…). */
  body: string;
  data: Record<string, unknown>;
  /** Human actions that `undo` can reverse. */
  undoable: boolean;
  /** For type "undo": the event it reversed. */
  undoesEventId: string | null;
  createdAt: string;
}

// ---------- org conversation (Chief of Staff との会話) ----------

/** Who speaks in the org conversation: you, or the Chief of Staff agent answering you. */
export type OrgMessageAuthor = "you" | "chief-of-staff";

/** A line in the org's conversation with the Chief of Staff. Belongs to the org, not to a task. */
export interface OrgMessage {
  id: string;
  orgId: string;
  /** The event number (same sequence as `TaskEvent.seq` and `latestSeq`). */
  seq: number;
  author: OrgMessageAuthor;
  body: string;
  /** Tasks the line talks about, by identifier ("EX-8"). */
  refs: string[];
  /** The card the Slack DM showed when you wrote the line. */
  card?: ShownCard;
  /** In the conversation over all orgs: the orgs the line is about, by key (none when it does not say). */
  orgs?: string[];
  createdAt: string;
}
/** An Inbox item as a window showed it: context for a line, not its subject. */
export interface ShownCard {
  identifier: string;
  title: string;
  kind: "definition" | "review" | "question" | "permission";
  /** For a question or a permission. */
  askId?: string;
}
export interface OrgMessageInput {
  /** The line's id, when files were put in place under it before the line is written. Default: a new one. */
  id?: string;
  author: OrgMessageAuthor;
  body: string;
  /** Identifiers of tasks in the same org (of any org, on the line of the conversation over all of them). */
  refs?: string[];
  card?: ShownCard;
  /** Set by joinLedgers on a line about several orgs: their keys. */
  orgs?: string[];
}

export interface OrgMessageQuery {
  afterSeq?: number;
  beforeSeq?: number;
  author?: OrgMessageAuthor;
  /** Non-negative maximum number of matching lines to take from the end of the conversation. */
  recentLimit?: number;
}

// ---------- handoffs (判断ルール, "Decision Rules") ----------

export interface Handoff {
  id: string;
  orgId: string;
  project: string;
  /** One line: "When X, do Y". */
  text: string;
  sourceEventIds: string[];
  createdAt: string;
  retiredAt: string | null;
}

/** One hit of `searchRules`: a decision rule in force, or one of the person's own decisions (decision history). */
export type RuleHit =
  | { kind: "rule"; id: string; project: string; text: string; at: string; score: number; /** Its org's key, in a search over all orgs. */ org?: string }
  | {
      kind: "decision";
      org?: string;
      /** Event id. */
      id: string;
      project: string | null;
      text: string;
      at: string;
      score: number;
      /** Task identifier, e.g. "EX-8". */
      task: string;
      taskTitle: string;
      type: EventType;
    };

// ---------- attention / inbox ----------

/** "What is asked of you" axis, independent of the board state (mock `att()`). */
export type Attention = "rev" | "wait" | "work" | "land";

export type InboxKind = "ask" | "review" | "definition";
export interface InboxItem {
  task: Task;
  kind: InboxKind;
  /** The open ask when kind = "ask". */
  ask: Ask | null;
  /** Since when it has been waiting on you. */
  since: string;
  snoozed: boolean;
  /** A review left waiting more than 72 h: stock. It comes first and asks to go on or to stop. */
  stale: boolean;
}

// ---------- human actions ----------

/** The 3 human operations. go = ↵ (進める), reject = r (棄却), archive = x (アーカイブ). */
export type HumanAction = "go" | "reject" | "archive" | "done";
export interface ActOptions {
  /** Free text. With go, it becomes the agent's prompt (FB / instruction / answer). */
  comment?: string;
  /** Option index for a question ask (a〜g). */
  option?: number;
  /** Target a specific open ask (default: the oldest open ask of the task). */
  askId?: string;
  /** `shownHash` of what the person saw: the action is refused with `conflict` when the task no longer shows that. */
  expectedHash?: string;
  actor?: Actor;
  /** Approving an output with `send`: true = an agent sends it, false = done unsent. Default: the org's setting. */
  send?: boolean;
  /** A system actor's action is not undoable unless this is true (e.g. an automatic 完了済み the person may take back with z). */
  undoable?: boolean;
}

export interface AgentMoveOptions {
  agent: string;
  reason: string;
  /** The person's own words asking for the move, as they are on the task. */
  said?: string;
  run?: RunRef;
  /** With a move to Backlog (On Hold), also on a task already there: the day it goes back to Todo; null takes the day off. */
  resumeOn?: string | null;
  /** With a move to Backlog: predecessors (task ids) it waits for before going back to Todo; null drops that wait. */
  resumeAfter?: string[] | null;
}

/** Who adds or takes off a predecessor; the person when neither is given. */
export interface BlockBy {
  actor?: Actor;
  agent?: { name: string; run?: RunRef; said?: string };
}

export interface ClaimOptions {
  agent: string;
  /** Preferred agent to save when the task has no delegate. Defaults to agent; null leaves it unassigned. */
  defaultDelegate?: string | null;
  expectedRevision?: TaskRevision;
  /** Default 10 minutes. */
  ttlMs?: number;
  herdrWorkspace?: string | null;
  herdrPane?: string | null;
  sessionId?: string | null;
}
export interface ClaimResult {
  task: Task;
  lease: Lease;
  run: Run;
  /** The project's active handoffs, to put in the agent's context. */
  handoffs: Handoff[];
}

/**
 * Which session is asking, for operations that need the lease. With `runId`, it must be the run holding the lease,
 * or `pane` must be the pane that run was claimed from (the session claimed the task again itself).
 * Without `runId`, only the agent name is checked.
 */
export interface RunRef {
  runId?: string | null;
  pane?: string | null;
}

export interface SubmitInput {
  /** Refuse to submit a result for an older task definition or conversation. */
  expectedRevision?: TaskRevision;
  output?: Output | null;
  /** Outside writes to perform after approval (sent via swarm-board). */
  effects?: EffectInput[];
  premises?: string[];
  /** The approved send is done and seen to have arrived: Done instead of In Review. Refused without an approval. */
  sent?: boolean;
  /** A chore (label `chore:<kind>`) found already done, or finished within the chore rules: Done without review.
   * Refused for any other task, with a send still to do, or once the person refused a permission on it. */
  done?: boolean;
  /** Why the Slack reply or draft handed in is not in Slack. Without it (or a saved draft) such a submission is refused. */
  noSlackDraft?: string;
  /** Short note for history. */
  note?: string;
}

export interface TaskRevision {
  version: number;
  /** Sequence of the latest event for this task. */
  eventSeq: number;
}

export type GrantCheck =
  | { ok: true; grant: Grant }
  | { ok: false; reason: "no_grant" | "expired" | "content_changed" | "revoked" };

export interface UndoResult {
  undone: TaskEvent;
  undoEvent: TaskEvent;
  task: Task | null;
}

// ---------- errors ----------

export type ErrorCode =
  | "not_found"
  | "validation"
  | "invalid_transition"
  | "missing_definition"
  | "blocked"
  | "lease_held"
  | "lease_not_held"
  | "conflict"
  | "nothing_to_undo"
  | "cannot_undo"
  | "cross_org";

// ---------- store ----------

export interface StoreOptions {
  /** Clock (tests inject a fake one). */
  now?: () => Date;
  /** Default lease TTL, ms. Default 10 min. */
  leaseTtlMs?: number;
  /** Grant TTL, ms. Default 24 h. */
  grantTtlMs?: number;
  /** Delay between approving an outside effect and allowing it to run (undo window), ms. Default 8000. */
  landingDelayMs?: number;
  /** Undo depth. Default 30. */
  undoDepth?: number;
  /**
   * True when something runs approved effects. Default false (nothing runs them yet): approving never waits for a send,
   * and effects that were never run do not keep a task out of the Inbox or from Done.
   */
  effectExecutor?: boolean;
  /** Whether approving `output` (it has a `send`) lets an agent send it, for the org of this key. Default: it does. */
  sendsOnApproval?: (orgKey: string, output: Output) => boolean;
  /** Whether archiving an unassigned task takes an agent the person's words, for the org of this key. Default: it does not. */
  unassignedArchiveNeedsWords?: (orgKey: string) => boolean;
  /** Postgres only: schema to use (created if missing). */
  schema?: string;
  /** Override the migrations folder (default: <repo>/migrations). */
  migrationsDir?: string;
}

export interface Store {
  readonly backend: "sqlite" | "postgres";
  close(): Promise<void>;

  // orgs / projects / agents / initiatives
  createOrg(input: { key: string; name: string }): Promise<Org>;
  getOrg(idOrKey: string): Promise<Org | null>;
  listOrgs(): Promise<Org[]>;
  ensureProject(orgId: string, name: string): Promise<Project>;
  listProjects(orgId: string): Promise<Project[]>;
  registerAgent(orgId: string, input: { name: string; kind?: string; config?: Record<string, unknown> }): Promise<Agent>;
  listAgents(orgId: string): Promise<Agent[]>;
  listInitiatives(orgId: string): Promise<Initiative[]>;
  getInitiative(orgId: string, key: string): Promise<Initiative | null>;
  createInitiative(orgId: string, input: InitiativeInput, actor?: Actor): Promise<Initiative>;
  /** Refused for imported ones. */
  updateInitiative(orgId: string, key: string, patch: InitiativePatch, actor?: Actor): Promise<Initiative>;
  /**
   * Upsert by key from outside. Imported keys not in `items` are marked missing, never deleted.
   * `skipped`: keys already used by an initiative made here.
   */
  importInitiatives(orgId: string, items: ImportedInitiative[]): Promise<{ skipped: string[] }>;
  /** Posted updates, newest first (the week it is about); without `key`, the whole org's. */
  listInitiativeUpdates(orgId: string, key?: string): Promise<InitiativeUpdate[]>;
  postInitiativeUpdate(orgId: string, key: string, input: InitiativeUpdateInput, actor?: Actor): Promise<InitiativeUpdate>;
  /** Adds a draft; earlier ones that still wait stay. */
  draftInitiativeUpdate(orgId: string, key: string, input: InitiativeUpdateInput, actor: Actor): Promise<InitiativeUpdate>;
  /** Pending drafts, oldest first. */
  listInitiativeDrafts(orgId: string): Promise<InitiativeUpdate[]>;
  /** Draft → posted, with the person's corrections. */
  approveInitiativeDraft(draftId: string, edits?: Partial<InitiativeUpdateInput>): Promise<InitiativeUpdate>;
  rejectInitiativeDraft(draftId: string, comment?: string): Promise<InitiativeUpdate>;
  /** One update or draft in any state; null when there is none with the id. */
  getInitiativeUpdate(id: string): Promise<InitiativeUpdate | null>;

  // tasks
  createTask(orgId: string, input: TaskInput, actor?: Actor): Promise<Task>;
  /** By uuid or identifier ("EX-8"). */
  getTask(idOrIdentifier: string): Promise<Task | null>;
  /** The org id of the task, run, ask, event, effect, relation, rule or update with this id; null when the ledger has none. */
  findOrg(id: string): Promise<string | null>;
  listTasks(orgId: string, filter?: TaskFilter): Promise<Task[]>;
  updateTask(taskId: string, patch: TaskPatch, actor?: Actor): Promise<Task>;
  /** Migration: create or update (by `externalId`) a task in any state. No lease is created. */
  importTask(orgId: string, input: ImportTaskInput, actor?: Actor): Promise<Task>;
  /** `createdAt` (ISO) keeps an imported comment at its original time; `listEvents` still orders by `seq`.
   * `keepPutOff`: the comment written with a 後回し, which does not take the task off the end.
   * A person's comment on a task whose agent is allowed to send takes that permission back (the event's
   * `data.revokedSend`), unless `keepSend`: a note that is not a word to the agent (a decision's mark, a setting). */
  comment(taskId: string, body: string, actor?: Actor, opts?: { createdAt?: string; keepPutOff?: boolean; keepSend?: boolean }): Promise<TaskEvent>;
  listEvents(taskId: string): Promise<TaskEvent[]>;

  // relations
  addRelation(fromTaskId: string, type: RelationType, toTaskId: string, actor?: Actor): Promise<TaskRelation>;
  removeRelation(relationId: string, actor?: Actor): Promise<void>;
  /** `taskId` waits for `predecessorId` (not claimable until it is Done or Canceled). Returns the waiting task. */
  block(taskId: string, predecessorId: string, by?: BlockBy): Promise<Task>;
  unblock(taskId: string, predecessorId: string, by?: BlockBy): Promise<Task>;

  // human operations (all undoable)
  /** go / reject / archive on the task's current decision: open ask > In Review > Triage. */
  act(taskId: string, action: HumanAction, opts?: ActOptions): Promise<Task>;
  /**
   * Board drag. The human (the default actor) may move from any state to any other; moving to the current state
   * changes nothing. An agent or the system only follows `HUMAN_MOVES`.
   */
  move(taskId: string, to: StateName, opts?: { comment?: string; actor?: Actor; send?: boolean; resumeOn?: string | null; resumeAfter?: string[] | null }): Promise<Task>;
  /** Moves the org's On Hold tasks whose day has come and/or whose predecessors are finished back to Todo. The runner calls it. */
  resumeDue(orgId: string): Promise<Task[]>;
  /** 止める: take the task back from its agent (lease released, run ended, open asks canceled) to Todo. */
  stop(taskId: string, opts?: { comment?: string; actor?: Actor }): Promise<Task>;
  /**
   * 後回し: to the end of the inbox and the runner's line, behind those put off earlier. The person's next
   * decision, move, edit or comment on the task takes it off the end (see `comment`'s `keepPutOff`).
   */
  snooze(taskId: string, actor?: Actor): Promise<Task>;
  unsnooze(taskId: string, actor?: Actor): Promise<Task>;
  /** Reverse the latest undoable human action in the org (up to `undoDepth`). */
  undo(orgId: string, actor?: Actor): Promise<UndoResult>;
  /** When the action `undo` would reverse was made; null when there is none. */
  lastUndoable(orgId: string): Promise<string | null>;

  // leases / runs (agent side)
  /** Tasks the runner may start: Todo (or In Progress without an active lease, unless held by hand), unblocked, oldest first. */
  listClaimable(orgId: string): Promise<Task[]>;
  claimTask(taskId: string, opts: ClaimOptions): Promise<ClaimResult>;
  renewLease(taskId: string, agent: string, ttlMs?: number, from?: RunRef): Promise<Lease>;
  /** Give the task back (to Todo). The run's open asks are canceled. */
  releaseLease(taskId: string, agent: string, reason?: string, from?: RunRef): Promise<Task>;
  /** Expired leases → run marked expired, its open asks canceled, and the task back to Todo unless another run holds it. Returns affected tasks. */
  expireLeases(orgId?: string): Promise<Task[]>;
  updateRun(runId: string, patch: Partial<Pick<Run, "herdrWorkspace" | "herdrPane" | "sessionId">>): Promise<Run>;
  /**
   * The agent moves the task it works on. Closing it, reopening it, taking it out of Draft, or undoing the person's
   * own move needs their words from the task (`said`). Sends nothing and is not undoable.
   */
  agentMove(taskId: string, to: StateName, o: AgentMoveOptions): Promise<Task>;
  /** In Progress → In Review (releases the lease). Replaces any not-yet-approved effects. */
  submitForReview(taskId: string, agent: string, input: SubmitInput, from?: RunRef): Promise<Task>;
  /** The guard saw this draft saved in Slack: the evidence a submission needs. Not for agents to call. */
  recordSlackDraft(taskId: string, draft: { channel: string; threadTs: string | null; text: string }, by: { agent: string; runId?: string | null }): Promise<void>;

  // asks
  openAsk(
    taskId: string,
    input: { agent: string; kind: AskKind; payload: Record<string, unknown> } & RunRef,
  ): Promise<Ask>;
  getAsk(askId: string): Promise<Ask | null>;
  /**
   * Closes an open permission ask that was settled in the agent's pane: allowed or denied by the person in the
   * dialog there, or canceled because the pane closed (any ask can be canceled: its dialog is gone). No grant: what was allowed there runs there, once.
   * False when it was no longer open (the first answer stands).
   */
  closeAskFromPane(askId: string, outcome: "allowed" | "denied" | "canceled"): Promise<boolean>;
  listOpenAsks(orgId: string): Promise<Ask[]>;

  // grants
  checkGrant(taskId: string, scope: string, content: unknown): Promise<GrantCheck>;
  /**
   * The guard is about to let a held call run under the person's permission: checks, in one transaction, that a
   * permission grant for exactly this content still holds, and records its use (event permission_used). After
   * that, undoing the answer that gave it is refused: what it allowed has run.
   */
  usePermission(taskId: string, content: unknown, use: { agent: string; askId?: string; runId?: string | null }): Promise<GrantCheck>;
  /**
   * The guard is about to let the send the person approved in review (`output.send`) run: true once per approval,
   * while it still holds, and recorded like `usePermission`. A send that failed needs a new submission.
   */
  useSendPermission(taskId: string, use: { agent: string; runId?: string | null }): Promise<boolean>;
  listGrants(taskId: string): Promise<Grant[]>;

  // effects (executor side)
  /** Approved effects whose undo window has passed. Only a store opened with `effectExecutor` approves any. */
  dueEffects(orgId: string): Promise<Effect[]>;
  /** approved → executing, atomically. False if someone else took it or it was undone. */
  beginEffect(effectId: string): Promise<boolean>;
  /** executing → executed. When the task has no approved/executing effects left, the task becomes Done. */
  completeEffect(effectId: string, result?: Record<string, unknown>): Promise<Effect>;
  failEffect(effectId: string, error: string): Promise<Effect>;

  // handoffs
  addHandoff(orgId: string, input: { project: string; text: string; sourceEventIds?: string[] }): Promise<Handoff>;
  /** Active handoffs; `includeRetired` adds the retired ones (with `retiredAt` set). */
  listHandoffs(orgId: string, project?: string, opts?: { includeRetired?: boolean }): Promise<Handoff[]>;
  retireHandoff(handoffId: string): Promise<Handoff>;
  /**
   * Decision rules in force and the person's decisions (FB, rejection reasons, answers, comments), most related first.
   * Works on Japanese (character n-grams). Default limit 5.
   */
  searchRules(orgId: string, query: string, opts?: { project?: string; limit?: number }): Promise<RuleHit[]>;

  // inbox
  /** Items waiting on you, ordered; take one at a time with `[0]` or `nextInboxItem`. */
  inboxQueue(orgId: string): Promise<InboxItem[]>;
  nextInboxItem(orgId: string): Promise<InboxItem | null>;

  // org conversation
  addOrgMessage(orgId: string, input: OrgMessageInput): Promise<OrgMessage>;
  /** Oldest first, with exclusive sequence bounds. */
  listOrgMessages(orgId: string, opts?: OrgMessageQuery): Promise<OrgMessage[]>;

  // change feed
  /** The org's latest event number. It grows on every change in the org (tasks, asks, effects, initiatives, conversation). */
  latestSeq(orgId: string): Promise<number>;
}
