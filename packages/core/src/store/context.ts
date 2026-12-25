import { randomUUID } from "node:crypto";
import type { Db, Param, Row, Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import type { Actor, EventType, StoreOptions } from "../types.ts";

export interface Ctx {
  db: Db;
  now(): string;
  nowMs(): number;
  opts: Required<Omit<StoreOptions, "now" | "schema" | "migrationsDir">>;
}

export function makeCtx(db: Db, o: StoreOptions = {}): Ctx {
  const clock = o.now ?? (() => new Date());
  return {
    db,
    now: () => clock().toISOString(),
    nowMs: () => clock().getTime(),
    opts: {
      leaseTtlMs: o.leaseTtlMs ?? 10 * 60_000,
      grantTtlMs: o.grantTtlMs ?? 24 * 3600_000,
      landingDelayMs: o.landingDelayMs ?? 8000,
      undoDepth: o.undoDepth ?? 30,
      effectExecutor: o.effectExecutor ?? false,
      sendsOnApproval: o.sendsOnApproval ?? (() => true),
      unassignedArchiveNeedsWords: o.unassignedArchiveNeedsWords ?? (() => false),
    },
  };
}

export const newId = (): string => randomUUID();
export const YOU: Actor = { kind: "human", name: "you" };
export const SYSTEM: Actor = { kind: "system", name: "swarm-board" };
export const agentActor = (name: string): Actor => ({ kind: "agent", name });

export const toJson = (v: unknown): string => JSON.stringify(v ?? null);
export const fromJson = <T>(v: unknown, fallback: T): T => (typeof v === "string" ? (JSON.parse(v) as T) ?? fallback : fallback);
export const addMs = (iso: string, ms: number): string => new Date(new Date(iso).getTime() + ms).toISOString();

// ---------- undo tracking ----------

/** Records what a human action changed, so `undo` can put it back. */
export interface Tracker {
  created: Array<[string, string]>;
  before: Array<[string, Row]>;
  touched: Set<string>;
}
export const newTracker = (): Tracker => ({ created: [], before: [], touched: new Set() });

const TABLES = new Set(["tasks", "asks", "grants", "effects", "leases", "runs", "task_relations"]);
const checkTable = (t: string) => {
  if (!TABLES.has(t)) throw new Error(`untracked table ${t}`);
};

export async function insert(tx: Sql, table: string, row: Record<string, Param>, tr?: Tracker): Promise<void> {
  const cols = Object.keys(row);
  await tx.run(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, Object.values(row));
  if (tr) {
    checkTable(table);
    tr.created.push([table, row.id as string]);
  }
}

/** Plain UPDATE by id (no version check). */
export async function update(tx: Sql, table: string, id: string, patch: Record<string, Param>, tr?: Tracker): Promise<void> {
  if (tr) await remember(tx, table, id, tr);
  const cols = Object.keys(patch);
  await tx.run(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [...Object.values(patch), id]);
}

async function remember(tx: Sql, table: string, id: string, tr: Tracker): Promise<void> {
  checkTable(table);
  const k = `${table}:${id}`;
  if (tr.touched.has(k)) return;
  tr.touched.add(k);
  const row = await tx.get(`SELECT * FROM ${table} WHERE id = ?`, [id]);
  if (row) tr.before.push([table, row]);
}

/** UPDATE a task with optimistic concurrency. Bumps version and updated_at. */
export async function updateTaskRow(
  ctx: Ctx,
  tx: Sql,
  task: { id: string; version: number },
  patch: Record<string, Param>,
  tr?: Tracker,
): Promise<number> {
  if (tr) await remember(tx, "tasks", task.id, tr);
  const full = { ...patch, updated_at: ctx.now(), version: task.version + 1 };
  const cols = Object.keys(full);
  const n = await tx.run(`UPDATE tasks SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ? AND version = ?`, [
    ...Object.values(full),
    task.id,
    task.version,
  ]);
  if (n !== 1) fail("conflict", `task ${task.id} changed concurrently; reload and retry`);
  return task.version + 1;
}

// ---------- events ----------

export interface EventInput {
  id?: string;
  orgId: string;
  taskId: string | null;
  type: EventType;
  actor: Actor;
  body?: string;
  data?: Record<string, unknown>;
  undoable?: boolean;
  undoesEventId?: string;
  /** When it happened, if not now (imported history). */
  createdAt?: string;
}

export async function appendEvent(ctx: Ctx, tx: Sql, e: EventInput): Promise<string> {
  const seqRow = await tx.get<{ event_seq: number }>(
    "UPDATE orgs SET event_seq = event_seq + 1 WHERE id = ? RETURNING event_seq",
    [e.orgId],
  );
  if (!seqRow) fail("not_found", `org ${e.orgId}`);
  const id = e.id ?? newId();
  await tx.run(
    `INSERT INTO events (id, org_id, task_id, seq, type, actor_kind, actor_name, body, data, undoable, undoes_event_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      e.orgId,
      e.taskId,
      Number(seqRow!.event_seq),
      e.type,
      e.actor.kind,
      e.actor.name,
      e.body ?? "",
      toJson(e.data ?? {}),
      e.undoable ? 1 : 0,
      e.undoesEventId ?? null,
      e.createdAt ?? ctx.now(),
    ],
  );
  return id;
}
