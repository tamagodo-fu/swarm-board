// Loads task rows and hydrates them into `Task` (relations, runs, asks, effects, lease, blockers).
import type { Row, Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import { contentHash } from "../hash.ts";
import { stateOf } from "../states.ts";
import type { Ask, Effect, Lease, Output, Priority, Run, StateName, Task, TaskRelation } from "../types.ts";
import { type Ctx, fromJson } from "./context.ts";
import { toAsk, toEffect, toLease, toRun } from "./rows.ts";

type R = Row & Record<string, any>;

const TASK_SELECT = "SELECT t.*, p.name AS project_name, o.key AS org_key FROM tasks t JOIN orgs o ON o.id = t.org_id LEFT JOIN projects p ON p.id = t.project_id";

function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    const group = m.get(k);
    if (group) group.push(x);
    else m.set(k, [x]);
  }
  return m;
}

export async function queryTasks(ctx: Ctx, tx: Sql, where: string, params: (string | number | null)[], order = "t.number"): Promise<Task[]> {
  const rows = await tx.all<R>(`${TASK_SELECT} WHERE ${where} ORDER BY ${order}`, params);
  return hydrate(ctx, tx, rows);
}

export async function loadTask(ctx: Ctx, tx: Sql, idOrIdentifier: string): Promise<Task | null> {
  const [t] = await queryTasks(ctx, tx, "t.id = ? OR t.identifier = ?", [idOrIdentifier, idOrIdentifier]);
  return t ?? null;
}

export async function mustTask(ctx: Ctx, tx: Sql, idOrIdentifier: string): Promise<Task> {
  return (await loadTask(ctx, tx, idOrIdentifier)) ?? fail("not_found", `task ${idOrIdentifier}`);
}

async function hydrate(ctx: Ctx, tx: Sql, rows: R[]): Promise<Task[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id as string);
  const inList = ids.map(() => "?").join(", ");
  const now = ctx.now();

  // sequential on purpose: one pg client must not run queries concurrently
  const [rels, runs, asks, effects, leases, kids] = [
    await tx.all<R>(
      `SELECT r.*, a.identifier AS from_identifier, b.identifier AS to_identifier, a.state_name AS from_state
       FROM task_relations r JOIN tasks a ON a.id = r.task_id JOIN tasks b ON b.id = r.related_task_id
       WHERE r.task_id IN (${inList}) OR r.related_task_id IN (${inList}) ORDER BY a.number, b.number`,
      [...ids, ...ids],
    ),
    await tx.all<R>(`SELECT * FROM runs WHERE task_id IN (${inList}) ORDER BY started_at, id`, ids),
    await tx.all<R>(`SELECT * FROM asks WHERE task_id IN (${inList}) ORDER BY created_at, id`, ids),
    await tx.all<R>(`SELECT * FROM effects WHERE task_id IN (${inList}) ORDER BY created_at, id`, ids),
    await tx.all<R>(
      `SELECT * FROM leases WHERE task_id IN (${inList}) AND released_at IS NULL AND expires_at > ?`,
      [...ids, now],
    ),
    await tx.all<R>(`SELECT id, parent_id FROM tasks WHERE parent_id IN (${inList}) ORDER BY number`, ids),
  ];

  // live approvals of the outputs that still name a send
  const toSend = rows.filter((r) => fromJson<Output | null>(r.output, null)?.send).map((r) => r.id as string);
  const approvals = toSend.length
    ? await tx.all<R>(
        `SELECT task_id, content_hash FROM grants WHERE scope = 'output' AND revoked_at IS NULL AND expires_at > ? AND task_id IN (${toSend.map(() => "?").join(", ")})`,
        [now, ...toSend],
      )
    : [];

  const runsBy = groupBy(runs.map(toRun), (r: Run) => r.taskId);
  const asksBy = groupBy(asks.map(toAsk), (a: Ask) => a.taskId);
  const effectsBy = groupBy(effects.map(toEffect), (e: Effect) => e.taskId);
  const leaseBy = new Map(leases.map(toLease).map((l: Lease) => [l.taskId, l]));
  const kidsBy = groupBy(kids, (k) => k.parent_id as string);

  return rows.map((r) => {
    const relations: TaskRelation[] = [];
    const blockedBy: string[] = [];
    for (const x of rels) {
      if (x.task_id === r.id) {
        relations.push({ id: x.id, type: x.type, taskId: x.related_task_id, identifier: x.to_identifier, direction: "outgoing" });
      } else if (x.related_task_id === r.id) {
        relations.push({ id: x.id, type: x.type, taskId: x.task_id, identifier: x.from_identifier, direction: "incoming" });
        if (x.type === "blocks" && x.from_state !== "Done" && x.from_state !== "Canceled") blockedBy.push(x.from_identifier);
      }
    }
    const taskEffects = effectsBy.get(r.id) ?? [];
    const output = fromJson<Output | null>(r.output, null);
    const send = output?.send
      ? {
          sendsOnApproval: ctx.opts.sendsOnApproval(r.org_key as string, output),
          // Todo too: a lost lease puts the task back there with the approval still live
          sendPermitted: (r.state_name === "In Progress" || r.state_name === "Todo") && approvals.some((g) => g.task_id === r.id && g.content_hash === contentHash(output)),
        }
      : {};
    return {
      ...send,
      id: r.id,
      orgId: r.org_id,
      identifier: r.identifier,
      number: Number(r.number),
      title: r.title,
      description: r.description,
      state: stateOf(r.state_name as StateName),
      priority: Number(r.priority) as Priority,
      estimate: r.estimate === null ? null : Number(r.estimate),
      dueDate: r.due_date,
      assignee: r.assignee,
      delegate: r.delegate,
      initiative: r.initiative_key,
      project: r.project_name ?? null,
      labels: fromJson(r.labels, []),
      parentId: r.parent_id,
      children: (kidsBy.get(r.id) ?? []).map((k) => k.id as string),
      relations,
      attachments: fromJson(r.attachments, []),
      putOffAt: r.put_off_at,
      resumeOn: r.resume_on,
      resumeAfter: !!r.resume_after,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      startedAt: r.started_at,
      completedAt: r.completed_at,
      canceledAt: r.canceled_at,
      archivedAt: r.archived_at,
      definition: fromJson(r.definition, null),
      premises: fromJson(r.premises, []),
      output,
      drafting: Number(r.drafting) === 1,
      stateChangedAt: r.state_changed_at,
      heldByHand: Number(r.held_by_hand) === 1,
      blockedBy,
      lease: leaseBy.get(r.id) ?? null,
      runs: runsBy.get(r.id) ?? [],
      asks: asksBy.get(r.id) ?? [],
      effects: taskEffects,
      landing: ctx.opts.effectExecutor && taskEffects.some((e) => e.status === "approved" || e.status === "executing"),
      version: Number(r.version),
      externalId: r.external_id ?? null,
    } satisfies Task;
  });
}
