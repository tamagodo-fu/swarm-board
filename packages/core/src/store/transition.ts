// The one place that changes a task's state, with its timestamps and side effects.
import type { Param, Sql } from "../db/sql.ts";
import { STATE_TYPES } from "../states.ts";
import type { StateName, Task } from "../types.ts";
import { type Ctx, type Tracker, update, updateTaskRow } from "./context.ts";
import { tellArchived } from "./blockers.ts";
import { announceUnblocked, blockedTargets } from "./tasks.ts";

export async function setState(
  ctx: Ctx,
  tx: Sql,
  t: Task,
  to: StateName,
  tr?: Tracker,
  extra: Record<string, Param> = {},
): Promise<number> {
  const now = ctx.now();
  const cols: Record<string, Param> = { state_name: to, state_type: STATE_TYPES[to], state_changed_at: now, held_by_hand: 0, ...extra };
  // What it waits for to go back belongs to On Hold.
  if (to !== "Backlog") Object.assign(cols, { resume_on: null, resume_after: 0 });
  if (to === "In Progress" && !t.startedAt) cols.started_at = now;
  if (to === "Done") cols.completed_at = now;
  if (t.state.name === "Done" && to !== "Done") cols.completed_at = null;
  if (to === "Canceled") {
    cols.canceled_at = now;
    cols.archived_at = now;
  }
  if (t.state.name === "Canceled" && to !== "Canceled") {
    cols.canceled_at = null;
    cols.archived_at = null;
  }
  const version = await updateTaskRow(ctx, tx, t, cols, tr);
  if (to === "Canceled") await closeOut(ctx, tx, t, tr);
  if (to === "Done" || to === "Canceled") {
    const next = await blockedTargets(tx, t.id);
    await announceUnblocked(ctx, tx, next);
    if (to === "Canceled") await tellArchived(ctx, tx, t, next);
  }
  return version;
}

/** Revokes the task's live grants (all scopes, or one). Tracked so undo can restore them. */
export async function revokeGrants(ctx: Ctx, tx: Sql, taskId: string, tr?: Tracker, scope?: string): Promise<void> {
  const rows = await tx.all<{ id: string }>(
    `SELECT id FROM grants WHERE task_id = ? AND revoked_at IS NULL${scope ? " AND scope = ?" : ""}`,
    scope ? [taskId, scope] : [taskId],
  );
  for (const g of rows) await update(tx, "grants", g.id, { revoked_at: ctx.now() }, tr);
}

/** Stops approved sends that have not started. */
export async function cancelLanding(ctx: Ctx, tx: Sql, t: Task, tr?: Tracker): Promise<void> {
  for (const e of t.effects.filter((e) => e.status === "approved")) await update(tx, "effects", e.id, { status: "canceled" }, tr);
  await revokeGrants(ctx, tx, t.id, tr, "output");
}

/** Archiving (or marking done by hand) stops everything still in flight for the task. */
export async function closeOut(ctx: Ctx, tx: Sql, t: Task, tr?: Tracker): Promise<void> {
  const now = ctx.now();
  await revokeGrants(ctx, tx, t.id, tr);
  if (t.lease) {
    await update(tx, "leases", t.lease.id, { released_at: now, release_reason: "archived" }, tr);
    await update(tx, "runs", t.lease.runId, { status: "ended", ended_at: now }, tr);
  }
  for (const a of t.asks.filter((a) => a.status === "open")) await update(tx, "asks", a.id, { status: "canceled", answered_at: now }, tr);
  for (const e of t.effects.filter((e) => e.status === "proposed" || e.status === "approved")) {
    await update(tx, "effects", e.id, { status: "canceled" }, tr);
  }
}
