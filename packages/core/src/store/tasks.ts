// Orgs, projects, agents, goals, tasks, comments, relations.
import type { Row, Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import { STATE_TYPES } from "../states.ts";
import type { Actor, RelationType, Store, Task, TaskFilter, TaskInput, TaskPatch } from "../types.ts";
import { type Ctx, appendEvent, newId, SYSTEM, toJson, updateTaskRow, YOU } from "./context.ts";
import { loadTask, mustTask, queryTasks } from "./load.ts";
import { toAgent, toEvent, toGoal, toOrg, toProject } from "./rows.ts";
import { checkReadyForTodo } from "./rules.ts";

type R = Row & Record<string, any>;

export async function projectId(ctx: Ctx, tx: Sql, orgId: string, name: string): Promise<string> {
  const found = await tx.get<R>("SELECT id FROM projects WHERE org_id = ? AND name = ?", [orgId, name]);
  if (found) return found.id;
  const id = newId();
  await tx.run("INSERT INTO projects (id, org_id, name, created_at) VALUES (?, ?, ?, ?)", [id, orgId, name, ctx.now()]);
  return id;
}

async function checkParent(tx: Sql, orgId: string, parentId: string | null | undefined): Promise<void> {
  if (!parentId) return;
  const p = await tx.get<R>("SELECT org_id FROM tasks WHERE id = ?", [parentId]);
  if (!p) fail("not_found", `parent ${parentId}`);
  if (p!.org_id !== orgId) fail("cross_org", "parent belongs to another org");
}

/** Goal rows minus the sync time, to tell whether a sync changed anything. */
async function goalSnapshot(tx: Sql, orgId: string): Promise<string> {
  const rows = await tx.all<R>("SELECT * FROM goals WHERE org_id = ? ORDER BY key", [orgId]);
  return JSON.stringify(rows.map(({ synced_at, ...g }) => g));
}

/** Inserts a task with the next `<org key>-<n>` identifier. Returns its id. */
export async function insertTaskRow(tx: Sql, orgId: string, cols: Record<string, string | number | null>): Promise<string> {
  const seq = await tx.get<R>("UPDATE orgs SET task_seq = task_seq + 1 WHERE id = ? RETURNING task_seq, key", [orgId]);
  if (!seq) fail("not_found", `org ${orgId}`);
  const number = Number(seq!.task_seq);
  const id = newId();
  const row: Record<string, string | number | null> = {
    id,
    org_id: orgId,
    identifier: `${seq!.key}-${number}`,
    number,
    description: "",
    labels: "[]",
    attachments: "[]",
    premises: "[]",
    version: 1,
    ...cols,
  };
  const names = Object.keys(row);
  await tx.run(`INSERT INTO tasks (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, Object.values(row));
  return id;
}

/** Column values for the editable fields present in `p`. */
export async function fieldColumns(ctx: Ctx, tx: Sql, orgId: string, p: TaskPatch): Promise<Record<string, string | number | null>> {
  const c: Record<string, string | number | null> = {};
  if (p.title !== undefined) {
    if (!p.title.trim()) fail("validation", "title is required");
    c.title = p.title;
  }
  if (p.description !== undefined) c.description = p.description;
  if (p.priority !== undefined) {
    if (![0, 1, 2, 3, 4].includes(p.priority)) fail("validation", "priority must be 0-4");
    c.priority = p.priority;
  }
  if (p.estimate !== undefined) c.estimate = p.estimate;
  if (p.dueDate !== undefined) {
    if (p.dueDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(p.dueDate)) fail("validation", "dueDate must be YYYY-MM-DD");
    c.due_date = p.dueDate;
  }
  if (p.assignee !== undefined) c.assignee = p.assignee;
  if (p.delegate !== undefined) c.delegate = p.delegate;
  if (p.goal !== undefined) c.goal_key = p.goal;
  if (p.project !== undefined) c.project_id = p.project ? await projectId(ctx, tx, orgId, p.project) : null;
  if (p.labels !== undefined) c.labels = toJson(p.labels);
  if (p.parentId !== undefined) {
    await checkParent(tx, orgId, p.parentId);
    c.parent_id = p.parentId;
  }
  if (p.attachments !== undefined) c.attachments = toJson(p.attachments);
  if (p.premises !== undefined) c.premises = toJson(p.premises);
  if (p.definition !== undefined) {
    c.definition = p.definition === null ? null : toJson(p.definition);
    c.drafting = p.definition === null ? 1 : 0;
  }
  return c;
}

export function taskApi(ctx: Ctx) {
  const { db } = ctx;
  const api = {
    async createOrg({ key, name }: { key: string; name: string }) {
      if (!/^[A-Z][A-Z0-9]{0,9}$/.test(key)) fail("validation", "org key must be 1-10 uppercase letters/digits");
      const id = newId();
      await db.run("INSERT INTO orgs (id, org_id, key, name, created_at) VALUES (?, ?, ?, ?, ?)", [id, id, key, name, ctx.now()]);
      return toOrg((await db.get<R>("SELECT * FROM orgs WHERE id = ?", [id]))!);
    },
    async getOrg(idOrKey: string) {
      const r = await db.get<R>("SELECT * FROM orgs WHERE id = ? OR key = ?", [idOrKey, idOrKey]);
      return r ? toOrg(r) : null;
    },
    async listOrgs() {
      return (await db.all<R>("SELECT * FROM orgs ORDER BY created_at, key")).map(toOrg);
    },
    async ensureProject(orgId: string, name: string) {
      if (!name.trim()) fail("validation", "project name is required");
      const id = await db.transaction((tx) => projectId(ctx, tx, orgId, name));
      return toProject((await db.get<R>("SELECT * FROM projects WHERE id = ?", [id]))!);
    },
    async listProjects(orgId: string) {
      return (await db.all<R>("SELECT * FROM projects WHERE org_id = ? ORDER BY name", [orgId])).map(toProject);
    },
    async registerAgent(orgId: string, input: { name: string; kind?: string; config?: Record<string, unknown> }) {
      await db.run(
        `INSERT INTO agents (id, org_id, name, kind, config, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (org_id, name) DO UPDATE SET kind = excluded.kind, config = excluded.config`,
        [newId(), orgId, input.name, input.kind ?? input.name, toJson(input.config ?? {}), ctx.now()],
      );
      return toAgent((await db.get<R>("SELECT * FROM agents WHERE org_id = ? AND name = ?", [orgId, input.name]))!);
    },
    async listAgents(orgId: string) {
      return (await db.all<R>("SELECT * FROM agents WHERE org_id = ? ORDER BY name", [orgId])).map(toAgent);
    },
    async syncGoals(orgId: string, source: string, goals: Parameters<Store["syncGoals"]>[2]) {
      const now = ctx.now();
      await db.transaction(async (tx) => {
        const before = await goalSnapshot(tx, orgId);
        for (const g of goals) {
          await tx.run(
            `INSERT INTO goals (org_id, key, type, kind, parent_key, objective_key, statement, milestone, source, version, synced_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (org_id, key) DO UPDATE SET type = excluded.type, kind = excluded.kind, parent_key = excluded.parent_key,
               objective_key = excluded.objective_key, statement = excluded.statement, milestone = excluded.milestone,
               source = excluded.source, version = excluded.version, synced_at = excluded.synced_at`,
            [orgId, g.key, g.type, g.kind, g.parentKey, g.objectiveKey, g.statement, g.milestone, source, g.version, now],
          );
        }
        const keep = goals.map((g) => g.key);
        await tx.run(
          `DELETE FROM goals WHERE org_id = ? AND source = ?${keep.length ? ` AND key NOT IN (${keep.map(() => "?").join(", ")})` : ""}`,
          [orgId, source, ...keep],
        );
        // goals have no task, so a change is logged org-wide; it moves `latestSeq` for the screens
        if ((await goalSnapshot(tx, orgId)) !== before) await appendEvent(ctx, tx, { orgId, taskId: null, type: "goals_synced", actor: SYSTEM, data: { source } });
      });
      return api.listGoals(orgId);
    },
    async listGoals(orgId: string) {
      return (await db.all<R>("SELECT * FROM goals WHERE org_id = ? ORDER BY key", [orgId])).map(toGoal);
    },

    async createTask(orgId: string, input: TaskInput, actor: Actor = YOU): Promise<Task> {
      const state = input.state ?? "Triage";
      if (!["Triage", "Backlog", "Todo"].includes(state)) fail("validation", `cannot create a task in ${state}`);
      if (!input.title?.trim()) fail("validation", "title is required");
      if (state === "Todo") checkReadyForTodo({ definition: input.definition ?? null, goal: input.goal ?? null, attachments: input.attachments ?? [] });
      return db.transaction(async (tx) => {
        const now = ctx.now();
        const fields = await fieldColumns(ctx, tx, orgId, input);
        const id = await insertTaskRow(tx, orgId, {
          title: input.title,
          state_name: state,
          state_type: STATE_TYPES[state],
          drafting: input.definition ? 0 : 1,
          created_at: now,
          updated_at: now,
          state_changed_at: now,
          ...fields,
        });
        await appendEvent(ctx, tx, { orgId, taskId: id, type: "created", actor, body: input.title });
        return mustTask(ctx, tx, id);
      });
    },
    async getTask(idOrIdentifier: string) {
      return db.transaction((tx) => loadTask(ctx, tx, idOrIdentifier));
    },
    async listTasks(orgId: string, f: TaskFilter = {}) {
      const where = ["t.org_id = ?"];
      const params: (string | number)[] = [orgId];
      if (f.states?.length) {
        where.push(`t.state_name IN (${f.states.map(() => "?").join(", ")})`);
        params.push(...f.states);
      } else if (!f.includeCanceled) where.push("t.state_name <> 'Canceled'");
      if (f.project) where.push("p.name = ?") && params.push(f.project);
      if (f.goal) where.push("t.goal_key = ?") && params.push(f.goal);
      if (f.delegate) where.push("t.delegate = ?") && params.push(f.delegate);
      return db.transaction((tx) => queryTasks(ctx, tx, where.join(" AND "), params));
    },
    async updateTask(taskId: string, patch: TaskPatch, actor: Actor = YOU) {
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        const cols = await fieldColumns(ctx, tx, t.orgId, patch);
        if (Object.keys(cols).length === 0) return t;
        await updateTaskRow(ctx, tx, t, cols);
        const defOnly = Object.keys(patch).length === 1 && patch.definition !== undefined;
        await appendEvent(ctx, tx, {
          orgId: t.orgId,
          taskId: t.id,
          type: defOnly ? "definition_set" : "updated",
          actor,
          data: { fields: Object.keys(patch) },
        });
        return mustTask(ctx, tx, t.id);
      });
    },
    async comment(taskId: string, body: string, actor: Actor = YOU, o: { createdAt?: string } = {}) {
      if (o.createdAt !== undefined && Number.isNaN(Date.parse(o.createdAt))) fail("validation", "createdAt must be an ISO time");
      const createdAt = o.createdAt === undefined ? undefined : new Date(o.createdAt).toISOString();
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        const id = await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "comment", actor, body, createdAt });
        return toEvent((await tx.get<R>("SELECT * FROM events WHERE id = ?", [id]))!);
      });
    },
    async listEvents(taskId: string) {
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        return (await tx.all<R>("SELECT * FROM events WHERE task_id = ? ORDER BY seq", [t.id])).map(toEvent);
      });
    },

    async addRelation(fromTaskId: string, type: RelationType, toTaskId: string, actor: Actor = YOU) {
      if (!["blocks", "related", "duplicate"].includes(type)) fail("validation", `unknown relation ${type}`);
      return db.transaction(async (tx) => {
        const a = await mustTask(ctx, tx, fromTaskId);
        const b = await mustTask(ctx, tx, toTaskId);
        if (a.orgId !== b.orgId) fail("cross_org", "relations stay inside one org");
        if (a.id === b.id) fail("validation", "a task cannot relate to itself");
        const id = newId();
        await tx.run(
          "INSERT INTO task_relations (id, org_id, type, task_id, related_task_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
          [id, a.orgId, type, a.id, b.id, ctx.now()],
        );
        await appendEvent(ctx, tx, {
          orgId: a.orgId,
          taskId: a.id,
          type: "relation_added",
          actor,
          body: `${type} ${b.identifier}`,
          data: { relationId: id, type, to: b.id },
        });
        return { id, type, taskId: b.id, identifier: b.identifier, direction: "outgoing" as const };
      });
    },
    async removeRelation(relationId: string, actor: Actor = YOU) {
      await db.transaction(async (tx) => {
        const r = await tx.get<R>("SELECT * FROM task_relations WHERE id = ?", [relationId]);
        if (!r) fail("not_found", `relation ${relationId}`);
        await tx.run("DELETE FROM task_relations WHERE id = ?", [relationId]);
        await appendEvent(ctx, tx, {
          orgId: r!.org_id,
          taskId: r!.task_id,
          type: "relation_removed",
          actor,
          data: { relationId, type: r!.type, to: r!.related_task_id },
        });
      });
    },
  };
  return api;
}

/** For each candidate that is now unblocked (and still open), log `dependency_resolved` once. */
export async function announceUnblocked(ctx: Ctx, tx: Sql, candidateIds: string[]): Promise<void> {
  for (const id of candidateIds) {
    const t = await loadTask(ctx, tx, id);
    if (!t || t.blockedBy.length > 0 || t.state.name === "Done" || t.state.name === "Canceled") continue;
    if (!t.relations.some((r) => r.type === "blocks" && r.direction === "incoming")) continue;
    await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "dependency_resolved", actor: SYSTEM, body: "all blockers are Done/Canceled" });
  }
}

/** Ids of tasks that `taskId` blocks. */
export async function blockedTargets(tx: Sql, taskId: string): Promise<string[]> {
  return (await tx.all<R>("SELECT related_task_id FROM task_relations WHERE type = 'blocks' AND task_id = ?", [taskId])).map(
    (r) => r.related_task_id as string,
  );
}
