// Initiatives, their updates (and the drafts that wait for the person), and the import from outside.
// Changes are logged as events with no task, which moves `latestSeq` for the screens.
import type { Row, Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import { subtreeOf } from "../initiatives.ts";
import type {
  Actor,
  ImportedInitiative,
  Initiative,
  InitiativeChange,
  InitiativeHealth,
  InitiativeInput,
  InitiativePatch,
  InitiativeStatus,
  InitiativeUpdate,
  InitiativeUpdateInput,
} from "../types.ts";
import { appendEvent, type Ctx, fromJson, newId, SYSTEM, toJson, YOU } from "./context.ts";
import { projectId } from "./tasks.ts";

type R = Row & Record<string, any>;

const STATUSES: InitiativeStatus[] = ["Proposed", "Planned", "Active", "Completed", "Canceled"];
const HEALTHS: InitiativeHealth[] = ["onTrack", "atRisk", "offTrack"];

const toUpdate = (r: R): InitiativeUpdate => ({
  id: r.id,
  orgId: r.org_id,
  initiativeKey: r.initiative_key,
  health: r.health,
  body: r.body,
  state: r.state,
  author: { kind: r.author_kind, name: r.author_name },
  comment: r.comment,
  changes: fromJson(r.changes, []),
  createdAt: r.created_at,
  postedAt: r.posted_at,
});

/** Every initiative of the org, by key, with its projects and latest posted update. */
export async function loadInitiatives(tx: Sql, orgId: string): Promise<Initiative[]> {
  const rows = await tx.all<R>("SELECT * FROM initiatives WHERE org_id = ?", [orgId]);
  const links = await tx.all<R>(
    "SELECT l.initiative_key, p.name FROM initiative_projects l JOIN projects p ON p.id = l.project_id WHERE l.org_id = ? ORDER BY p.name",
    [orgId],
  );
  const posted = await tx.all<R>("SELECT * FROM initiative_updates WHERE org_id = ? AND state = 'posted' ORDER BY created_at, posted_seq", [orgId]);
  const latest = new Map(posted.map((r) => [r.initiative_key as string, toUpdate(r)]));
  return rows
    .map((r): Initiative => {
      const update = latest.get(r.key) ?? null;
      return {
        orgId: r.org_id,
        key: r.key,
        name: r.name,
        description: r.description,
        owner: r.owner,
        status: r.status,
        targetDate: r.target_date,
        parentKey: r.parent_key,
        projects: links.filter((l) => l.initiative_key === r.key).map((l) => l.name as string),
        imported: Number(r.imported) === 1,
        missingSince: r.missing_since,
        health: Number(r.imported) === 1 ? null : (update?.health ?? null),
        latestUpdate: update,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
    })
    // "IN-2" before "IN-10"
    .sort((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));
}

async function mustInitiative(tx: Sql, orgId: string, key: string): Promise<Initiative> {
  return (await loadInitiatives(tx, orgId)).find((i) => i.key === key) ?? fail("not_found", `initiative ${key}`);
}

/** One made here: imported ones are read-only. */
async function mustOwn(tx: Sql, orgId: string, key: string): Promise<Initiative> {
  const i = await mustInitiative(tx, orgId, key);
  return i.imported ? fail("validation", `${key} is managed outside swarm-board (imported): it cannot be edited here`) : i;
}

const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);

async function columns(tx: Sql, orgId: string, key: string | null, p: InitiativePatch): Promise<Record<string, string | null>> {
  const c: Record<string, string | null> = {};
  if (p.name !== undefined) c.name = p.name.trim() || fail("validation", "name is required");
  if (p.description !== undefined) c.description = p.description;
  if (p.owner !== undefined) c.owner = p.owner?.trim() || null;
  if (p.status !== undefined) c.status = STATUSES.includes(p.status) ? p.status : fail("validation", `status must be one of ${STATUSES.join(", ")}`);
  if (p.targetDate !== undefined) c.target_date = p.targetDate === null || isDate(p.targetDate) ? p.targetDate : fail("validation", "targetDate must be YYYY-MM-DD");
  if (p.parentKey !== undefined) {
    if (p.parentKey) {
      const all = await loadInitiatives(tx, orgId);
      if (!all.some((i) => i.key === p.parentKey)) fail("not_found", `initiative ${p.parentKey}`);
      if (key && subtreeOf(key, all).has(p.parentKey)) fail("validation", "an initiative cannot be under itself");
    }
    c.parent_key = p.parentKey || null;
  }
  return c;
}

async function setProjects(ctx: Ctx, tx: Sql, orgId: string, key: string, names: string[]): Promise<void> {
  await tx.run("DELETE FROM initiative_projects WHERE org_id = ? AND initiative_key = ?", [orgId, key]);
  for (const name of new Set(names.map((n) => n.trim()).filter(Boolean))) {
    await tx.run("INSERT INTO initiative_projects (org_id, initiative_key, project_id) VALUES (?, ?, ?)", [orgId, key, await projectId(ctx, tx, orgId, name)]);
  }
}

const logged = (ctx: Ctx, tx: Sql, orgId: string, actor: Actor, data: Record<string, unknown>) =>
  appendEvent(ctx, tx, { orgId, taskId: null, type: "initiative_changed", actor, data });

function checkUpdate(i: Partial<InitiativeUpdateInput>): void {
  if (i.health !== undefined && !HEALTHS.includes(i.health)) fail("validation", `health must be one of ${HEALTHS.join(", ")}`);
  if (i.body !== undefined && !i.body.trim()) fail("validation", "the update is empty");
}

/** The fields an update reports on, as they are now. */
const snapshotOf = (i: Initiative): Record<InitiativeChange["field"], string | null> => ({ status: i.status, owner: i.owner, targetDate: i.targetDate });

/** Draft or new row → posted: records what changed since the previous posted update. */
async function publish(ctx: Ctx, tx: Sql, i: Initiative, id: string, actor: Actor): Promise<InitiativeUpdate> {
  const prev = await tx.get<R>(
    "SELECT snapshot FROM initiative_updates WHERE org_id = ? AND initiative_key = ? AND state = 'posted' ORDER BY posted_seq DESC LIMIT 1",
    [i.orgId, i.key],
  );
  const before = fromJson<Record<string, string | null> | null>(prev?.snapshot, null);
  const now = snapshotOf(i);
  const changes = before
    ? (Object.keys(now) as InitiativeChange["field"][]).filter((f) => before[f] !== now[f]).map((field) => ({ field, from: before[field] ?? null, to: now[field] }))
    : [];
  // the org's event number orders updates posted within the same millisecond
  await logged(ctx, tx, i.orgId, actor, { key: i.key, update: id });
  const seq = await tx.get<R>("SELECT event_seq FROM orgs WHERE id = ?", [i.orgId]);
  await tx.run("UPDATE initiative_updates SET state = 'posted', changes = ?, snapshot = ?, posted_at = ?, posted_seq = ? WHERE id = ?", [
    toJson(changes),
    toJson(now),
    ctx.now(),
    Number(seq!.event_seq),
    id,
  ]);
  return toUpdate((await tx.get<R>("SELECT * FROM initiative_updates WHERE id = ?", [id]))!);
}

async function insertDraft(ctx: Ctx, tx: Sql, i: Initiative, input: InitiativeUpdateInput, actor: Actor): Promise<string> {
  const id = newId();
  await tx.run(
    `INSERT INTO initiative_updates (id, org_id, initiative_key, health, body, state, author_kind, author_name, changes, created_at)
     VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, '[]', ?)`,
    [id, i.orgId, i.key, input.health, input.body.trim(), actor.kind, actor.name, ctx.now()],
  );
  return id;
}

async function mustDraft(tx: Sql, draftId: string): Promise<R> {
  const d = await tx.get<R>("SELECT * FROM initiative_updates WHERE id = ?", [draftId]);
  if (!d) fail("not_found", `draft ${draftId}`);
  if (d!.state !== "draft") fail("invalid_transition", `the draft is already ${d!.state}`);
  return d!;
}

export function initiativeApi(ctx: Ctx) {
  const { db } = ctx;
  return {
    async listInitiatives(orgId: string): Promise<Initiative[]> {
      return db.transaction((tx) => loadInitiatives(tx, orgId));
    },
    async getInitiative(orgId: string, key: string): Promise<Initiative | null> {
      return db.transaction(async (tx) => (await loadInitiatives(tx, orgId)).find((i) => i.key === key) ?? null);
    },
    async createInitiative(orgId: string, input: InitiativeInput, actor: Actor = YOU): Promise<Initiative> {
      if (!input.name?.trim()) fail("validation", "name is required");
      return db.transaction(async (tx) => {
        const { projects, ...fields } = input;
        const cols = await columns(tx, orgId, null, { status: "Planned", ...fields });
        const seq = await tx.get<R>("UPDATE orgs SET initiative_seq = initiative_seq + 1 WHERE id = ? RETURNING initiative_seq", [orgId]);
        if (!seq) fail("not_found", `org ${orgId}`);
        const key = `IN-${Number(seq!.initiative_seq)}`;
        const now = ctx.now();
        const row: Record<string, string | number | null> = { org_id: orgId, key, description: "", imported: 0, created_at: now, updated_at: now, ...cols };
        const names = Object.keys(row);
        await tx.run(`INSERT INTO initiatives (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, Object.values(row));
        if (projects) await setProjects(ctx, tx, orgId, key, projects);
        await logged(ctx, tx, orgId, actor, { key });
        return mustInitiative(tx, orgId, key);
      });
    },
    async updateInitiative(orgId: string, key: string, patch: InitiativePatch, actor: Actor = YOU): Promise<Initiative> {
      return db.transaction(async (tx) => {
        await mustOwn(tx, orgId, key);
        const { projects, ...fields } = patch;
        const cols = { ...(await columns(tx, orgId, key, fields)), updated_at: ctx.now() };
        await tx.run(`UPDATE initiatives SET ${Object.keys(cols).map((c) => `${c} = ?`).join(", ")} WHERE org_id = ? AND key = ?`, [...Object.values(cols), orgId, key]);
        if (projects) await setProjects(ctx, tx, orgId, key, projects);
        await logged(ctx, tx, orgId, actor, { key, fields: Object.keys(patch) });
        return mustInitiative(tx, orgId, key);
      });
    },
    async importInitiatives(orgId: string, items: ImportedInitiative[]): Promise<{ skipped: string[] }> {
      const keys = new Set<string>();
      for (const i of items) {
        if (!i.key?.trim() || !i.name?.trim()) fail("validation", "every imported initiative needs a key and a name");
        if (keys.has(i.key)) fail("validation", `the key ${i.key} appears twice`);
        if (i.targetDate && !isDate(i.targetDate)) fail("validation", `${i.key}: targetDate must be YYYY-MM-DD`);
        keys.add(i.key);
      }
      return db.transaction(async (tx) => {
        const now = ctx.now();
        const rows = new Map((await tx.all<R>("SELECT * FROM initiatives WHERE org_id = ?", [orgId])).map((r) => [r.key as string, r]));
        const skipped: string[] = [];
        let changed = false;
        for (const i of items) {
          const old = rows.get(i.key);
          if (old && Number(old.imported) !== 1) {
            skipped.push(i.key);
            continue;
          }
          const next = [i.name, i.description ?? "", i.owner || null, i.targetDate || null, i.parentKey || null];
          const same = old && old.missing_since === null && [old.name, old.description, old.owner, old.target_date, old.parent_key].every((v, n) => v === next[n]);
          if (same) continue;
          changed = true;
          await tx.run(
            `INSERT INTO initiatives (org_id, key, name, description, owner, target_date, parent_key, imported, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
             ON CONFLICT (org_id, key) DO UPDATE SET name = excluded.name, description = excluded.description, owner = excluded.owner,
               target_date = excluded.target_date, parent_key = excluded.parent_key, missing_since = NULL, updated_at = excluded.updated_at`,
            [orgId, i.key, ...next, now, now],
          );
        }
        for (const [key, r] of rows) {
          if (Number(r.imported) !== 1 || keys.has(key) || r.missing_since !== null) continue;
          changed = true;
          await tx.run("UPDATE initiatives SET missing_since = ?, updated_at = ? WHERE org_id = ? AND key = ?", [now, now, orgId, key]);
        }
        if (changed) await logged(ctx, tx, orgId, SYSTEM, { imported: items.length });
        return { skipped };
      });
    },

    async listInitiativeUpdates(orgId: string, key?: string): Promise<InitiativeUpdate[]> {
      return db.transaction(async (tx) => {
        if (key !== undefined) await mustInitiative(tx, orgId, key);
        const rows = await tx.all<R>(
          `SELECT * FROM initiative_updates WHERE org_id = ? AND state = 'posted'${key === undefined ? "" : " AND initiative_key = ?"} ORDER BY created_at DESC, posted_seq DESC`,
          key === undefined ? [orgId] : [orgId, key],
        );
        return rows.map(toUpdate);
      });
    },
    async postInitiativeUpdate(orgId: string, key: string, input: InitiativeUpdateInput, actor: Actor = YOU): Promise<InitiativeUpdate> {
      checkUpdate({ health: input.health, body: input.body ?? "" });
      return db.transaction(async (tx) => {
        const i = await mustInitiative(tx, orgId, key);
        return publish(ctx, tx, i, await insertDraft(ctx, tx, i, input, actor), actor);
      });
    },
    async draftInitiativeUpdate(orgId: string, key: string, input: InitiativeUpdateInput, actor: Actor): Promise<InitiativeUpdate> {
      checkUpdate({ health: input.health, body: input.body ?? "" });
      return db.transaction(async (tx) => {
        const i = await mustInitiative(tx, orgId, key);
        const id = await insertDraft(ctx, tx, i, input, actor);
        await logged(ctx, tx, orgId, actor, { key, draft: id });
        return toUpdate((await tx.get<R>("SELECT * FROM initiative_updates WHERE id = ?", [id]))!);
      });
    },
    async listInitiativeDrafts(orgId: string): Promise<InitiativeUpdate[]> {
      return (await db.all<R>("SELECT * FROM initiative_updates WHERE org_id = ? AND state = 'draft' ORDER BY created_at, initiative_key", [orgId])).map(toUpdate);
    },
    async approveInitiativeDraft(draftId: string, edits: Partial<InitiativeUpdateInput> = {}): Promise<InitiativeUpdate> {
      checkUpdate(edits);
      return db.transaction(async (tx) => {
        const d = await mustDraft(tx, draftId);
        const i = await mustInitiative(tx, d.org_id, d.initiative_key);
        await tx.run("UPDATE initiative_updates SET health = ?, body = ? WHERE id = ?", [edits.health ?? d.health, edits.body?.trim() ?? d.body, draftId]);
        return publish(ctx, tx, i, draftId, YOU);
      });
    },
    async getInitiativeUpdate(id: string): Promise<InitiativeUpdate | null> {
      return db.transaction(async (tx) => {
        const r = await tx.get<R>("SELECT * FROM initiative_updates WHERE id = ?", [id]);
        return r ? toUpdate(r) : null;
      });
    },
    async rejectInitiativeDraft(draftId: string, comment?: string): Promise<InitiativeUpdate> {
      return db.transaction(async (tx) => {
        const d = await mustDraft(tx, draftId);
        await tx.run("UPDATE initiative_updates SET state = 'rejected', comment = ? WHERE id = ?", [comment?.trim() || null, draftId]);
        await logged(ctx, tx, d.org_id, YOU, { key: d.initiative_key, rejected: draftId });
        return toUpdate((await tx.get<R>("SELECT * FROM initiative_updates WHERE id = ?", [draftId]))!);
      });
    },
  };
}
