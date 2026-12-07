// Looks at each running agent's herdr pane every tick (2026-11-27: four stopped panes held every slot for a day).
// - On a usage limit: the run is stopped, the task goes back to Todo, and that model is held until the limit resets.
// - Idle (or done) without submitting or asking: nudged once, then stopped if it stays idle.
// - Its lease is renewed only while the agent works (working / blocked), waits on the person's answer, or is idle
//   for less than the time above. A pane with no agent, or herdr unreachable, is left to expireLeases.
// - Held by a dialog the board does not know (no open ask: Claude Code's folder trust, say): the person is told once
//   in the Chief of Staff's conversation, without the screen (it can show a login URL or a token). Such a dialog is
//   answered in the pane; on another machine nobody sees it.
import type { Store, Task } from "@swarm-board/core";
import type { Herdr } from "./herdr.ts";
import { heldUntil, holdModel, jst, limitedModel, limitLine, resetTime, runModel } from "./model-limits.ts";

const RUNNER = { kind: "system", name: "runner" } as const;
/** Leases closer than this to their expiry are renewed (the runner ticks every 15 s by default). */
const RENEW_BEFORE_MS = 2 * 60_000;
/** Lines at the bottom of the pane where a limit message is looked for. */
const TAIL_LINES = 15;
/** A dialog the board does not know is told to the person after this long. */
const BLOCKED_MS = 3 * 60_000;

export const NUDGE =
  "swarm-board の runner より: このタスクでしばらく動きがありません。成果物ができたら提出(sb submit)、本人の判断が要るなら質問(sb ask)、まだ作業があるなら続けてください。どれにするかを決めて進めてください。";

export interface StallOptions {
  /** Idle this long → nudged once. Default 20 minutes. */
  idleMs?: number;
  /** Still idle this long after the nudge → stopped. Default 20 minutes. */
  afterNudgeMs?: number;
}

export interface Stalled {
  task: string;
  reason: "limit" | "idle";
  /** The line for runner.log. */
  detail: string;
}

export interface WatchReport {
  kept: string[];
  stalled: Stalled[];
  nudged: string[];
  /** Tasks whose pane was told to the person as held by a dialog the board does not know. */
  blocked: string[];
}

/** Per run: since when it is idle (null while it works), and whether it was nudged. In memory: a restart only delays. */
type Watch = Map<string, { idleSince: number | null; nudged: boolean; blockedSince: number | null; told: boolean }>;

