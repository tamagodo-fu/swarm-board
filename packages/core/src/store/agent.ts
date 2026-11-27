// Agent / runner side: leases, runs, submitting for review, asks, handoffs.
import type { Row, Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import { contentHash } from "../hash.ts";
import type { AskKind, ClaimOptions, ClaimResult, Handoff, Lease, Run, SubmitInput, Task } from "../types.ts";
import { addMs, agentActor, appendEvent, type Ctx, insert, newId, SYSTEM, toJson, update, updateTaskRow } from "./context.ts";
import { mustTask, queryTasks } from "./load.ts";
import { toAsk, toHandoff, toLease, toRun } from "./rows.ts";
import { projectId } from "./tasks.ts";
import { setState } from "./transition.ts";

type R = Row & Record<string, any>;

function heldLease(t: Task, agent: string): Lease {
  if (!t.lease || t.lease.agent !== agent) fail("lease_not_held", `${agent} does not hold a lease on ${t.identifier}`);
  return t.lease!;
}

async function handoffsFor(tx: Sql, orgId: string, project: string | null, includeRetired = false): Promise<Handoff[]> {
  if (!project) return [];
  const rows = await tx.all<R>(
    `SELECT h.*, p.name AS project_name FROM handoffs h JOIN projects p ON p.id = h.project_id
     WHERE h.org_id = ? AND p.name = ?${includeRetired ? "" : " AND h.retired_at IS NULL"} ORDER BY h.created_at, h.id`,
    [orgId, project],
  );
  return rows.map(toHandoff);
}

const isClaimable = (t: Task) =>
  t.blockedBy.length === 0 && !t.lease && (t.state.name === "Todo" || (t.state.name === "In Progress" && !t.landing));

export function agentApi(ctx: Ctx) {
  const { db } = ctx;
  return {
    async listClaimable(orgId: string): Promise<Task[]> {
      return db.transaction(async (tx) =>
        (await queryTasks(ctx, tx, "t.org_id = ? AND t.state_name IN ('Todo', 'In Progress')", [orgId], "t.state_changed_at, t.number")).filter(
          isClaimable,
        ),
      );
    },

    async claimTask(taskId: string, o: ClaimOptions): Promise<ClaimResult> {
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        if (t.state.name !== "Todo" && t.state.name !== "In Progress") {
          fail("invalid_transition", `${t.identifier} is ${t.state.name}; only Todo (or unleased In Progress) can be claimed`);
        }
        if (t.lease) fail("lease_held", `${t.identifier} is held by ${t.lease.agent} until ${t.lease.expiresAt}`);
        if (t.blockedBy.length) fail("blocked", `${t.identifier} is waiting on ${t.blockedBy.join(", ")}`);
        const now = ctx.now();
        const runId = newId();
        const leaseId = newId();
        await insert(tx, "runs", {
          id: runId,
          org_id: t.orgId,
          task_id: t.id,
          agent: o.agent,
          herdr_workspace: o.herdrWorkspace ?? null,
          herdr_pane: o.herdrPane ?? null,
          session_id: o.sessionId ?? null,
          status: "running",
          started_at: now,
          ended_at: null,
        });
        await insert(tx, "leases", {
          id: leaseId,
          org_id: t.orgId,
          task_id: t.id,
          run_id: runId,
          agent: o.agent,
          acquired_at: now,
          expires_at: addMs(now, o.ttlMs ?? ctx.opts.leaseTtlMs),
          released_at: null,
          release_reason: null,
        });
        if (t.state.name === "Todo") await setState(ctx, tx, t, "In Progress", undefined, { delegate: t.delegate ?? o.agent });
        else await updateTaskRow(ctx, tx, t, {});
        const actor = agentActor(o.agent);
        await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "claimed", actor, data: { runId, leaseId } });
        const handoffs = await handoffsFor(tx, t.orgId, t.project);
        if (handoffs.length) {
          await appendEvent(ctx, tx, {
            orgId: t.orgId,
            taskId: t.id,
            type: "handoffs_attached",
            actor: SYSTEM,
            body: handoffs.map((h) => h.text).join("\n"),
            data: { handoffIds: handoffs.map((h) => h.id) },
          });
        }
        const task = await mustTask(ctx, tx, t.id);
        return { task, lease: task.lease!, run: task.runs.find((r) => r.id === runId)!, handoffs };
      });
    },

    async renewLease(taskId: string, agent: string, ttlMs?: number): Promise<Lease> {
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        // A lease past its expiry that expireLeases has not taken yet is still the agent's (the runner may have been away).
        const row = await tx.get<R>("SELECT * FROM leases WHERE task_id = ? AND released_at IS NULL", [t.id]);
        const l = heldLease({ ...t, lease: row ? toLease(row) : null }, agent);
        await update(tx, "leases", l.id, { expires_at: addMs(ctx.now(), ttlMs ?? ctx.opts.leaseTtlMs) });
        return toLease((await tx.get<R>("SELECT * FROM leases WHERE id = ?", [l.id]))!);
      });
    },

    async releaseLease(taskId: string, agent: string, reason = ""): Promise<Task> {
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        const l = heldLease(t, agent);
        const now = ctx.now();
        await update(tx, "leases", l.id, { released_at: now, release_reason: "released" });
        await update(tx, "runs", l.runId, { status: "ended", ended_at: now });
        await setState(ctx, tx, t, "Todo");
        await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "lease_released", actor: agentActor(agent), body: reason });
        return mustTask(ctx, tx, t.id);
      });
    },

    async expireLeases(orgId?: string): Promise<Task[]> {
      return db.transaction(async (tx) => {
        const now = ctx.now();
        const rows = await tx.all<R>(
          `SELECT * FROM leases WHERE released_at IS NULL AND expires_at <= ?${orgId ? " AND org_id = ?" : ""} ORDER BY expires_at`,
          orgId ? [now, orgId] : [now],
        );
        const out: Task[] = [];
        for (const l of rows.map(toLease)) {
          await update(tx, "leases", l.id, { released_at: now, release_reason: "expired" });
          await update(tx, "runs", l.runId, { status: "expired", ended_at: now });
          const t = await mustTask(ctx, tx, l.taskId);
          if (t.state.name === "In Progress") await setState(ctx, tx, t, "Todo");
          await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "lease_expired", actor: SYSTEM, data: { agent: l.agent } });
          out.push(await mustTask(ctx, tx, t.id));
        }
        return out;
      });
    },

    async updateRun(runId: string, patch: Partial<Pick<Run, "herdrWorkspace" | "herdrPane" | "sessionId">>): Promise<Run> {
      const cols: Record<string, string | null> = {};
      if (patch.herdrWorkspace !== undefined) cols.herdr_workspace = patch.herdrWorkspace;
      if (patch.herdrPane !== undefined) cols.herdr_pane = patch.herdrPane;
      if (patch.sessionId !== undefined) cols.session_id = patch.sessionId;
      return db.transaction(async (tx) => {
        if (!(await tx.get("SELECT id FROM runs WHERE id = ?", [runId]))) fail("not_found", `run ${runId}`);
        if (Object.keys(cols).length) await update(tx, "runs", runId, cols);
        return toRun((await tx.get<R>("SELECT * FROM runs WHERE id = ?", [runId]))!);
      });
    },

    async submitForReview(taskId: string, agent: string, input: SubmitInput): Promise<Task> {
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        const l = heldLease(t, agent);
        const now = ctx.now();
        await update(tx, "leases", l.id, { released_at: now, release_reason: "submitted" });
        await update(tx, "runs", l.runId, { status: "ended", ended_at: now });
        for (const e of t.effects.filter((e) => e.status === "proposed")) await update(tx, "effects", e.id, { status: "canceled" });
        // asks left open would otherwise capture the reviewer's go
        for (const a of t.asks.filter((a) => a.status === "open")) await update(tx, "asks", a.id, { status: "canceled", answered_at: now });
        if (input.output !== undefined) {
          // a new output needs a new approval
          await tx.run("UPDATE grants SET revoked_at = ? WHERE task_id = ? AND scope = 'output' AND revoked_at IS NULL", [now, t.id]);
        }
        for (const e of input.effects ?? []) {
          await insert(tx, "effects", {
            id: newId(),
            org_id: t.orgId,
            task_id: t.id,
            kind: e.kind,
            target: e.target,
            payload: toJson(e.payload),
            content_hash: contentHash({ kind: e.kind, target: e.target, payload: e.payload }),
            status: "proposed",
            not_before: null,
            approved_at: null,
            executed_at: null,
            result: null,
            error: null,
            created_at: now,
          });
        }
        const extra: Record<string, string> = {};
        if (input.output !== undefined) extra.output = toJson(input.output);
        if (input.premises !== undefined) extra.premises = toJson(input.premises);
        await setState(ctx, tx, t, "In Review", undefined, extra);
        await appendEvent(ctx, tx, {
          orgId: t.orgId,
          taskId: t.id,
          type: "submitted",
          actor: agentActor(agent),
          body: input.note ?? "",
          data: { effects: (input.effects ?? []).length },
        });
        return mustTask(ctx, tx, t.id);
      });
    },

    async openAsk(taskId: string, i: { agent: string; kind: AskKind; payload: Record<string, unknown>; runId?: string | null }) {
      if (i.kind !== "question" && i.kind !== "permission") fail("validation", `unknown ask kind ${String(i.kind)}`);
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        if (t.state.name !== "In Progress") fail("invalid_transition", `asks are for In Progress tasks; ${t.identifier} is ${t.state.name}`);
        const id = newId();
        await insert(tx, "asks", {
          id,
          org_id: t.orgId,
          task_id: t.id,
          run_id: i.runId ?? t.lease?.runId ?? null,
          agent: i.agent,
          kind: i.kind,
          payload: toJson(i.payload),
          status: "open",
          answer: null,
          created_at: ctx.now(),
          answered_at: null,
        });
        await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "ask_opened", actor: agentActor(i.agent), data: { askId: id, kind: i.kind } });
        return toAsk((await tx.get<R>("SELECT * FROM asks WHERE id = ?", [id]))!);
      });
    },
    async getAsk(askId: string) {
      const r = await db.get<R>("SELECT * FROM asks WHERE id = ?", [askId]);
      return r ? toAsk(r) : null;
    },
    async listOpenAsks(orgId: string) {
      return (await db.all<R>("SELECT * FROM asks WHERE org_id = ? AND status = 'open' ORDER BY created_at, id", [orgId])).map(toAsk);
    },

    async addHandoff(orgId: string, i: { project: string; text: string; sourceEventIds?: string[] }): Promise<Handoff> {
      if (!i.text.trim()) fail("validation", "handoff text is required");
      return db.transaction(async (tx) => {
        const id = newId();
        await tx.run("INSERT INTO handoffs (id, org_id, project_id, text, source_event_ids, created_at) VALUES (?, ?, ?, ?, ?, ?)", [
          id,
          orgId,
          await projectId(ctx, tx, orgId, i.project),
          i.text,
          toJson(i.sourceEventIds ?? []),
          ctx.now(),
        ]);
        return (await handoffsFor(tx, orgId, i.project)).find((h) => h.id === id)!;
      });
    },
    async listHandoffs(orgId: string, project?: string, o: { includeRetired?: boolean } = {}): Promise<Handoff[]> {
      const all = o.includeRetired ?? false;
      if (project) return db.transaction((tx) => handoffsFor(tx, orgId, project, all));
      const rows = await db.all<R>(
        `SELECT h.*, p.name AS project_name FROM handoffs h JOIN projects p ON p.id = h.project_id
         WHERE h.org_id = ?${all ? "" : " AND h.retired_at IS NULL"} ORDER BY p.name, h.created_at, h.id`,
        [orgId],
      );
      return rows.map(toHandoff);
    },
    async retireHandoff(handoffId: string): Promise<Handoff> {
      await db.run("UPDATE handoffs SET retired_at = ? WHERE id = ?", [ctx.now(), handoffId]);
      const r = await db.get<R>(
        "SELECT h.*, p.name AS project_name FROM handoffs h JOIN projects p ON p.id = h.project_id WHERE h.id = ?",
        [handoffId],
      );
      return r ? toHandoff(r) : fail("not_found", `handoff ${handoffId}`);
    },
  };
}
