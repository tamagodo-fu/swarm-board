// Operations shared by the CLI and the MCP server. Each returns plain JSON-able values.
import { cruxFacts,
  progressOf,
  STATE_NAMES,
  SwarmBoardError,
  type Ask,
  type Attachment,
  type AskKind,
  type HumanAction,
  type InitiativeInput,
  type InitiativePatch,
  type InitiativeUpdateInput,
  type Org,
  type Priority,
  type RunRef,
  type StateName,
  type Store,
  type SubmitInput,
  type Task,
  SEND_KINDS,
  type SendKind,
} from "@swarm-board/core";
import { saveArtifacts, type OutputArtifact } from "./artifacts.ts";
import { runOutputComment, shortRun } from "./run-output.ts";
import { checkClaims, claimLines, type CheckedClaim, type SubmitClaim } from "./claims.ts";

export interface OpsContext {
  store: Store;
  /** Org key or id from --org / SWARM_BOARD_ORG. */
  org?: string | undefined;
  /** SWARM_BOARD_RUN: the run this session was started as. */
  run?: string | undefined;
  /** SWARM_BOARD_TASK: the task this session works on. */
  task?: string | undefined;
  /** HERDR_PANE_ID. */
  pane?: string | undefined;
  /** Runs this process claimed itself, by task id: for a long-lived server, whose environment keeps the old run. */
  claimed?: Map<string, string> | undefined;
}

/** Which run is asking, so a session that lost its lease cannot act on the run that took over. */
const caller = (ctx: OpsContext, taskId: string): RunRef => ({ runId: ctx.claimed?.get(taskId) ?? ctx.run ?? null, pane: ctx.pane ?? null });

/** For what the store cannot check in one step (files saved, a definition rewritten): hold the lease first. */
async function mustHold(ctx: OpsContext, t: Task, agent: string): Promise<void> {
  if (t.lease?.agent !== agent) throw new SwarmBoardError("lease_not_held", `${agent} does not hold ${t.identifier}`);
  await ctx.store.renewLease(t.id, agent, undefined, caller(ctx, t.id));
}

export async function resolveOrg({ store, org }: OpsContext): Promise<Org> {
  if (org) {
    const found = await store.getOrg(org);
    if (!found) throw new SwarmBoardError("not_found", `org ${org} not found`);
    return found;
  }
  const orgs = await store.listOrgs();
  if (orgs.length === 1) return orgs[0]!;
  throw new SwarmBoardError(
    "validation",
    orgs.length ? "several orgs exist; pass --org or set SWARM_BOARD_ORG" : "no org yet; run `sb orgs create --key KEY --name NAME`",
  );
}

export interface ListInput {
  states?: StateName[];
  project?: string;
  initiative?: string;
  delegate?: string;
  includeCanceled?: boolean;
}

export async function getTask({ store }: OpsContext, idOrIdentifier: string) {
  const task = await store.getTask(idOrIdentifier);
  if (!task) throw new SwarmBoardError("not_found", `task ${idOrIdentifier} not found`);
  return task;
}

export async function listTasks(ctx: OpsContext, filter: ListInput = {}) {
  const org = await resolveOrg(ctx);
  return ctx.store.listTasks(org.id, filter);
}

/** The names the screen shows for states the ledger names otherwise. */
const SHOWN_AS: Record<string, StateName> = { onhold: "Backlog", draft: "Triage", archived: "Canceled" };

/** "in progress", "InProgress", "in_progress" → "In Progress". */
export function stateName(s: string): StateName {
  const key = s.toLowerCase().replace(/[\s_-]/g, "");
  const found = SHOWN_AS[key] ?? STATE_NAMES.find((n) => n.toLowerCase().replace(" ", "") === key);
  if (!found) throw new SwarmBoardError("validation", `unknown state ${s} (one of ${STATE_NAMES.join(", ")})`);
  return found;
}

// ---------- human operations ----------

/** `--until`: the day an On Hold task goes back to Todo; "none" takes the day off, left out keeps it. */
export const untilDay = (v: string | undefined): string | null | undefined => (v === "none" ? null : v);

/** `--after EX-7,EX-8`: the predecessors an On Hold task waits for; "none" drops the wait, left out keeps it. */
export const afterList = (v: string | undefined): string[] | null | undefined =>
  v === undefined ? undefined : v === "none" ? null : v.split(",").map((s) => s.trim()).filter(Boolean);

