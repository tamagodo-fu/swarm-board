// Which model a Claude Code worker pane runs on (本人の決定 2026-11-26): Sonnet by default, Opus only for
// implementation and complex documents, never Fable. Triage writes its judgement as a line in the task's
// history; the person can override it from the board with the same line. The latest line wins.
import type { TaskEvent } from "@swarm-board/core";

export type PaneModel = "sonnet" | "opus";
/** Claude Code's `--effort`. `max` and `ultracode` are not used for worker panes (cost). */
export const EFFORTS = ["low", "medium", "high", "xhigh"] as const;
export type Effort = (typeof EFFORTS)[number];
export const isEffort = (x: unknown): x is Effort => (EFFORTS as readonly unknown[]).includes(x);

export interface PaneModelChoice {
  model: PaneModel;
  /** Why, in Japanese, for the task's history. */
  reason: string;
  /** Null: Claude Code's default effort. */
  effort?: Effort | null;
}

/** `pane のモデル: opus — 実装`: written by triage or by the person (board / `sb`). */
export const MODEL_LINE = /^pane のモデル[:：]\s*([a-z]+)\s*(?:[—–-]+\s*(.*))?$/;

export const modelLine = (model: string, reason?: string) => `pane のモデル: ${model}${reason ? ` — ${reason}` : ""}`;

/** `pane の effort: high — 実装`: written by triage or by the person, like the model line. */
export const EFFORT_LINE = /^pane の effort[:：]\s*([a-z]+)\s*(?:[—–-]+\s*(.*))?$/;

export const effortLine = (effort: string, reason?: string) => `pane の effort: ${effort}${reason ? ` — ${reason}` : ""}`;

/** The latest effort line from triage or the person (agents' lines do not count). */
export function choosePaneEffort(events: TaskEvent[]): Effort | null {
  for (const e of [...events].reverse()) {
    if (e.type !== "comment" || e.actor.kind === "agent") continue;
    const m = EFFORT_LINE.exec(e.body.trim());
    if (m && isEffort(m[1])) return m[1];
  }
  return null;
}

export function choosePaneModel(events: TaskEvent[]): PaneModelChoice {
  const notes: string[] = [];
  for (const e of [...events].reverse()) {
    if (e.type !== "comment" || e.actor.kind === "agent") continue;
    const m = MODEL_LINE.exec(e.body.trim());
    if (!m) continue;
    const model = m[1]!;
    if (model === "fable") {
      notes.push("Fable は worker の pane に使わない");
      continue;
    }
    if (model !== "sonnet" && model !== "opus") continue;
    const why = e.actor.kind === "human" ? "本人の指定" : (m[2] ?? "triage の判定");
    return { model, reason: [why, ...notes].join("。"), effort: choosePaneEffort(events) };
  }
  return { model: "sonnet", reason: ["既定(実装・複雑な資料の作成ではない)", ...notes].join("。"), effort: choosePaneEffort(events) };
}

/** The history line the runner writes when it starts a pane. */
export const launchedLine = (agent: string, c: PaneModelChoice) => `${agent} を ${c.model} で起動${c.effort ? `(effort: ${c.effort})` : ""} — ${c.reason}`;
