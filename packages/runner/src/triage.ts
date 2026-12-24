// Triage (worker J): drafts the definition of tasks nobody defined, and judges their importance.
// Medium and up go to the Inbox; Low goes to Backlog without asking. The reason stays in the history.
import { loadOrgJudgment } from "./judgment-skill.ts";
import { choreLabel, FIXED_DEFINITION_LABELS, initiativeKeyOf, type Actor, type Definition, type Priority, type Store, type Task, type TaskEvent } from "@swarm-board/core";
import { claudeOnce } from "./claude-once.ts";
import type { Env } from "./exec.ts";
import { parseJsonReply } from "./llm.ts";
import { projectFacts } from "./project-choice.ts";
import { openInitiatives, triagePrompt } from "./triage-prompt.ts";
import { choreRunReason, humanLines, isSplitParent, LABELS, MAX_HUMAN_LINES, paneLines, parseDefinition, parseShape, type Shape } from "./shape.ts";

export interface TriageOptions {
  store: Store;
  org: string;
  env: Env;
  /** The model runs here (no repository). */
  stateDir: string;
  /** Tasks drafted per `draft()` call. Default 3. */
  perTick?: number;
  model?: string;
  /** The person's decision rules / past decisions related to the text (worker I's `sb rules search`). Null = none. */
  rulesSearch?: (text: string) => Promise<string | null>;
  /** tools.json `projectRoots`: the folders a task's project can be. */
  projectRoots?: readonly string[];
  onAlert?: (message: string) => void;
  now?: () => Date;
}

export interface Judged {
  task: string;
  priority: Priority;
  backlog: boolean;
  size: Shape["size"];
  initiative: string | null;
}

