// Which model a Claude Code worker pane runs on (本人の決定 2026-11-26): Sonnet by default, Opus only for
// implementation and complex documents. Fable only for an explore task (本人の決定 2026-12-23). Triage writes its judgement as a line in the task's
// history; the person can override it from the board with the same line. The latest line wins.
// A pane is always started with an effort, so that it does not pick up the one the person last saved for
// that model with `/effort` in their own sessions.
import type { TaskEvent } from "@swarm-board/core";

export type PaneModel = "sonnet" | "opus" | "fable";
/** Claude Code's `--effort`. `max` and `ultracode` are not used for worker panes (cost). */
export const EFFORTS = ["low", "medium", "high", "xhigh"] as const;
export type Effort = (typeof EFFORTS)[number];
export const isEffort = (x: unknown): x is Effort => (EFFORTS as readonly unknown[]).includes(x);

/** The effort when nobody chose one (Claude Code's own default for both). */
export const DEFAULT_EFFORT: Effort = "medium";

export interface PaneModelChoice {
  model: PaneModel;
  /** Why, in Japanese, for the task's history. */
  reason: string;
  /** Null: nobody chose one (the runner passes DEFAULT_EFFORT). */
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

/** `explore`: the task is labelled kind=explore. It runs on Fable unless the person picked a model. */
export function choosePaneModel(events: TaskEvent[], explore = false): PaneModelChoice {
  const notes: string[] = [];
  for (const e of [...events].reverse()) {
    if (e.type !== "comment" || e.actor.kind === "agent") continue;
    const m = MODEL_LINE.exec(e.body.trim());
    if (!m) continue;
    const model = m[1]!;
    // On an explore task only the person's line changes the model: triage's was chosen for other tasks.
    if (explore && e.actor.kind !== "human") continue;
    if (model === "fable" && !explore) {
      notes.push("Fable は explore 以外の worker の pane に使わない");
      continue;
    }
    if (model !== "sonnet" && model !== "opus" && model !== "fable") continue;
    const why = e.actor.kind === "human" ? "本人の指定" : (m[2] ?? "triage の判定");
    return { model, reason: [why, ...notes].join("。"), effort: choosePaneEffort(events) };
  }
  if (explore) return { model: "fable", reason: "explore のタスク(未知の未知を探る)", effort: choosePaneEffort(events) };
  return { model: "sonnet", reason: ["既定(実装・複雑な資料の作成ではない)", ...notes].join("。"), effort: choosePaneEffort(events) };
}

/** The history line the runner writes when it starts a pane. */
export const launchedLine = (agent: string, c: PaneModelChoice) => `${agent} を ${c.model} で起動${c.effort ? `(effort: ${c.effort})` : ""} — ${c.reason}`;