const taskIds = async (ctx: OpsContext, refs: string[] | null | undefined) =>
  refs ? Promise.all(refs.map(async (r) => (await getTask(ctx, r)).id)) : refs;

/** Adds (or with `remove`, takes off) the predecessor; no `agent` at all: the person does it (an empty name is refused). */
export async function block(ctx: OpsContext, task: string, predecessor: string, o: { remove?: boolean; agent?: string; said?: string } = {}) {
  const t = await getTask(ctx, task);
  const pred = await getTask(ctx, predecessor);
  const by = o.agent === undefined ? {} : { agent: { name: agentName(o.agent), run: caller(ctx, t.id), said: o.said } };
  return o.remove ? ctx.store.unblock(t.id, pred.id, by) : ctx.store.block(t.id, pred.id, by);
}

/** "a"…"g" or "0"… → option index. */
export function optionIndex(option: string | number | undefined): number | undefined {
  if (option === undefined || typeof option === "number") return option;
  if (/^[a-z]$/i.test(option)) return option.toLowerCase().charCodeAt(0) - 97;
  if (/^\d+$/.test(option)) return Number(option);
  throw new SwarmBoardError("validation", `option must be a letter (a, b, …) or an index, got ${option}`);
}

export function sendKind(s: string): SendKind {
  if ((SEND_KINDS as readonly string[]).includes(s)) return s as SendKind;
  throw new SwarmBoardError("validation", `unknown send kind ${s} (one of ${SEND_KINDS.join(", ")})`);
}

/** `--send` / `--no-send` on an approval (neither: the org's setting). */
export const SEND_OPTIONS = { send: { type: "boolean" }, "no-send": { type: "boolean" } } as const;
export function sendChoice(values: Record<string, unknown>): boolean | undefined {
  if (values.send === true && values["no-send"] === true) throw new SwarmBoardError("validation", "--send and --no-send are opposites: pass one");
  return values["no-send"] === true ? false : values.send === true ? true : undefined;
}

export async function act(
  ctx: OpsContext,
  task: string,
  action: HumanAction,
  opts: { comment?: string; option?: string | number; askId?: string; send?: boolean } = {},
) {
  const t = await getTask(ctx, task);
  return decided(ctx, await ctx.store.act(t.id, action, { comment: opts.comment, option: optionIndex(opts.option), askId: opts.askId, send: opts.send }), opts.comment, { keepSend: true });
}

export async function move(ctx: OpsContext, task: string, to: StateName, comment?: string, send?: boolean, resumeOn?: string | null, after?: string[] | null) {
  const t = await getTask(ctx, task);
  const moved = await ctx.store.move(t.id, to, { comment, send, resumeOn, resumeAfter: await taskIds(ctx, after) });
  // A move that changed nothing decided nothing: its comment is just the person's word, and takes a send back.
  return decided(ctx, moved, comment, { keepSend: moved.version !== t.version });
}

export async function snooze(ctx: OpsContext, task: string, clear: boolean, comment?: string) {
  const t = await getTask(ctx, task);
  if (clear) return decided(ctx, await ctx.store.unsnooze(t.id), comment);
  return decided(ctx, await ctx.store.snooze(t.id), comment, { keepPutOff: true });
}

/** A decision's comment also stays on the task as the person's comment, right after the decision (nothing when empty). */
async function decided(ctx: OpsContext, result: Task, comment: string | undefined, o?: { keepPutOff?: boolean; keepSend?: boolean }): Promise<Task> {
  const text = comment?.trim();
  if (text) await ctx.store.comment(result.id, text, YOU, o);
  return result;
}

const YOU = { kind: "human", name: "you" } as const;

export async function undo(ctx: OpsContext) {
  const org = await resolveOrg(ctx);
  return ctx.store.undo(org.id);
}

// ---------- agent side ----------

export function agentName(agent: string | undefined): string {
  if (!agent) throw new SwarmBoardError("validation", "no agent name; pass --agent NAME or set SWARM_BOARD_AGENT");
  return agent;
}

export interface ClaimInput {
  agent: string;
  /** Without a task, the oldest claimable task delegated to this agent (or to no one). */
  task?: string;
  ttlMs?: number;
  herdrWorkspace?: string;
  herdrPane?: string;
  sessionId?: string;
}

