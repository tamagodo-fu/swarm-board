// The answer key for the judgement skill (step 2): each time triage judged a task, what the person's handling
// says the right judgement was. One case per triage judgement; a judgement gets a correct answer only where the
// person's handling settles it (see `goldOf`; the table is in docs/reports/dd-judgment-skills.md).
import type { Definition, Priority, Task, TaskEvent } from "@swarm-board/core";
import { EFFORT_LINE, MODEL_LINE, type Effort, type PaneModel } from "./pane-model.ts";
import { isEffort } from "./pane-model.ts";
import { CHORE_RUN, type Size } from "./shape.ts";

/** Triage's judgements, the Chief of Staff's (answer key: chief-of-staff-cases.ts), the weekly report's (weekly-cases.ts),
 * and intake / auto close / decisions proposal (ledger-cases.ts). */
export const JUDGMENTS = ["routing", "definition", "priority", "initiative", "size", "model", "effort", "chief-of-staff-route", "chief-of-staff-order", "weekly-report", "intake", "auto-close", "decisions"] as const;
export type Judgment = (typeof JUDGMENTS)[number];
export type Route = "just-do" | "define";

export interface Gold<T> {
  value: T;
  /** Which event made it the answer (Japanese, for the report). */
  source: string;
}

/** What triage decided, read back from its history lines. */
export interface TriageSaid {
  priority: Priority;
  initiative: string | null;
  size: Size;
  route: Route;
  model: PaneModel | null;
  effort: Effort | null;
}

export interface JudgmentCase {
  task: string;
  taskId: string;
  judgedAt: string;
  /** What triage saw, for judging again: the task without what triage or the person added later, and the history before. */
  input: { task: Task; events: TaskEvent[] };
  triage: TriageSaid;
  gold: {
    routing?: Gold<Route>;
    definition?: Gold<Definition>;
    priority?: Gold<Priority>;
    initiative?: Gold<string | null>;
    size?: Gold<Size>;
    model?: Gold<PaneModel>;
    effort?: Gold<Effort>;
  };
  /** The person's words on the case (go / reject / archive / feedback comments): material for improving the skill. */
  notes: string[];
}

const LEVEL: Record<string, Priority> = { Urgent: 1, High: 2, Medium: 3, Low: 4 };
const JUDGED = /^重要度: (Urgent|High|Medium|Low)/;
const DECISIONS = new Set(["approved_definition", "approved_output", "rejected", "archived", "completed_by_human", "feedback", "stopped", "undo"]);
/** Archived because it was done elsewhere or filed twice: says nothing about how much it mattered. */
const NOT_ABOUT_WEIGHT = /重複|もう.{0,6}(やった|終わ)|済み|終わってる/;
/** Labels triage (or the shaping jobs) add: not part of what triage saw. */
const ADDED_LABEL = /^(chore:|chore-bundle$|split-)/;

const isTriage = (e: TaskEvent) => e.actor.kind === "system" && e.actor.name === "triage";
const human = (e: TaskEvent) => e.actor.kind === "human";
const touches = (e: TaskEvent, field: string) => (e.type === "updated" || e.type === "definition_set") && ((e.data.fields as string[] | undefined) ?? []).includes(field);

/** The task row just before a human action (core keeps it for undo). Null when absent. */
function before(e: TaskEvent): { definition: Definition | null; priority: number } | null {
  const rows = (e.data.undo as { before?: Array<[string, Record<string, unknown>]> } | undefined)?.before;
  const row = rows?.find(([table]) => table === "tasks")?.[1];
  if (!row) return null;
  const def = typeof row.definition === "string" ? (JSON.parse(row.definition) as Definition | null) : ((row.definition as Definition | null) ?? null);
  return { definition: def, priority: Number(row.priority) };
}

function said(judged: TaskEvent, window: TaskEvent[]): TriageSaid {
  const lines = judged.body.split("\n");
  // "Goal: " is the same line as written before initiatives
  const initiativeLine = lines.map((l) => /^(?:Initiative|Goal): (.+)$/.exec(l)?.[1]?.trim()).find(Boolean);
  const mine = window.filter(isTriage);
  const pane = (re: RegExp) => mine.map((e) => re.exec(e.body.trim())?.[1]).filter(Boolean).at(-1) ?? null;
  const model = pane(MODEL_LINE);
  const effort = pane(EFFORT_LINE);
  return {
    priority: LEVEL[JUDGED.exec(judged.body)![1]!]!,
    initiative: initiativeLine ?? null,
    // Chores were bundled once; now triage runs them at once.
    size: judged.body.includes("束にまとめ") || mine.some((e) => CHORE_RUN.test(e.body)) ? "batch" : "single",
    route: mine.some((e) => e.body.startsWith("関所:") || e.type === "approved_definition") ? "just-do" : "define",
    model: model === "sonnet" || model === "opus" ? model : null,
    effort: isEffort(effort) ? effort : null,
  };
}

