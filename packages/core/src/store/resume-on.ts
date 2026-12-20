// The day an On Hold task goes back to Todo: checking it, writing it, and moving the ones whose day or predecessors are done.
import type { Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import type { StateName, Task } from "../types.ts";
import { appendEvent, type Ctx, SYSTEM, type Tracker, updateTaskRow } from "./context.ts";
import { mustTask, queryTasks } from "./load.ts";
import { setState } from "./transition.ts";

/** The day on this machine, YYYY-MM-DD. */
export const today = (ctx: Ctx): string => {
  const d = new Date(ctx.nowMs());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function checkResumeOn(ctx: Ctx, to: StateName, day: string | null | undefined): void {
  if (day === undefined) return;
  if (to !== "Backlog") fail("validation", "a day to go back to Todo goes with On Hold only");
  if (day === null) return;
  const real = /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
  if (!real) fail("validation", `the day to go back must be YYYY-MM-DD, got ${JSON.stringify(day)}`);
  if (day < today(ctx)) fail("validation", `the day to go back is past: ${day}`);
}

/** The history line for a change of the day. */
export const resumeLine = (day: string | null): string => (day ? `戻す日: ${day}(この日に Todo へ戻る)` : "戻す日を取り消した");

/** Writes the day. False when the task already has it. */
export async function writeResumeOn(ctx: Ctx, tx: Sql, t: Task, day: string | null, tr?: Tracker): Promise<boolean> {
  const cur = await mustTask(ctx, tx, t.id);
  if (cur.resumeOn === day) return false;
  await updateTaskRow(ctx, tx, cur, { resume_on: day }, tr);
  return true;
}

/** Whether an On Hold task waits for something and all of it holds now. */
export const isDue = (ctx: Ctx, t: Task): boolean =>
  (!!t.resumeOn || t.resumeAfter) && (!t.resumeOn || t.resumeOn <= today(ctx)) && (!t.resumeAfter || t.blockedBy.length === 0);

export function resumeApi(ctx: Ctx) {
  return {
    async resumeDue(orgId: string): Promise<Task[]> {
      return ctx.db.transaction(async (tx) => {
        const held = await queryTasks(ctx, tx, "t.org_id = ? AND t.state_name = 'Backlog' AND (t.resume_on IS NOT NULL OR t.resume_after = 1)", [orgId], "t.resume_on, t.number");
        // Everything it was told to wait for has to hold.
        const due = held.filter((t) => isDue(ctx, t));
        const out: Task[] = [];
        for (const t of due) {
          // put_off_at goes too: what the person named is here, so it no longer waits behind the rest
          await setState(ctx, tx, t, "Todo", undefined, { put_off_at: null });
          const preds = t.resumeAfter ? t.relations.filter((r) => r.type === "blocks" && r.direction === "incoming").map((r) => r.identifier) : [];
          const why = [t.resumeOn ? `戻す日(${t.resumeOn})になった` : "", preds.length ? `先行の ${preds.join(", ")} が終わった` : ""].filter(Boolean).join("、");
          await appendEvent(ctx, tx, {
            orgId,
            taskId: t.id,
            type: "state_changed",
            actor: SYSTEM,
            body: `${why}ので Todo に戻しました`,
            data: { from: "Backlog", to: "Todo", ...(t.resumeOn ? { resumeOn: t.resumeOn } : {}) },
          });
          out.push(await mustTask(ctx, tx, t.id));
        }
        return out;
      });
    },
  };
}