/** Returns null when nothing is claimable. */
export async function claim(ctx: OpsContext, input: ClaimInput) {
  const { agent, task, ...opts } = input;
  let taskId: string;
  if (task) {
    taskId = (await getTask(ctx, task)).id;
  } else {
    const org = await resolveOrg(ctx);
    const next = (await ctx.store.listClaimable(org.id)).find((t) => t.delegate === null || t.delegate === agent);
    if (!next) return null;
    taskId = next.id;
  }
  const result = await ctx.store.claimTask(taskId, { agent, ...opts });
  ctx.claimed?.set(result.task.id, result.run.id);
  return result;
}

/** Where the agent runs. A run claimed without it (the agent re-claimed by itself) gets it on the next heartbeat. */
export interface HerdrPlace {
  herdrWorkspace?: string;
  herdrPane?: string;
}

/** The agent moves the task it works on (the store says which moves need the person's words). */
export async function agentMove(ctx: OpsContext, task: string, to: StateName, agent: string, o: { reason?: string; said?: string; resumeOn?: string | null; after?: string[] | null }) {
  const t = await getTask(ctx, task);
  return ctx.store.agentMove(t.id, to, { agent, reason: o.reason ?? "", said: o.said, resumeOn: o.resumeOn, resumeAfter: await taskIds(ctx, o.after), run: caller(ctx, t.id) });
}

export async function heartbeat(ctx: OpsContext, task: string, agent: string, ttlMs?: number, place: HerdrPlace = {}) {
  const t = await getTask(ctx, task);
  const lease = await ctx.store.renewLease(t.id, agent, ttlMs, caller(ctx, t.id));
  const run = t.runs.find((r) => r.id === lease.runId);
  if (run && !run.herdrPane && place.herdrPane) {
    await ctx.store.updateRun(run.id, { herdrPane: place.herdrPane, herdrWorkspace: run.herdrWorkspace ?? place.herdrWorkspace ?? null });
  }
  return lease;
}

/** Names the next agent would read as the person's, or the Chief of Staff's. */
const NOT_AN_AGENT = /^(human|you|chief-of-staff)$/i;

/**
 * An agent's comment on any task of its org. On a task other than its own, its name says which task it writes from
 * ("codex (EX-7)"). Another org's ledger gets nothing of this one's.
 */
export async function comment(ctx: OpsContext, task: string, agent: string, body: string | undefined) {
  if (!/^[\w.-]+$/.test(agent) || NOT_AN_AGENT.test(agent)) throw new SwarmBoardError("validation", `${agent} is not an agent's name`);
  const t = await getTask(ctx, task);
  const text = body?.trim();
  if (!text) throw new SwarmBoardError("validation", "a comment needs a body (--body)");
  const own = t.id === ctx.task || !!ctx.claimed?.has(t.id) || t.runs.some((r) => r.id === ctx.run);
  const home = own ? t.id : (ctx.task ?? [...(ctx.claimed?.keys() ?? [])].at(-1));
  const from = home ? await getTask(ctx, home) : null;
  if (t.orgId !== (from?.orgId ?? (await resolveOrg(ctx)).id)) throw new SwarmBoardError("cross_org", `${t.identifier} belongs to another org: an agent comments inside its own`);
  return ctx.store.comment(t.id, text, { kind: "agent", name: own ? agent : `${agent} (${from?.identifier ?? "no task"})` });
}

export const NO_EFFECTS =
  "今の swarm-board は外への送信を swarm-board が代わりに実行しません(effect は使えません)。下書きを残すか、sb ask --kind permission で許可を取ってから自分で送ってください";

/**
 * Hands the output in and keeps it on the task as the agent's comment (named after the run), so a later agent can take over.
 * `artifacts`: files (copied into `<stateDir>/artifacts/<task id>/`) or http(s) URLs, listed on the output.
 */