/** The correct answers this case's events settle. `task` is the task now; `later` are the events after the window. */
function goldOf(judged: TaskEvent, t: TriageSaid, window: TaskEvent[], task: Task, later: TaskEvent[]): JudgmentCase["gold"] {
  const g: JudgmentCase["gold"] = {};
  const decision = window.find((e) => human(e) && DECISIONS.has(e.type));
  const went = decision && ["approved_definition", "approved_output", "completed_by_human"].includes(decision.type);
  const comment = decision?.body.trim() ?? "";
  const lastChange = (field: string) => [...window, ...later].filter((e) => touches(e, field)).at(-1);

  // Priority and Initiative: the person's change wins; going ahead keeps triage's; an archive (not done elsewhere) is Low.
  const pChange = window.find((e) => human(e) && touches(e, "priority"));
  if (pChange && lastChange("priority") === pChange) g.priority = { value: task.priority as Priority, source: "本人が優先度を付け替えた" };
  else if (went) g.priority = { value: t.priority, source: "本人がそのまま進めた" };
  else if (decision?.type === "archived" && !NOT_ABOUT_WEIGHT.test(comment)) g.priority = { value: 4, source: "本人がアーカイブした(要らない)" };
  const iChange = window.find((e) => human(e) && (touches(e, "initiative") || touches(e, "goal")));
  const lastMoved = [...window, ...later].filter((e) => touches(e, "initiative") || touches(e, "goal")).at(-1);
  if (iChange && lastMoved === iChange) g.initiative = { value: task.initiative, source: "本人が Initiative を付け替えた" };
  else if (went) g.initiative = { value: t.initiative, source: "本人がそのまま進めた" };

  // Definition: what the person went ahead with; with a go comment, the agent's rewrite that absorbed it.
  const go = window.find((e) => human(e) && e.type === "approved_definition");
  if (go && !go.body.trim()) {
    const d = before(go)?.definition ?? task.definition;
    if (d) g.definition = { value: d, source: "本人が定義を go した" };
  } else if (go) {
    const rewrite = [...window, ...later].find((e) => e.seq > go.seq && e.actor.kind === "agent" && touches(e, "definition"));
    if (rewrite && lastChange("definition") === rewrite && task.definition) g.definition = { value: task.definition, source: "go のコメントを受けて agent が書き直した定義" };
  }

  // Size: triage never splits, so an old split proposal was one task; a plain go keeps triage's size.
  if (judged.body.includes("分割の案")) g.size = { value: "single", source: "本人の指示でタスクは分割しない" };
  else if (went && !comment) g.size = { value: t.size, source: "本人がそのまま進めた" };

  // Routing: a just-do the person stopped or sent back needed them; one accepted as it came was fine.
  const after = window.filter(human);
  if (t.route === "just-do") {
    const back = after.find((e) => ["stopped", "rejected", "feedback", "undo"].includes(e.type) || (e.type === "state_changed" && e.data.to === "Triage"));
    if (back) g.routing = { value: "define", source: "just-do で進めたタスクを本人が止めた・差し戻した" };
    else if (after.some((e) => e.type === "approved_output")) g.routing = { value: "just-do", source: "just-do の output を本人がそのまま受け入れた" };
  } else if (decision && (decision.type === "rejected" || (decision.type === "approved_definition" && comment))) {
    g.routing = { value: "define", source: decision.type === "rejected" ? "本人が定義を棄却した" : "本人が go にコメントで直しを付けた" };
  }

  // Model and effort: the person's line wins; a first submission accepted without feedback keeps triage's.
  const personPane = (re: RegExp) => after.map((e) => (e.type === "comment" ? re.exec(e.body.trim())?.[1] : undefined)).filter(Boolean).at(-1);
  const pm = personPane(MODEL_LINE);
  const pe = personPane(EFFORT_LINE);
  const submitted = window.find((e) => e.type === "submitted");
  const firstVerdict = submitted && window.find((e) => e.seq > submitted.seq && human(e) && ["approved_output", "feedback", "rejected"].includes(e.type));
  const acceptedFirst = firstVerdict?.type === "approved_output";
  if (pm === "sonnet" || pm === "opus") g.model = { value: pm, source: "本人がモデルを上書きした" };
  else if (acceptedFirst && t.model) g.model = { value: t.model, source: "1 回目の提出がそのまま受け入れられた" };
  if (isEffort(pe)) g.effort = { value: pe, source: "本人が effort を上書きした" };
  else if (acceptedFirst && t.effort) g.effort = { value: t.effort, source: "1 回目の提出がそのまま受け入れられた" };
  return g;
}

/** The task as triage saw it: no definition, Initiative or priority yet, without the labels triage added. */
const asSeen = (task: Task): Task => ({ ...task, initiative: null, definition: null, drafting: true, priority: 0 as Priority, labels: task.labels.filter((l) => !ADDED_LABEL.test(l)) });

/** Every triage judgement of the task made in [since, until), with the answers the person's handling gives. */
export function casesOf(task: Task, events: TaskEvent[], since: string, until: string): JudgmentCase[] {
  const judged = events.filter((e) => isTriage(e) && JUDGED.test(e.body));
  // A pass of triage writes its updates and pane lines just before its judgement line: the pass starts after the
  // last event of anyone else.
  const passStart = (j: TaskEvent) => events.findLast((e) => e.seq < j.seq && !isTriage(e))?.seq ?? -1;
  return judged.flatMap((j, i) => {
    if (j.createdAt < since || j.createdAt >= until) return [];
    const start = passStart(j);
    const next = judged[i + 1] ? passStart(judged[i + 1]!) + 1 : Infinity;
    if (next <= j.seq) return []; // judged again before anyone acted: the later judgement stands
    const window = events.filter((e) => e.seq > start && e.seq < next);
    const later = events.filter((e) => e.seq >= next);
    const triage = said(j, window);
    const notes = window.filter((e) => human(e) && DECISIONS.has(e.type) && e.body.trim()).map((e) => `${e.type}: ${e.body.trim()}`);
    return [{ task: task.identifier, taskId: task.id, judgedAt: j.createdAt, input: { task: asSeen(task), events: events.filter((e) => e.seq <= start) }, triage, gold: goldOf(j, triage, window, task, later), notes }];
  });
}
