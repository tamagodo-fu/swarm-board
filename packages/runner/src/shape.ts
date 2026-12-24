// The shape triage gives a task (worker O): its size (batch, a chore / single; a task is never split), the initiative it moves,
// acceptance lines the agent can check apart from the ones the person judges, and the kind of work
// (which picks the pane's model). Parsed from the triage model's reply; anything unusable falls back
// to the plain "single task, no initiative" shape.
import type { Definition, Task } from "@swarm-board/core";
import { effortLine, isEffort, modelLine, type Effort, type PaneModel } from "./pane-model.ts";

export type Size = "batch" | "single";
export type Work = "implementation" | "complex-doc" | "other";

export interface Shape {
  size: Size;
  /** The chore's kind ("共有の承認"); set only for size "batch". */
  batchKind: string | null;
  /** A key of one of the org's open initiatives, or null (a chore). */
  initiative: string | null;
  /** Why a task without an initiative may still be High or Urgent. */
  highBecause: "due" | "outside" | null;
  work: Work;
  /** The pane's model triage chose (null: picked from `work`). Fable is never taken from the reply: only an explore task gets it. */
  model: Exclude<PaneModel, "fable"> | null;
  /** The pane's effort triage chose (null: Claude Code's default). */
  effort: Effort | null;
}

export const LABELS = {
  review: "shaping-review",
} as const;

/** Triage's history line for a chore it runs at once (and how the weekly grading knows it judged a batch). */
export const choreRunReason = (kind: string) => `雑務(${kind})なので定義の承認を通さず実行まで進める`;
export const CHORE_RUN = /雑務\(.+?\)なので定義の承認を通さず実行まで進める/;

export const PREFIX = { starts: "始められる条件: ", agent: "agent が確かめる: ", human: "人が判断する: " } as const;
/** The person judges at most this many lines of one task; with more, the gate never skips their approval. */
export const MAX_HUMAN_LINES = 2;

const MAX = { field: 1000, acceptance: 10, kind: 40 };
const cut = (s: string, n: number) => s.trim().slice(0, n);
const strings = (x: unknown): string[] | null =>
  Array.isArray(x) && x.every((a) => typeof a === "string") ? x.map((a: string) => a.trim()).filter(Boolean) : null;

/** `{outcome, startsWhen?, agentChecks, humanChecks, deliverableForm}` (or the older `acceptance` list). */
export function parseDefinition(x: unknown): Definition | null {
  const d = (x ?? null) as Record<string, unknown> | null;
  if (!d || typeof d.outcome !== "string" || !d.outcome.trim() || typeof d.deliverableForm !== "string" || !d.deliverableForm.trim()) return null;
  const agent = strings(d.agentChecks);
  const human = strings(d.humanChecks);
  let acceptance: string[];
  if (agent || human) {
    const starts = typeof d.startsWhen === "string" && d.startsWhen.trim() ? [PREFIX.starts + d.startsWhen.trim()] : [];
    acceptance = [...starts, ...(agent ?? []).map((a) => PREFIX.agent + a), ...(human ?? []).map((a) => PREFIX.human + a)];
  } else acceptance = strings(d.acceptance) ?? [];
  if (!acceptance.length) return null;
  return {
    outcome: cut(d.outcome, MAX.field),
    acceptance: acceptance.slice(0, MAX.acceptance).map((a) => cut(a, MAX.field)),
    deliverableForm: cut(d.deliverableForm, MAX.field),
  };
}

export const humanLines = (d: Definition | null) => (d?.acceptance ?? []).filter((a) => a.startsWith(PREFIX.human)).length;

export function parseShape(r: Record<string, unknown>, initiativeKeys: readonly string[]): Shape {
  const batchKind = r.size === "batch" && typeof r.batchKind === "string" && r.batchKind.trim() ? cut(r.batchKind, MAX.kind) : null;
  return {
    // A bundle needs a kind; anything else (a "split" reply too) is one task.
    size: batchKind ? "batch" : "single",
    batchKind,
    initiative: typeof r.initiative === "string" && initiativeKeys.includes(r.initiative) ? r.initiative : null,
    highBecause: r.highBecause === "due" || r.highBecause === "outside" ? r.highBecause : null,
    work: r.work === "implementation" || r.work === "complex-doc" ? r.work : "other",
    model: r.model === "sonnet" || r.model === "opus" ? r.model : null,
    effort: isEffort(r.effort) ? r.effort : null,
  };
}

const WORK_LABEL: Record<Work, string> = { implementation: "実装", "complex-doc": "複雑な資料の作成", other: "実装・複雑な資料の作成ではない" };

/** Triage's history lines for the pane: the model (its own choice, else Opus for implementation and complex
 * documents, Sonnet otherwise) and, when chosen, the effort. */
export function paneLines(shape: Pick<Shape, "work" | "model" | "effort">, explore = false): string[] {
  const model = explore ? "fable" : (shape.model ?? (shape.work === "other" ? "sonnet" : "opus"));
  return [modelLine(model, explore ? "explore" : WORK_LABEL[shape.work]), ...(shape.effort ? [effortLine(shape.effort, WORK_LABEL[shape.work])] : [])];
}

/** Triage no longer splits. Parents split before that stay containers: the runner does not start an agent on them. */
export const isSplitParent = (t: Task) => t.labels.includes("split-parent");