export async function submit(
  ctx: OpsContext,
  task: string,
  agent: string,
  input: SubmitInput,
  attach: { artifacts?: readonly string[]; stateDir?: string; claims?: readonly SubmitClaim[] } = {},
) {
  if (input.effects?.length) throw new SwarmBoardError("validation", NO_EFFECTS);
  const t = await getTask(ctx, task);
  const runId = t.lease?.runId ?? t.runs.at(-1)?.id ?? "";
  const refs = attach.artifacts ?? [];
  let output = input.output;
  if (attach.claims?.length) {
    if (!output) throw new SwarmBoardError("validation", "claims need an output (--body)");
    await mustHold(ctx, t, agent);
    output = { ...output, claims: checkClaims(attach.claims) };
  }
  if (refs.length) {
    if (!output) throw new SwarmBoardError("validation", "--artifact needs an output (--body)");
    if (!attach.stateDir) throw new SwarmBoardError("validation", "no state folder to keep artifacts in (SWARM_BOARD_STATE_DIR)");
    await mustHold(ctx, t, agent);
    output = { ...output, artifacts: saveArtifacts(attach.stateDir, t.id, shortRun(runId), refs) };
  }
  const submitted = await ctx.store.submitForReview(t.id, agent, { ...input, output }, caller(ctx, t.id));
  const text = [output?.to ? `→ ${output.to}` : "", output?.body ?? input.note ?? "", artifactLines(output), claimLines(output?.claims as CheckedClaim[] | undefined)].filter(Boolean).join("\n\n");
  if (text.trim() && runId) await ctx.store.comment(t.id, runOutputComment(runId, "submitted", text), { kind: "agent", name: agent });
  return submitted;
}

function artifactLines(output: SubmitInput["output"]): string {
  const list = (output?.artifacts ?? []) as OutputArtifact[];
  return list.map((a) => ("file" in a ? `- 成果物: ${a.file}` : `- 成果物: ${a.url}`)).join("\n");
}

export interface AskInput {
  agent: string;
  kind?: AskKind;
  /** The question in the agent's words (stored verbatim as payload.question). */
  question?: string;
  options?: string[];
  /** Extra payload fields (e.g. the command a permission ask is about). */
  payload?: Record<string, unknown>;
}

/** Open an ask and wait until a human answers it. `timedOut` when `timeoutMs` passes first (the ask stays open). */
export async function ask(
  ctx: OpsContext,
  task: string,
  input: AskInput,
  wait: { timeoutMs?: number; pollMs?: number } = {},
): Promise<{ ask: Ask; timedOut: boolean }> {
  const t = await getTask(ctx, task);
  const payload: Record<string, unknown> = { ...input.payload };
  if (input.question !== undefined) payload.question = input.question;
  if (input.options?.length) payload.options = input.options.map((label) => ({ label }));
  const from = caller(ctx, t.id);
  const opened = await ctx.store.openAsk(t.id, { agent: input.agent, kind: input.kind ?? "question", payload, ...from });
  const deadline = wait.timeoutMs === undefined ? Infinity : Date.now() + wait.timeoutMs;
  const pollMs = wait.pollMs ?? 1000;
  for (;;) {
    const current = (await ctx.store.getAsk(opened.id))!;
    if (current.status !== "open") return { ask: current, timedOut: false };
    if (Date.now() >= deadline) return { ask: current, timedOut: true };
    // A lapsed lease cancels its questions: keep it while this call waits. Without a lease there is nothing to keep.
    if (opened.runId) await ctx.store.renewLease(t.id, input.agent, undefined, from).catch(ignoreLostLease);
    await new Promise((r) => setTimeout(r, Math.max(0, Math.min(pollMs, deadline - Date.now()))));
  }
}

function ignoreLostLease(e: unknown): void {
  if (!(e instanceof SwarmBoardError && e.code === "lease_not_held")) throw e;
}

export async function handoffs(ctx: OpsContext, project?: string) {
  const org = await resolveOrg(ctx);
  return ctx.store.listHandoffs(org.id, project);
}

/** Decision rules and the person's past decisions related to `query`, most related first. */
export async function rulesSearch(ctx: OpsContext, query: string, opts: { project?: string; limit?: number } = {}) {
  const org = await resolveOrg(ctx);
  return ctx.store.searchRules(org.id, query, opts);
}

/** Flat input shared by `sb tasks create` and the MCP tool. outcome/acceptance/form make the definition. */
export interface CreateInput {
  title: string;
  description?: string;
  state?: "Triage" | "Backlog" | "Todo";
  priority?: Priority;
  dueDate?: string;
  project?: string;
  initiative?: string;
  delegate?: string;
  labels?: string[];
  outcome?: string;
  acceptance?: string[];
  deliverableForm?: string;
  premises?: string[];
  attachments?: Attachment[];
  /** Parent task (id or identifier, e.g. "EX-107"). */
  parent?: string;
}