/** `watches`: the tasks whose panes are this machine's (a pane id means another pane on another machine). */
export function createPaneWatch(store: Store, herdr: Herdr, stateDir: string, opts: StallOptions = {}, watches: (task: Task) => boolean = () => true) {
  const idleMs = opts.idleMs ?? 20 * 60_000;
  const afterNudgeMs = opts.afterNudgeMs ?? 20 * 60_000;
  const watch: Watch = new Map();

  async function stop(task: Task, agent: string, comment: string): Promise<boolean> {
    // store.stop needs the lease on the task: one just past its expiry is taken back first.
    if (!task.lease) await store.renewLease(task.id, agent).catch(() => undefined);
    // The agent may have submitted or released it meanwhile.
    return store.stop(task.id, { comment, actor: RUNNER }).then(() => true, () => false);
  }

  async function onLimit(task: Task, runId: string, startedAt: string, line: string, now: Date): Promise<Stalled | null> {
    const run = task.runs.find((r) => r.id === runId)!;
    const key = run.agent === "claude-code" ? (limitedModel(line) ?? runModel(await store.listEvents(task.id), startedAt) ?? "default") : run.agent;
    const until = resetTime(line, now);
    const comment = `runner が止めて Todo に戻しました: ${key} の利用上限で止まっていました(「${line}」)。${jst(until)} まで ${key} では起こしません。`;
    if (!(await stop(task, run.agent, comment))) return null;
    holdModel(stateDir, key, until);
    return { task: task.identifier, reason: "limit", detail: `${task.identifier} ${key} の利用上限(${jst(until)} まで)` };
  }

  async function tick(orgId: string, now: Date): Promise<WatchReport> {
    const report: WatchReport = { kept: [], stalled: [], nudged: [], blocked: [] };
    const seen = new Set<string>();
    for (const task of (await store.listTasks(orgId, { states: ["In Progress"] })).filter(watches)) {
      // A lease past its expiry is not on the task any more, but its run is still "running" until expireLeases.
      const run = task.runs.find((r) => r.status === "running" && (!task.lease || r.id === task.lease.runId));
      if (!run?.herdrPane) continue;
      seen.add(run.id);
      // herdr unreachable: nothing proves the agent is alive.
      const pane = await herdr.getPane(run.herdrPane).catch(() => null);
      if (!pane?.agent || pane.status === "unknown") continue;
      const waiting = task.asks.some((a) => a.status === "open");
      const w = watch.get(run.id) ?? { idleSince: null, nudged: false, blockedSince: null, told: false };
      watch.set(run.id, w);

      if (pane.status !== "blocked" || waiting) Object.assign(w, { blockedSince: null, told: false });
      else if (w.blockedSince === null) w.blockedSince = now.getTime();
      else if (!w.told && now.getTime() - w.blockedSince >= BLOCKED_MS) {
        const body = `${task.identifier} の agent が pane の確認で止まっています。Inbox には届かない確認なので、herdr の tab「${task.identifier}」で答えてください(agent が別のマシンで動いている時は、そのマシンの herdr に入ります)。`;
        if (await store.addOrgMessage(task.orgId, { author: "chief-of-staff", body, refs: [task.identifier] }).then(() => true, () => false)) {
          w.told = true;
          report.blocked.push(task.identifier);
        }
      }

      if (pane.status !== "working" && !waiting) {
        const line = limitLine(await herdr.readPane(run.herdrPane, TAIL_LINES).catch(() => ""));
        if (line) {
          const stalled = await onLimit(task, run.id, run.startedAt, line, now);
          if (stalled) report.stalled.push(stalled);
          continue;
        }
      }

      if (waiting || pane.status === "working" || pane.status === "blocked") w.idleSince = null;
      else if (w.idleSince === null) w.idleSince = now.getTime();
      else if (!w.nudged && now.getTime() - w.idleSince >= idleMs) {
        // Best effort: if the nudge does not get through, the agent is stopped after the second wait all the same.
        await herdr.prompt(run.herdrPane, NUDGE).catch(() => undefined);
        w.nudged = true;
        w.idleSince = now.getTime();
        report.nudged.push(task.identifier);
      } else if (w.nudged && now.getTime() - w.idleSince >= afterNudgeMs) {
        const mins = Math.round((idleMs + afterNudgeMs) / 60_000);
        if (await stop(task, run.agent, `runner が止めて Todo に戻しました: 提出も ask もせずに止まっていました(促してからも ${Math.round(afterNudgeMs / 60_000)} 分変わらず、合わせて ${mins} 分以上)。枠を空けます。`)) {
          report.stalled.push({ task: task.identifier, reason: "idle", detail: `${task.identifier} 提出も ask もせず ${mins} 分以上 idle` });
        }
        continue;
      }

      if (task.lease && Date.parse(task.lease.expiresAt) - now.getTime() > RENEW_BEFORE_MS) continue;
      if (await store.renewLease(task.id, run.agent, undefined, { runId: run.id }).then(() => true, () => false)) report.kept.push(task.identifier);
    }
    for (const id of watch.keys()) if (!seen.has(id)) watch.delete(id);
    return report;
  }

  return { tick };
}

/** The runner's line about the stopped panes (runner.log, and the Chief of Staff's tab). */
export const stalledAlert = (stalled: Stalled[]) => `stalled: ${stalled.length} — ${stalled.map((s) => s.detail).join(" / ")}`;

/** The model a Claude Code pane can start on: `preferred`, else the other of Sonnet / Opus. Null when both are on their limit. */
export function modelAvailable(stateDir: string, preferred: string, now: Date): { model: string; note: string | null } | null {
  const held = heldUntil(stateDir, preferred, now);
  if (!held) return { model: preferred, note: null };
  const other = preferred === "opus" ? "sonnet" : "opus";
  if (heldUntil(stateDir, other, now)) return null;
  return { model: other, note: `${preferred} は利用上限で ${jst(held)} まで使えないため ${other}` };
}
