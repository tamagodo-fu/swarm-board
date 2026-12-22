// undo: reverse the latest human action from what its event recorded (rows before, rows created).
import type { Param, Row, Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import type { Actor, UndoResult } from "../types.ts";
import { appendEvent, type Ctx, fromJson, YOU } from "./context.ts";
import { loadTask } from "./load.ts";
import { toEvent } from "./rows.ts";

type R = Row & Record<string, any>;
interface UndoData {
  created: Array<[string, string]>;
  before: Array<[string, R]>;
  taskVersion: number;
}

/** Replays push (undoable action) / pop (undo) over the org's events to find the current top, capped at `depth`. */
async function topOfStack(tx: Sql, orgId: string, depth: number): Promise<R | undefined> {
  const rows = await tx.all<R>(
    "SELECT * FROM events WHERE org_id = ? AND (undoable = 1 OR type = 'undo') ORDER BY seq",
    [orgId],
  );
  const stack: R[] = [];
  for (const r of rows) {
    if (r.type === "undo") {
      const i = stack.findIndex((x) => x.id === r.undoes_event_id);
      if (i >= 0) stack.splice(i, 1);
    } else {
      stack.push(r);
      if (stack.length > depth) stack.shift();
    }
  }
  return stack[stack.length - 1];
}

/**
 * How far an action and its undo moved the task's version together: the action's own bumps (none for an answer,
 * which only changes the ask; two for a snooze that also moves to Backlog), plus one for restoring the task row.
 */
function versionsMoved(u: UndoData | undefined): number {
  const before = u?.before.find(([table]) => table === "tasks")?.[1];
  return u && before ? u.taskVersion - Number(before.version) + 1 : 0;
}

/**
 * The task must be exactly as the action left it, except for later actions that were themselves undone.
 * Anything else (a claim, an edit) blocks undo.
 */
async function checkStillReversible(tx: Sql, ev: { taskId: string; seq: number }, u: UndoData): Promise<void> {
  const cur = await tx.get<R>("SELECT version FROM tasks WHERE id = ?", [ev.taskId]);
  const undone = await tx.all<R>(
    `SELECT a.data FROM events z JOIN events a ON a.id = z.undoes_event_id
     WHERE z.task_id = ? AND z.type = 'undo' AND z.seq > ?`,
    [ev.taskId, ev.seq],
  );
  const expected = undone.reduce((v, r) => v + versionsMoved(fromJson<{ undo?: UndoData }>(r.data, {}).undo), u.taskVersion);
  if (!cur || Number(cur.version) !== expected) fail("cannot_undo", "the task has changed since; undo is no longer possible");
  const effectIds = [...u.created, ...u.before.map(([t, r]) => [t, r.id as string] as [string, string])]
    .filter(([t]) => t === "effects")
    .map(([, id]) => id);
  for (const id of effectIds) {
    const e = await tx.get<R>("SELECT status FROM effects WHERE id = ?", [id]);
    if (e && ["executing", "executed", "failed"].includes(e.status)) fail("cannot_undo", "the send has already started");
  }
  // A permission the guard already used: what it allowed has run, and undoing the answer would only hide that.
  const grantIds = new Set([...u.created, ...u.before.map(([t, r]) => [t, r.id as string] as [string, string])].filter(([t]) => t === "grants").map(([, id]) => id));
  if (grantIds.size) {
    const used = await tx.all<R>("SELECT data FROM events WHERE task_id = ? AND type = 'permission_used' AND seq > ?", [ev.taskId, ev.seq]);
    if (used.some((r) => grantIds.has(fromJson<{ grantId?: string }>(r.data, {}).grantId ?? ""))) {
      fail("cannot_undo", "the agent already ran what this permission allowed");
    }
  }
}

/** Rows recorded before a column was renamed (migration 004) are restored under its new name. */
const renamed = ({ goal_key, ...row }: R): R => (goal_key === undefined ? row : { ...row, initiative_key: goal_key });

/** Task rows recorded before migration 005 know no put-off mark, before 007 no resume day, before 008
 * no wait for predecessors: restoring one leaves none. */
const upgraded = (table: string, row: R): R => (table === "tasks" ? { put_off_at: null, resume_on: null, resume_after: 0, ...renamed(row) } : renamed(row));

async function restoreRow(ctx: Ctx, tx: Sql, table: string, recorded: R): Promise<void> {
  const row = upgraded(table, recorded);
  const cols = Object.keys(row).filter((c) => c !== "id" && c !== "project_name");
  const values: Param[] = cols.map((c) => row[c] as Param);
  if (table === "tasks") {
    const cur = await tx.get<R>("SELECT version FROM tasks WHERE id = ?", [row.id]);
    values[cols.indexOf("version")] = Number(cur!.version) + 1;
    values[cols.indexOf("updated_at")] = ctx.now();
  }
  await tx.run(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [...values, row.id]);
}

export function undoApi(ctx: Ctx) {
  return {
    async lastUndoable(orgId: string): Promise<string | null> {
      const top = await ctx.db.transaction((tx) => topOfStack(tx, orgId, ctx.opts.undoDepth));
      return top?.created_at ?? null;
    },
    async undo(orgId: string, actor: Actor = YOU): Promise<UndoResult> {
      return ctx.db.transaction(async (tx) => {
        const top = await topOfStack(tx, orgId, ctx.opts.undoDepth);
        if (!top) fail("nothing_to_undo", "nothing to undo");
        const ev = toEvent(top!);
        const u = fromJson<{ undo?: UndoData }>(top!.data, {}).undo;
        if (!u || !ev.taskId) fail("cannot_undo", `event ${ev.id} carries no undo data`);
        await checkStillReversible(tx, { taskId: ev.taskId!, seq: ev.seq }, u!);
        for (const [table, id] of [...u!.created].reverse()) await tx.run(`DELETE FROM ${table} WHERE id = ?`, [id]);
        for (const [table, row] of u!.before) await restoreRow(ctx, tx, table, row);
        const undoId = await appendEvent(ctx, tx, {
          orgId,
          taskId: ev.taskId,
          type: "undo",
          actor,
          body: ev.type,
          undoesEventId: ev.id,
        });
        return {
          undone: ev,
          undoEvent: toEvent((await tx.get<R>("SELECT * FROM events WHERE id = ?", [undoId]))!),
          task: await loadTask(ctx, tx, ev.taskId!),
        };
      });
    },
  };
}