/** `byAgent`: an agent is filing it. Only the human may file a Todo without a definition. */
export async function createTask(ctx: OpsContext, input: CreateInput, { byAgent = false } = {}) {
  const org = await resolveOrg(ctx);
  const { outcome, acceptance, deliverableForm, parent, ...rest } = input;
  if (rest.initiative && !(await ctx.store.getInitiative(org.id, rest.initiative))) throw new SwarmBoardError("not_found", `initiative ${rest.initiative} not found`);
  const definition = outcome || acceptance?.length || deliverableForm
    ? { outcome: outcome ?? "", acceptance: acceptance ?? [], deliverableForm: deliverableForm ?? "" }
    : null;
  if (byAgent && rest.state === "Todo" && !definition) throw new SwarmBoardError("missing_definition", "Todo needs a definition (--outcome --acceptance --form); file it in Triage instead");
  const parentId = parent ? (await getTask(ctx, parent)).id : undefined;
  return ctx.store.createTask(org.id, { ...rest, definition, ...(parentId ? { parentId } : {}) });
}

/** The agent holding the task rewrites its definition (e.g. to absorb the person's comment on go), and says why. */
export async function redefine(ctx: OpsContext, task: string, agent: string, input: { outcome?: string; acceptance?: string[]; deliverableForm?: string; reason?: string }) {
  const t = await getTask(ctx, task);
  await mustHold(ctx, t, agent);
  const before = t.definition ?? { outcome: "", acceptance: [], deliverableForm: "" };
  const definition = {
    ...before,
    outcome: input.outcome ?? before.outcome,
    acceptance: input.acceptance?.length ? input.acceptance : before.acceptance,
    deliverableForm: input.deliverableForm ?? before.deliverableForm,
  };
  const actor = { kind: "agent", name: agent } as const;
  const updated = await ctx.store.updateTask(t.id, { definition }, actor);
  await ctx.store.comment(t.id, `定義を直した${input.reason ? `: ${input.reason}` : ""}`, actor);
  return updated;
}

/** Tasks whose definition and priority are still open to a draft: nobody has approved them for work. */
const DRAFTABLE: StateName[] = ["Triage", "Backlog"];

async function draftable(ctx: OpsContext, task: string): Promise<Task> {
  const t = await getTask(ctx, task);
  if (!DRAFTABLE.includes(t.state.name)) throw new SwarmBoardError("invalid_transition", `${t.identifier} is ${t.state.name}; only a Triage or Backlog task takes a draft`);
  return t;
}

/** An agent writes a definition draft on request. It does not approve it: a Triage task waits in the Inbox. */
export async function define(ctx: OpsContext, task: string, agent: string, input: { outcome?: string; acceptance?: string[]; deliverableForm?: string; reason?: string }) {
  const { outcome, acceptance, deliverableForm, reason } = input;
  if (!outcome?.trim() || !acceptance?.length || !deliverableForm?.trim()) throw new SwarmBoardError("validation", "a definition needs --outcome, --acceptance and --form");
  const t = await draftable(ctx, task);
  const actor = { kind: "agent", name: agent } as const;
  const updated = await ctx.store.updateTask(t.id, { definition: { outcome, acceptance, deliverableForm } }, actor);
  await ctx.store.comment(t.id, `定義の下書きを書いた${reason ? `: ${reason}` : ""}`, actor);
  return updated;
}

/** An agent judges the priority on request. Written as the agent's, so it is never taken for the person's answer. */
export async function prioritize(ctx: OpsContext, task: string, agent: string, priority: number, reason: string | undefined) {
  if (![1, 2, 3, 4].includes(priority)) throw new SwarmBoardError("validation", "priority must be 1 (Urgent) to 4 (Low)");
  if (!reason?.trim()) throw new SwarmBoardError("validation", "--reason says why this priority");
  const t = await getTask(ctx, task);
  if (["Done", "Canceled"].includes(t.state.name)) throw new SwarmBoardError("invalid_transition", `${t.identifier} is ${t.state.name}`);
  const actor = { kind: "agent", name: agent } as const;
  const updated = await ctx.store.updateTask(t.id, { priority: priority as Priority }, actor);
  await ctx.store.comment(t.id, `優先度 ${t.priority} → ${priority}: ${reason.trim()}`, actor, { keepSend: true });
  return updated;
}

// ---------- initiatives ----------

export async function listInitiatives(ctx: OpsContext) {
  const org = await resolveOrg(ctx);
  return ctx.store.listInitiatives(org.id);
}

