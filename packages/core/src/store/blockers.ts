// Predecessors: the 'blocks' relation (task_id comes first, related_task_id waits), and the On Hold that waits for them.
import type { Row, Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import type { Actor, Task } from "../types.ts";
import { appendEvent, type Ctx, insert, newId, SYSTEM, type Tracker, updateTaskRow } from "./context.ts";
import { mustTask } from "./load.ts";

type R = Row & Record<string, any>;

const finished = (t: Task) => t.state.name === "Done" || t.state.name === "Canceled";

/** Refuses an edge that could never clear: the task itself, a second same edge, a finished predecessor, or a loop. */
async function checkEdge(tx: Sql, pred: Task, succ: Task): Promise<void> {
  if (pred.orgId !== succ.orgId) fail("cross_org", "relations stay inside one org");
  if (pred.id === succ.id) fail("validation", "a task cannot wait for itself");
  if (finished(pred)) fail("validation", `${pred.identifier} is already ${pred.state.name}`);
  const edges = await tx.all<R>("SELECT task_id, related_task_id FROM task_relations WHERE type = 'blocks' AND org_id = ?", [succ.orgId]);
  if (edges.some((e) => e.task_id === pred.id && e.related_task_id === succ.id)) fail("validation", `${succ.identifier} already waits for ${pred.identifier}`);
  const next = [succ.id];
  const seen = new Set<string>();
  for (let id = next.pop(); id; id = next.pop()) {
    if (id === pred.id) fail("validation", `${pred.identifier} already waits for ${succ.identifier}: that would be a loop`);
    if (seen.has(id)) continue;
    seen.add(id);
    next.push(...edges.filter((e) => e.task_id === id).map((e) => e.related_task_id as string));
  }
}

/** Makes `succ` wait for `pred`, and says so on `succ`. */
export async function addBlocker(ctx: Ctx, tx: Sql, succ: Task, pred: Task, actor: Actor, tr?: Tracker): Promise<string> {
  await checkEdge(tx, pred, succ);
  const id = newId();
  await insert(tx, "task_relations", { id, org_id: succ.orgId, type: "blocks", task_id: pred.id, related_task_id: succ.id, created_at: ctx.now() }, tr);
  await appendEvent(ctx, tx, {
    orgId: succ.orgId,
    taskId: succ.id,
    type: "relation_added",
    actor,
    body: `先行: ${pred.identifier}`,
    data: { relationId: id, type: "blocks", to: succ.id },
  });
  return id;
}

/** The history line for a change of the wait. */
export const afterLine = (waits: boolean): string => (waits ? "先行タスクがすべて終わったら Todo へ戻る" : "先行タスク待ちで Todo へ戻す指定を取り消した");

/**
 * Writes the wait of an On Hold task: `preds` are added (those already there stay), null drops the wait and keeps the
 * relations. False when nothing changed.
 */
export async function writeResumeAfter(ctx: Ctx, tx: Sql, t: Task, preds: string[] | null, actor: Actor, tr?: Tracker): Promise<boolean> {
  let changed = false;
  for (const id of preds ?? []) {
    const succ = await mustTask(ctx, tx, t.id);
    const pred = await mustTask(ctx, tx, id);
    if (succ.relations.some((r) => r.type === "blocks" && r.direction === "incoming" && r.taskId === pred.id)) continue;
    await addBlocker(ctx, tx, succ, pred, actor, tr);
    changed = true;
  }
  const cur = await mustTask(ctx, tx, t.id);
  const waits = preds !== null;
  if (waits && !cur.relations.some((r) => r.type === "blocks" && r.direction === "incoming")) fail("validation", "name the task to wait for");
  if (cur.resumeAfter === waits) return changed;
  await updateTaskRow(ctx, tx, cur, { resume_after: waits ? 1 : 0 }, tr);
  return true;
}

/** With nothing unfinished left, the wait would be met at once: taking a predecessor off must not start the task. */
export async function dropMetWait(ctx: Ctx, tx: Sql, taskId: string): Promise<void> {
  const t = await mustTask(ctx, tx, taskId);
  if (t.resumeAfter && t.blockedBy.length === 0) await updateTaskRow(ctx, tx, t, { resume_after: 0 });
}

/** An archived predecessor counts as finished; the tasks that waited for it say so, so their agent can check the premise. */
export async function tellArchived(ctx: Ctx, tx: Sql, pred: Task, successorIds: string[]): Promise<void> {
  for (const id of successorIds) {
    const t = await mustTask(ctx, tx, id);
    if (finished(t)) continue;
    const body = `先行の ${pred.identifier}(${pred.title})はアーカイブされました。終わった扱いで進みます。前提が変わっていないかを確かめてください。`;
    await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "comment", actor: SYSTEM, body });
  }
}
