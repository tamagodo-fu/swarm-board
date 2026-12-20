// The human's moves: from any state to any other. What the move leaves behind keeps the ledger consistent.
import type { Row, Sql } from "../db/sql.ts";
import type { Actor, StateName, Task } from "../types.ts";
import { type Ctx, type Tracker, update } from "./context.ts";
import { approveDefinition, approveOutput, archive, type Outcome, sendBack } from "./human.ts";
import { cancelLanding, closeOut, revokeGrants, setState } from "./transition.ts";

interface Taken {
  agent: string;
  runId: string;
}

/**
 * Takes the task from whoever works on it (as 止める does): leases released, lapsed ones too (their agent could
 * still renew them), runs ended, open asks canceled. Returns the run that was holding it.
 */
export async function takeBack(ctx: Ctx, tx: Sql, t: Task, tr: Tracker | undefined, reason: "stopped" | "archived" | "moved"): Promise<Taken | null> {
  const now = ctx.now();
  const held = await tx.all<Row & { id: string; run_id: string; agent: string }>(
    "SELECT id, run_id, agent FROM leases WHERE task_id = ? AND released_at IS NULL ORDER BY acquired_at",
    [t.id],
  );
  for (const l of held) {
    await update(tx, "leases", l.id, { released_at: now, release_reason: reason }, tr);
    await update(tx, "runs", l.run_id, { status: "ended", ended_at: now }, tr);
  }
  for (const a of t.asks.filter((x) => x.status === "open")) await update(tx, "asks", a.id, { status: "canceled", answered_at: now }, tr);
  const last = held.at(-1);
  return last ? { agent: last.agent, runId: last.run_id } : null;
}

/** Null when there is nothing to change. */
export async function moveFreely(ctx: Ctx, tx: Sql, t: Task, tr: Tracker, to: StateName, c: string, actor: Actor, send?: boolean): Promise<Outcome | null> {
  const from = t.state.name;
  // An approved output that is still sending sits in In Review: Done is where it is already heading.
  if (t.landing ? to === "Done" : to === from) return null;
  // Asks and leases belong to In Progress.
  const taken = to === "In Progress" ? null : await takeBack(ctx, tx, t, tr, to === "Done" || to === "Canceled" ? "archived" : "stopped");
  // The task as it is once taken back: the steps below must not close the lease and asks a second time.
  const freed: Task = to === "In Progress" ? t : { ...t, lease: null, asks: [] };
  const data = { from, to, ...taken };
  const withData = async (out: Promise<Outcome>): Promise<Outcome> => {
    const o = await out;
    return { ...o, data: { ...o.data, ...data } };
  };

  if (from === "In Review" && to === "Done" && !t.landing) return withData(approveOutput(ctx, tx, freed, tr, actor, send));
  // Moving it elsewhere takes back the permission to send.
  if (to !== "Done") await revokeGrants(ctx, tx, t.id, tr, "output");
  if (to === "Canceled") return withData(archive(ctx, tx, freed, tr, c));
  if (t.landing) await cancelLanding(ctx, tx, freed, tr);
  if (to === "Done") {
    await closeOut(ctx, tx, freed, tr);
    await setState(ctx, tx, freed, "Done", tr);
    return { type: "completed_by_human", body: c, data };
  }
  // "Send it back", from the review or (with what to change) from Done: the agent takes it up again.
  if (to === "In Progress" && (from === "In Review" || (from === "Done" && c))) {
    return withData(sendBack(ctx, tx, { ...freed, landing: false }, tr, "feedback", c));
  }
  if (from === "Triage" && to === "Todo") return withData(approveDefinition(ctx, tx, freed, tr, c, actor));
  await setState(ctx, tx, freed, to, tr, {
    // The human says it is being worked on: no agent is started on it (Todo is how to ask for one).
    ...(to === "In Progress" ? { held_by_hand: 1 } : {}),
    ...(to === "Triage" && !t.definition ? { drafting: 1 } : {}),
  });
  return { type: taken ? "stopped" : from === "Canceled" ? "restored" : "state_changed", body: c, data };
}