async function mustInitiative(ctx: OpsContext, key: string) {
  const org = await resolveOrg(ctx);
  const initiative = await ctx.store.getInitiative(org.id, key);
  if (!initiative) throw new SwarmBoardError("not_found", `initiative ${key} not found`);
  return initiative;
}

/** The initiative with its posted updates, and how far its tasks are. */
export async function getInitiative(ctx: OpsContext, key: string) {
  const initiative = await mustInitiative(ctx, key);
  const updates = await ctx.store.listInitiativeUpdates(initiative.orgId, key);
  const tasks = await ctx.store.listTasks(initiative.orgId, { initiative: key });
  return { ...initiative, progress: progressOf(tasks), updates };
}

export async function cruxReviewFacts(ctx: OpsContext, date?: string) {
  if (date !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)))) throw new SwarmBoardError("validation", "--date must be YYYY-MM-DD");
  const org = await resolveOrg(ctx);
  return cruxFacts(await ctx.store.listTasks(org.id), { now: new Date(), date });
}

export async function createInitiative(ctx: OpsContext, input: InitiativeInput) {
  const org = await resolveOrg(ctx);
  return ctx.store.createInitiative(org.id, input);
}

export async function updateInitiative(ctx: OpsContext, key: string, patch: InitiativePatch) {
  const org = await resolveOrg(ctx);
  return ctx.store.updateInitiative(org.id, key, patch);
}

export async function postInitiativeUpdate(ctx: OpsContext, key: string, input: InitiativeUpdateInput) {
  const org = await resolveOrg(ctx);
  return ctx.store.postInitiativeUpdate(org.id, key, input);
}

export async function listInitiativeDrafts(ctx: OpsContext) {
  const org = await resolveOrg(ctx);
  return ctx.store.listInitiativeDrafts(org.id);
}

/** The initiative's oldest pending draft (a week left undecided stays behind the next ones). */
async function draftOf(ctx: OpsContext, key: string) {
  const draft = (await listInitiativeDrafts(ctx)).find((d) => d.initiativeKey === key);
  if (!draft) throw new SwarmBoardError("not_found", `no draft waits for ${key}`);
  return draft;
}

export async function approveInitiativeDraft(ctx: OpsContext, key: string, edits: Partial<InitiativeUpdateInput> = {}) {
  return ctx.store.approveInitiativeDraft((await draftOf(ctx, key)).id, edits);
}

/** Every pending draft as it is, oldest first. */
export async function approveAllInitiativeDrafts(ctx: OpsContext) {
  const posted = [];
  for (const d of await listInitiativeDrafts(ctx)) posted.push(await ctx.store.approveInitiativeDraft(d.id));
  return posted;
}

export async function rejectInitiativeDraft(ctx: OpsContext, key: string, comment?: string) {
  return ctx.store.rejectInitiativeDraft((await draftOf(ctx, key)).id, comment);
}

/** A project is a folder name. An agent (`agent`) only fills an empty one: moving a task to another folder is the person's. */
export async function setProject(ctx: OpsContext, task: string, project: string, agent: string | undefined) {
  if (!/^(?!\.{1,2}$)[A-Za-z0-9._-]+$/.test(project)) throw new SwarmBoardError("validation", `project must be a folder name, got ${project}`);
  const t = await getTask(ctx, task);
  if (agent && t.project) throw new SwarmBoardError("validation", `${t.identifier} already has the project ${t.project}: only the person changes it`);
  return ctx.store.updateTask(t.id, { project }, agent ? { kind: "agent", name: agent } : undefined);
}

/** The task's own initiative (it wins over the project's); null takes it off. */
export async function assignInitiative(ctx: OpsContext, task: string, key: string | null) {
  const t = await getTask(ctx, task);
  if (key && !(await ctx.store.getInitiative(t.orgId, key))) throw new SwarmBoardError("not_found", `initiative ${key} not found`);
  return ctx.store.updateTask(t.id, { initiative: key });
}

// ---------- inbox / orgs ----------

export async function inboxNext(ctx: OpsContext) {
  const org = await resolveOrg(ctx);
  return ctx.store.nextInboxItem(org.id);
}

export const listOrgs = ({ store }: OpsContext) => store.listOrgs();
export const createOrg = ({ store }: OpsContext, input: { key: string; name: string }) => store.createOrg(input);
