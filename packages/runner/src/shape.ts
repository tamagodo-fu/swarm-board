// The shape triage gives a task (worker O): its size (bundle / single / split), the initiative it moves,
// acceptance lines the agent can check apart from the ones the person judges, and the kind of work
// (which picks the pane's model). Parsed from the triage model's reply; anything unusable falls back
// to the plain "single task, no initiative" shape.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Definition } from "@swarm-board/core";
import { effortLine, isEffort, modelLine, type Effort, type PaneModel } from "./pane-model.ts";

export type Size = "batch" | "single" | "split";
export type Work = "implementation" | "complex-doc" | "other";

export interface ChildDraft {
  title: string;
  definition: Definition;
}

export interface Shape {
  size: Size;
  /** The chore's kind ("共有の承認"); set only for size "batch". */
  batchKind: string | null;
  /** A key of one of the org's open initiatives, or null (a chore). */
  initiative: string | null;
  /** Why a task without an initiative may still be High or Urgent. */
  highBecause: "due" | "outside" | null;
  work: Work;
  /** The pane's model triage chose (null: picked from `work`). Fable is never taken. */
  model: PaneModel | null;
  /** The pane's effort triage chose (null: Claude Code's default). */
  effort: Effort | null;
  /** Sub-task drafts; only for size "split". */
  children: ChildDraft[];
}

export const LABELS = {
  bundleOf: (kind: string) => `chore:${kind}`,
  bundle: "chore-bundle",
  splitProposed: "split-proposed",
  splitParent: "split-parent",
  splitCandidate: "split-candidate",
  review: "shaping-review",
} as const;

export const PREFIX = { starts: "始められる条件: ", agent: "agent が確かめる: ", human: "人が判断する: " } as const;
/** The person judges at most this many lines of one task; more makes it a split candidate. */
export const MAX_HUMAN_LINES = 2;

const MAX = { field: 1000, acceptance: 10, kind: 40, children: 8 };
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
  const size: Size = r.size === "batch" || r.size === "split" ? r.size : "single";
  const batchKind = size === "batch" && typeof r.batchKind === "string" && r.batchKind.trim() ? cut(r.batchKind, MAX.kind) : null;
  const children = size === "split" && Array.isArray(r.children)
    ? r.children.flatMap((c: unknown) => {
        const x = (c ?? {}) as Record<string, unknown>;
        const definition = parseDefinition(x);
        return typeof x.title === "string" && x.title.trim() && definition ? [{ title: cut(x.title, 200), definition }] : [];
      }).slice(0, MAX.children)
    : [];
  return {
    // A bundle needs a kind, a split needs at least two children; otherwise it stays one task.
    size: (size === "batch" && !batchKind) || (size === "split" && children.length < 2) ? "single" : size,
    batchKind,
    initiative: typeof r.initiative === "string" && initiativeKeys.includes(r.initiative) ? r.initiative : null,
    highBecause: r.highBecause === "due" || r.highBecause === "outside" ? r.highBecause : null,
    work: r.work === "implementation" || r.work === "complex-doc" ? r.work : "other",
    model: r.model === "sonnet" || r.model === "opus" ? r.model : null,
    effort: isEffort(r.effort) ? r.effort : null,
    children: size === "split" ? children : [],
  };
}

const WORK_LABEL: Record<Work, string> = { implementation: "実装", "complex-doc": "複雑な資料の作成", other: "実装・複雑な資料の作成ではない" };

/** Triage's history lines for the pane: the model (its own choice, else Opus for implementation and complex
 * documents, Sonnet otherwise) and, when chosen, the effort. */
export function paneLines(shape: Pick<Shape, "work" | "model" | "effort">): string[] {
  const model = shape.model ?? (shape.work === "other" ? "sonnet" : "opus");
  return [modelLine(model, WORK_LABEL[shape.work]), ...(shape.effort ? [effortLine(shape.effort, WORK_LABEL[shape.work])] : [])];
}

// ---------- split proposals (kept until the person goes the parent) ----------

const splitPath = (stateDir: string, taskId: string) => join(stateDir, "shaping", "splits", `${taskId}.json`);

export function saveSplit(stateDir: string, taskId: string, children: ChildDraft[]): void {
  mkdirSync(join(stateDir, "shaping", "splits"), { recursive: true });
  writeFileSync(splitPath(stateDir, taskId), JSON.stringify(children, null, 2));
}

export function loadSplit(stateDir: string, taskId: string): ChildDraft[] | null {
  try {
    return JSON.parse(readFileSync(splitPath(stateDir, taskId), "utf8")) as ChildDraft[];
  } catch {
    return null;
  }
}

export const dropSplit = (stateDir: string, taskId: string) => rmSync(splitPath(stateDir, taskId), { force: true });

export const splitLines = (children: ChildDraft[]) =>
  ["分割の案(本人が go したら、この親の子として起票する):", ...children.map((c, i) => `${i + 1}. ${c.title} — ${c.definition.outcome}`)].join("\n");
