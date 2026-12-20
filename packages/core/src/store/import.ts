// Migration: bring tasks in from another system in any state, idempotently by external id.
import type { Param, Row } from "../db/sql.ts";
import { fail } from "../errors.ts";
import { STATE_NAMES, STATE_TYPES } from "../states.ts";
import type { Actor, ImportTaskInput, Task } from "../types.ts";
import { appendEvent, type Ctx, SYSTEM, toJson, updateTaskRow } from "./context.ts";
import { mustTask } from "./load.ts";
import { fieldColumns, insertTaskRow } from "./tasks.ts";

type R = Row & Record<string, any>;

/** State and timestamp columns. On re-import, omitted timestamps keep the stored value. */
function stateColumns(i: ImportTaskInput, now: string, prev: R | undefined): Record<string, Param> {
  const keep = (given: string | null | undefined, col: string, fallback: string | null): string | null =>
    given !== undefined ? given : prev ? (prev[col] as string | null) : fallback;
  const canceledAt = i.state === "Canceled" ? (keep(i.canceledAt, "canceled_at", now) ?? now) : null;
  const cols: Record<string, Param> = {
    external_id: i.externalId,
    held_by_hand: 0,
    state_name: i.state,
    state_type: STATE_TYPES[i.state],
    state_changed_at: i.stateChangedAt ?? (prev && prev.state_name === i.state ? prev.state_changed_at : now),
    started_at: keep(i.startedAt, "started_at", null),
    completed_at: i.state === "Done" ? (keep(i.completedAt, "completed_at", now) ?? now) : null,
    canceled_at: canceledAt,
    archived_at: canceledAt,
  };
  if (i.output !== undefined) cols.output = toJson(i.output);
  if (i.putOffAt !== undefined) cols.put_off_at = i.putOffAt;
  if (i.state !== "Backlog") Object.assign(cols, { resume_on: null, resume_after: 0 });
  return cols;
}

export function importApi(ctx: Ctx) {
  return {
    async importTask(orgId: string, i: ImportTaskInput, actor: Actor = SYSTEM): Promise<Task> {
      if (!i.externalId?.trim()) fail("validation", "externalId is required");
      if (!STATE_NAMES.includes(i.state)) fail("validation", `unknown state ${String(i.state)}`);
      if (!i.title?.trim()) fail("validation", "title is required");
      return ctx.db.transaction(async (tx) => {
        const now = ctx.now();
        const prev = await tx.get<R>("SELECT * FROM tasks WHERE org_id = ? AND external_id = ?", [orgId, i.externalId]);
        const cols = { ...(await fieldColumns(ctx, tx, orgId, i)), ...stateColumns(i, now, prev) };
        let id: string;
        if (prev) {
          id = prev.id;
          await updateTaskRow(ctx, tx, { id, version: Number(prev.version) }, cols);
        } else {
          id = await insertTaskRow(tx, orgId, {
            drafting: i.definition ? 0 : 1,
            created_at: i.createdAt ?? now,
            updated_at: now,
            ...cols,
          });
        }
        await appendEvent(ctx, tx, {
          orgId,
          taskId: id,
          type: "imported",
          actor,
          body: i.externalId,
          data: { externalId: i.externalId, state: i.state, updated: !!prev },
        });
        return mustTask(ctx, tx, id);
      });
    },
  };
}