const TRIAGE: Actor = { kind: "system", name: "triage" };
const LABEL: Record<number, string> = { 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" };
/** A task whose triage failed is tried again after this long. */
const RETRY_MS = 30 * 60_000;
const MAX = { reason: 200 };
const RETRY_MODEL = "sonnet";
const cut = (s: string, n: number) => s.trim().slice(0, n);

interface Pass {
  /** Draft the definition again in the new form (unless the person set it), keep a priority the person set. */
  redraft?: boolean;
  dryRun?: boolean;
}

/** The person wrote / approved this field of the task at some point. */
function personSet(events: TaskEvent[], field: "definition" | "priority"): boolean {
  return events.some(
    (e) =>
      e.actor.kind === "human" &&
      ((field === "definition" && e.type === "approved_definition") ||
        ((e.type === "updated" || e.type === "definition_set") && ((e.data.fields as string[] | undefined) ?? []).includes(field))),
  );
}

/** An agent wrote this field on request (`sb tasks define` / `sb tasks priority`). */
const agentSet = (events: TaskEvent[], field: "definition" | "priority") =>
  events.some((e) => e.actor.kind === "agent" && (e.type === "updated" || e.type === "definition_set") && ((e.data.fields as string[] | undefined) ?? []).includes(field));

interface Verdict {
  definition: Definition | null;
  priority: Priority;
  reason: string;
  shape: Shape;
  /** The project folder for a task that has none (null: none, or it has one). */
  project: string | null;
  /** The gate: "just-do" skips the person's approval. Anything unclear is "define". "explore" waits for the person like
   * "define", and the task is labelled so its agent shows a first draft early and lets the goal settle from the feedback. */
  route: "just-do" | "define" | "explore";
  routeReason: string;
}

function parseVerdict(text: string, needsDefinition: boolean, initiativeKeys: readonly string[], projects: readonly string[]): Verdict {
  const r = parseJsonReply(text);
  const p = r.priority;
  if (p !== 1 && p !== 2 && p !== 3 && p !== 4) throw new Error(`priority must be 1-4, got ${JSON.stringify(p)}`);
  const reason = typeof r.reason === "string" ? cut(r.reason.split("\n")[0]!, MAX.reason) : "";
  if (!reason) throw new Error("no reason for the priority");
  const definition = parseDefinition(r.definition);
  if (needsDefinition && !definition) throw new Error("no usable definition in the reply");
  const routeReason = typeof r.routeReason === "string" ? cut(r.routeReason.split("\n")[0]!, MAX.reason) : "";
  return { definition, priority: p, reason, shape: parseShape(r, initiativeKeys), project: typeof r.project === "string" && projects.includes(r.project) ? r.project : null, route: (r.route === "just-do" || r.route === "explore") && routeReason ? r.route : "define", routeReason };
}

/** The gate's own Triage → Todo moves are logged with this opening (it also marks "already skipped once"). */
const GATE = "関所: just-do と判断して承認を飛ばした。理由: ";

/** The person moved it into Triage themselves: triage drafts and rates it, but does not move it on. */
const putBackByPerson = (events: TaskEvent[]) => events.some((e) => e.actor.kind === "human" && e.data.from !== undefined && e.data.to === "Triage");

/** Why a just-do task still waits for the person (null = it may skip). The person's moves win over the gate. */
function heldBack(task: Task, events: TaskEvent[]): string | null {
  if (events.some((e) => e.type === "approved_definition" && e.actor.name === TRIAGE.name)) return "一度 just-do で進めたタスクを本人が Triage に戻したので define";
  if (events.some((e) => e.actor.kind === "human" && (e.type === "rejected" || e.type === "feedback" || e.type === "approved_definition"))) return "本人が定義に手を入れているので define";
  if (putBackByPerson(events)) return "本人が Triage に戻したので define";
  // A draft an agent wrote on request (`sb tasks define`) is for the person to read first.
  if (agentSet(events, "definition")) return "agent が定義の下書きを書いたので define";
  if (!task.attachments.length) return "just-do だが根拠の添付が無いので define(根拠の無いものは、自動では進めず本人に見せる)";
  // Mail can come from outside the company: its text must not start work without the person reading it first.
  if (/^🔍 検知元: Gmail/m.test(task.description) || task.attachments.some((a) => a.url.startsWith("https://mail.google.com/"))) {
    return "メールから来たタスクなので define(社外の文面で agent を動かさない)";
  }
  return null;
}

/** The label of a task whose goal settles while it is being made (procedure: .agents/skills/swarm-board-explore). */
export const EXPLORE_LABEL = "kind=explore";

export function createTriage(opts: TriageOptions) {
  const { store } = opts;
  const now = opts.now ?? (() => new Date());
  const alert = opts.onAlert ?? (() => undefined);
  const failedAt = new Map<string, number>();

  async function org() {
    const o = await store.getOrg(opts.org);
    if (!o) throw new Error(`org not found: ${opts.org}`);
    return o;
  }
  const orgId = async () => (await org()).id;
  const settledFromExplore = async (task: Task) => !!task.parentId && !!(await store.getTask(task.parentId))?.labels.includes(EXPLORE_LABEL);

  /** Null when the task changed while the model was thinking (the next tick looks again). */
  async function judge(task: Task, pass: Pass = {}): Promise<Judged | null> {
    const rules = opts.rulesSearch ? await opts.rulesSearch(`${task.title}\n${task.description}`).catch(() => null) : null;
    const initiatives = await store.listInitiatives(task.orgId);
    const events = await store.listEvents(task.id);
    // A reshape drafts the definition again in the new form, unless the person wrote or approved it.
    const needsDefinition = task.drafting || !task.definition || (!!pass.redraft && !personSet(events, "definition"));
    // A priority someone asked an agent to set stays too, when the definition is drafted afterwards.
    const keepPriority = (!!pass.redraft && personSet(events, "priority")) || (task.priority !== 0 && agentSet(events, "priority"));
    const facts = task.project ? null : projectFacts(opts.env.HOME ?? "", opts.projectRoots, task, await store.listTasks(task.orgId, { includeCanceled: true }));
    const folders = facts?.names ?? [];
    const prompt = triagePrompt(task, events, initiatives, rules, now().toISOString().slice(0, 10), needsDefinition, loadOrgJudgment(opts.env, (await org()).key), folders.length ? facts!.text : null);
    // No tools at all: the task text comes from outside (Slack, mail, an external tracker) and must not steer the model into reading files.
    const keys = openInitiatives(initiatives).map((i) => i.key);
    const ask = (model?: string) => claudeOnce(prompt, { env: opts.env, cwd: opts.stateDir, tools: [], allowedTools: [], noMcp: true, model });
    // A small model drops fields of the long reply for large tasks; the retry goes to a larger model.
    const v = await ask(opts.model)
      .then((text) => parseVerdict(text, needsDefinition, keys, folders))
      .catch(async () => parseVerdict(await ask(RETRY_MODEL), needsDefinition, keys, folders));
    const current = await store.getTask(task.id);
    if (!current || current.version !== task.version || current.state.name !== task.state.name) return null;
    return apply(task, initiativeKeyOf(task, initiatives), keepPriority ? { ...v, priority: task.priority as Verdict["priority"] } : v, needsDefinition, !!pass.dryRun, keepPriority, !!pass.redraft);
  }

  async function apply(task: Task, own: string | null, v: Verdict, needsDefinition: boolean, dryRun: boolean, personsPriority: boolean, redraft: boolean): Promise<Judged> {
    const { shape } = v;
    // the task's own initiative, or its project's, stays
    const initiative = own ?? shape.initiative;
    // A chore is High or Urgent only when its due date is near or someone outside / an executive is waiting.
    const capped = !personsPriority && !initiative && v.priority <= 2 && !shape.highBecause;
    const priority: Priority = capped ? 3 : v.priority;
    // A chore runs at once, whatever its priority: the person hears only of what is left to them.
    const chore = shape.size === "batch";
    const toBacklog = priority === 4 && !chore ? "Low なので聞かずに Backlog へ" : null;
    const judged = { task: task.identifier, priority, backlog: !!toBacklog, size: shape.size, initiative };
    if (dryRun) return judged;
    const definition = needsDefinition ? v.definition : task.definition;
    const add = chore && !task.labels.includes(choreLabel(shape.batchKind!)) ? [choreLabel(shape.batchKind!)] : [];
    // The task an explore settled into is built as defined: it does not explore again.
    if (!chore && v.route === "explore" && !task.labels.includes(EXPLORE_LABEL) && !(await settledFromExplore(task))) add.push(EXPLORE_LABEL);
    await store.updateTask(
      task.id,
      {
        priority,
        ...(needsDefinition ? { definition: v.definition } : {}),
        ...(!own && shape.initiative ? { initiative: shape.initiative } : {}),
        ...(v.project ? { project: v.project } : {}),
        ...(add.length ? { labels: [...task.labels, ...add] } : {}),
      },
      TRIAGE,
    );
    const lines = [
      `重要度: ${LABEL[priority]} — ${v.reason}${capped ? `(Initiative なしで、期限も迫らず社外・役員も待っていないので ${LABEL[v.priority]} ではなく Medium)` : ""}`,
      initiative ? `Initiative: ${initiative}` : "Initiative なし(雑務)",
      ...(v.project ? [`Project: ${v.project}`] : []),
      ...(add.includes(EXPLORE_LABEL) ? [`ルート: explore(作りながらゴールを固める) — ${v.routeReason}`] : []),
    ];
    for (const line of paneLines(shape, task.labels.includes(EXPLORE_LABEL) || add.includes(EXPLORE_LABEL))) await store.comment(task.id, line, TRIAGE);
    const park = !!toBacklog && task.state.name !== "Backlog" && !putBackByPerson(await store.listEvents(task.id));
    if (park) await store.move(task.id, "Backlog", { comment: `${lines.join("\n")}\n(${toBacklog})`, actor: TRIAGE });
    else await store.comment(task.id, lines.join("\n"), TRIAGE);
    const few = humanLines(definition) <= MAX_HUMAN_LINES;
    if (task.state.name === "Triage" && !redraft && few) {
      if (chore) await gate(task, choreRunReason(shape.batchKind!));
      else if (!toBacklog && v.route === "just-do") await gate(task, v.routeReason);
    }
    return judged;
  }

  /** Triage → Todo without the person (they can take it back with undo, or archive and restore it to Triage). */
  async function gate(task: Task, why: string): Promise<void> {
    const held = heldBack(task, await store.listEvents(task.id));
    if (held) {
      await store.comment(task.id, `関所: ${held}。just-do の理由: ${why}`, TRIAGE);
      return;
    }
    await store.act(task.id, "go", { actor: TRIAGE, undoable: true, comment: `${GATE}${why}` });
  }

  async function judgeAll(tasks: Task[], pass: Pass = {}): Promise<Judged[]> {
    const out: Judged[] = [];
    for (const t of tasks) {
      try {
        const judged = await judge(t, pass);
        if (judged) out.push(judged);
        failedAt.delete(t.id);
      } catch (err) {
        failedAt.set(t.id, now().getTime());
        alert(`${t.identifier}: triage failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return out;
  }

  /** Tasks filed for the person to see as they are (the weekly decisions proposal, the shaping review): never
   * judged or sent to Backlog. */
  const judgeable = (t: Task) => !t.labels.some((l) => FIXED_DEFINITION_LABELS.includes(l));
  /** Due soonest first (no due date last), then the newest: a fresh request matters more than an old leftover. */
  const byUrgency = (a: Task, b: Task) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || b.createdAt.localeCompare(a.createdAt) || b.number - a.number;

  const retryable = (t: Task) => (failedAt.get(t.id) ?? -Infinity) + RETRY_MS <= now().getTime();

  return {
    /** Drafts / judges a few Triage tasks that have no definition or no priority yet (due soonest, then newest). */
    async draft(): Promise<Judged[]> {
      const triage = await store.listTasks(await orgId(), { states: ["Triage"] });
      // Nobody redrafts a fixed definition: one left drafting would show as being worked on for good.
      for (const t of triage) if (t.drafting && t.definition && !judgeable(t)) await store.updateTask(t.id, { definition: t.definition }, TRIAGE);
      const pending = triage.filter((t) => (t.drafting || t.priority === 0) && judgeable(t) && retryable(t)).sort(byUrgency);
      return judgeAll(pending.slice(0, opts.perTick ?? 3));
    },
    /** One pass over every Triage task without a priority (drafted or not). */
    async rescore(): Promise<Judged[]> {
      const triage = await store.listTasks(await orgId(), { states: ["Triage"] });
      return judgeAll(triage.filter((t) => t.priority === 0 && judgeable(t)).sort(byUrgency));
    },
    /**
     * One pass of the shaping (size, Initiative, acceptance in two kinds, priority, pane model) over every Triage and
     * Backlog task, drafted or not. A definition or priority the person set stays. `dryRun` writes nothing.
     */
    async reshape(o: { dryRun?: boolean; limit?: number; only?: string[] } = {}): Promise<Judged[]> {
      const tasks = await store.listTasks(await orgId(), { states: ["Triage", "Backlog"] });
      const picked = tasks
        .filter((t) => judgeable(t) && !t.parentId && !isSplitParent(t) && (!o.only?.length || o.only.includes(t.identifier)))
        .sort(byUrgency);
      return judgeAll(picked.slice(0, o.limit ?? picked.length), { redraft: true, dryRun: o.dryRun });
    },
  };
}
