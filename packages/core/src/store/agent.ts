// Agent / runner side: leases, runs, submitting for review, asks, handoffs.
import type { Row, Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import { checkSlackDraft, type SavedDraft } from "../slack-draft.ts";
import { CHORE_LABELER, isChore } from "../chores.ts";
import { contentHash } from "../hash.ts";
import type { AskKind, ClaimOptions, ClaimResult, Handoff, Lease, Run, RunRef, SubmitInput, Task, TaskRevision } from "../types.ts";
import { addMs, agentActor, appendEvent, type Ctx, insert, newId, SYSTEM, toJson, update, updateTaskRow } from "./context.ts";
import { mustTask, queryTasks } from "./load.ts";
import { toAsk, toHandoff, toLease, toRun } from "./rows.ts";
import { projectId } from "./tasks.ts";
import { setState } from "./transition.ts";

type R = Row & Record<string, any>;

/** The task's lease, if the agent holds it and the caller is the run that holds it (see `RunRef`). */
export function heldLease(t: Task, lease: Lease | null, agent: string, from: RunRef = {}): Lease {
  if (!lease || lease.agent !== agent) fail("lease_not_held", `${agent} does not hold a lease on ${t.identifier}`);
  const pane = t.runs.find((r) => r.id === lease!.runId)?.herdrPane;
  if (from.runId && from.runId !== lease!.runId && !(pane && pane === from.pane)) {
    fail("lease_not_held", `another run holds the lease on ${t.identifier}; this run lost it`);
  }
  return lease!;
}

/** The newest unreleased lease, expired or not: until it is taken away it is still the holder's (the runner may have been away). */
async function unreleasedLease(tx: Sql, taskId: string): Promise<Lease | null> {
  const row = await tx.get<R>("SELECT * FROM leases WHERE task_id = ? AND released_at IS NULL ORDER BY acquired_at DESC", [taskId]);
  return row ? toLease(row) : null;
}

/** Ends a run's lease. Its open asks go with it: nobody is left to receive the answer. */
async function endLease(ctx: Ctx, tx: Sql, l: Lease, reason: "released" | "expired"): Promise<void> {
  const now = ctx.now();
  await update(tx, "leases", l.id, { released_at: now, release_reason: reason });
  await update(tx, "runs", l.runId, { status: reason === "expired" ? "expired" : "ended", ended_at: now });
  await tx.run("UPDATE asks SET status = 'canceled', answered_at = ? WHERE run_id = ? AND status = 'open'", [now, l.runId]);
}

async function expireLease(ctx: Ctx, tx: Sql, l: Lease): Promise<void> {
  await endLease(ctx, tx, l, "expired");
  await appendEvent(ctx, tx, { orgId: l.orgId, taskId: l.taskId, type: "lease_expired", actor: SYSTEM, data: { agent: l.agent } });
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
  t.blockedBy.length === 0 && !t.lease && (t.state.name === "Todo" || (t.state.name === "In Progress" && !t.landing && !t.heldByHand));

async function checkEventRevision(tx: Sql, task: Task, revision: TaskRevision | undefined, eventId: string): Promise<void> {
  if (!revision) return;
  // Our event already holds the org's sequence lock. Any earlier comments are visible and a conflict rolls back our writes.
  const previous = await tx.get<{ seq: number }>("SELECT MAX(seq) AS seq FROM events WHERE task_id = ? AND id <> ?", [task.id, eventId]);
  if (Number(previous?.seq) !== revision.eventSeq) fail("conflict", `${task.identifier} history changed concurrently`);
}

export function agentApi(ctx: Ctx) {
  const { db } = ctx;
  return {
    async listClaimable(orgId: string): Promise<Task[]> {
      return db.transaction(async (tx) =>
        (await queryTasks(ctx, tx, "t.org_id = ? AND t.state_name IN ('Todo', 'In Progress')", [orgId], "t.state_changed_at, t.number"))
          .filter(isClaimable)
          // put-off ones last, in the order they were put off
          .sort((a, b) => (a.putOffAt ?? "").localeCompare(b.putOffAt ?? "")),
      );
    },

    async claimTask(taskId: string, o: ClaimOptions): Promise<ClaimResult> {
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        if (o.expectedRevision && t.version !== o.expectedRevision.version) fail("conflict", `${t.identifier} changed concurrently`);
        if (t.state.name !== "Todo" && t.state.name !== "In Progress") {
          fail("invalid_transition", `${t.identifier} is ${t.state.name}; only Todo (or unleased In Progress) can be claimed`);
        }
        if (t.lease) fail("lease_held", `${t.identifier} is held by ${t.lease.agent} until ${t.lease.expiresAt}`);
        if (t.blockedBy.length) fail("blocked", `${t.identifier} is waiting on ${t.blockedBy.join(", ")}`);
        const now = ctx.now();
        // A lapsed lease nobody expired yet ends here, or expiring it later would act on the new run's task.
        const lapsed = await tx.all<R>("SELECT * FROM leases WHERE task_id = ? AND released_at IS NULL", [t.id]);
        for (const l of lapsed.map(toLease)) await expireLease(ctx, tx, l);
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
        const delegate = t.delegate ?? (o.defaultDelegate === undefined ? o.agent : o.defaultDelegate);
        if (t.state.name === "Todo") await setState(ctx, tx, t, "In Progress", undefined, { delegate });
        else await updateTaskRow(ctx, tx, t, { held_by_hand: 0 });
        const actor = agentActor(o.agent);
        const eventId = await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "claimed", actor, data: { runId, leaseId } });
        await checkEventRevision(tx, t, o.expectedRevision, eventId);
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

    async renewLease(taskId: string, agent: string, ttlMs?: number, from?: RunRef): Promise<Lease> {
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        const l = heldLease(t, await unreleasedLease(tx, t.id), agent, from);
        await update(tx, "leases", l.id, { expires_at: addMs(ctx.now(), ttlMs ?? ctx.opts.leaseTtlMs) });
        return toLease((await tx.get<R>("SELECT * FROM leases WHERE id = ?", [l.id]))!);
      });
    },

    async releaseLease(taskId: string, agent: string, reason = "", from?: RunRef): Promise<Task> {
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        const l = heldLease(t, t.lease, agent, from);
        await endLease(ctx, tx, l, "released");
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
          await expireLease(ctx, tx, l);
          const t = await mustTask(ctx, tx, l.taskId);
          // another run may hold the task by now
          if (t.state.name === "In Progress" && !(await unreleasedLease(tx, t.id))) await setState(ctx, tx, t, "Todo");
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

    async submitForReview(taskId: string, agent: string, input: SubmitInput, from?: RunRef): Promise<Task> {
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        const l = heldLease(t, t.lease, agent, from);
        if (input.expectedRevision && t.version !== input.expectedRevision.version) fail("conflict", `${t.identifier} changed concurrently`);
        const now = ctx.now();
        const saved = await tx.all<{ data: string; created_at: string }>("SELECT data, created_at FROM events WHERE task_id = ? AND type = 'slack_draft_saved' ORDER BY seq", [t.id]);
        const checked = checkSlackDraft(t, input, saved.map((e) => ({ ...(JSON.parse(e.data) as Omit<SavedDraft, "at">), at: e.created_at })));
        if (input.sent) {
          const approved = await tx.get(
            "SELECT id FROM grants WHERE task_id = ? AND scope = 'output' AND content_hash = ? AND revoked_at IS NULL AND expires_at > ?",
            [t.id, contentHash(t.output), now],
          );
          if (!t.output?.send || !approved) fail("invalid_transition", `${t.identifier} has no approved send (the permission may have been taken back): submit it for review instead, and say whether anything went out`);
        }
        if (input.done) {
          if (!isChore(t)) fail("invalid_transition", `${t.identifier} is not a chore: submit it for the person's review`);
          // The labels as they are now must be triage's: the last change to them is its own.
          const updates = await tx.all<{ data: string; actor_kind: string; actor_name: string }>(
            "SELECT data, actor_kind, actor_name FROM events WHERE task_id = ? AND type = 'updated' ORDER BY seq",
            [t.id],
          );
          const last = updates.filter((e) => ((JSON.parse(e.data) as { fields?: string[] }).fields ?? []).includes("labels")).at(-1);
          if (!last || last.actor_kind !== CHORE_LABELER.kind || last.actor_name !== CHORE_LABELER.name) {
            fail("invalid_transition", `triage did not label ${t.identifier} a chore: submit it for the person's review`);
          }
          if ((input.output ?? t.output)?.send) fail("invalid_transition", `${t.identifier} has a send still to do: submit it for the person's review`);
          if (t.asks.some((a) => a.kind === "permission" && a.status === "denied")) fail("invalid_transition", `the person refused a permission on ${t.identifier}: submit it for their review`);
        }
        await update(tx, "leases", l.id, { released_at: now, release_reason: "submitted" });
        await update(tx, "runs", l.runId, { status: "ended", ended_at: now });
        // This submission replaces the earlier sends, failed ones included. With an executor, approved ones are already on their way.
        const replaced = ctx.opts.effectExecutor ? ["proposed", "failed"] : ["proposed", "failed", "approved", "executing"];
        for (const e of t.effects.filter((e) => replaced.includes(e.status))) await update(tx, "effects", e.id, { status: "canceled" });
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
        if (checked !== undefined) extra.output = toJson(checked);
        // Sent: nothing is left to send. (A Done output that still names a send is one nobody sent.)
        if (input.sent) {
          const { send: _send, sendKind: _kind, ...rest } = checked ?? t.output!;
          extra.output = toJson(rest);
        }
        if (input.premises !== undefined) extra.premises = toJson(input.premises);
        await setState(ctx, tx, t, input.sent || input.done ? "Done" : "In Review", undefined, extra);
        const eventId = await appendEvent(ctx, tx, {
          orgId: t.orgId,
          taskId: t.id,
          type: "submitted",
          actor: agentActor(agent),
          body: input.note ?? "",
          data: { effects: (input.effects ?? []).length, ...(input.sent ? { sent: true } : {}), ...(input.done ? { done: true } : {}) },
        });
        await checkEventRevision(tx, t, input.expectedRevision, eventId);
        return mustTask(ctx, tx, t.id);
      });
    },

    async recordSlackDraft(taskId: string, draft: { channel: string; threadTs: string | null; text: string }, by: { agent: string; runId?: string | null }) {
      await db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        const data = { channel: draft.channel, threadTs: draft.threadTs, text: draft.text, ...(by.runId ? { runId: by.runId } : {}) };
        await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "slack_draft_saved", actor: agentActor(by.agent), data });
      });
    },

    async openAsk(taskId: string, i: { agent: string; kind: AskKind; payload: Record<string, unknown> } & RunRef) {
      if (i.kind !== "question" && i.kind !== "permission") fail("validation", `unknown ask kind ${String(i.kind)}`);
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        if (t.state.name !== "In Progress") fail("invalid_transition", `asks are for In Progress tasks; ${t.identifier} is ${t.state.name}`);
        const lease = await unreleasedLease(tx, t.id);
        // A caller that names its run must hold the lease; one that does not still may not ask over another agent's.
        const held = i.runId || lease ? heldLease(t, lease, i.agent, i) : null;
        const id = newId();
        await insert(tx, "asks", {
          id,
          org_id: t.orgId,
          task_id: t.id,
          run_id: held?.runId ?? null,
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
    async closeAskFromPane(askId: string, outcome: "allowed" | "denied" | "canceled") {
      return db.transaction(async (tx) => {
        const r = await tx.get<R>("SELECT * FROM asks WHERE id = ?", [askId]);
        if (!r) return false;
        const ask = toAsk(r);
        if (ask.kind !== "permission" && outcome !== "canceled") fail("validation", "only a permission is answered in a pane");
        const allow = outcome === "allowed";
        const answer = outcome === "canceled" ? null : toJson({ allow, via: "pane" });
        const n = await tx.run("UPDATE asks SET status = ?, answer = ?, answered_at = ? WHERE id = ? AND status = 'open'", [outcome, answer, ctx.now(), askId]);
        if (n !== 1) return false;
        const t = await mustTask(ctx, tx, ask.taskId);
        const about = { orgId: t.orgId, taskId: t.id, data: { askId, allow, via: "pane" } };
        if (outcome === "canceled") await appendEvent(ctx, tx, { ...about, type: "comment", actor: SYSTEM, body: ask.kind === "permission" ? "agent の pane が閉じたので、許可の依頼を取り消した" : "pane の確認が無くなったので、質問を取り消した" });
        else await appendEvent(ctx, tx, { ...about, type: allow ? "ask_answered" : "rejected", actor: { kind: "human", name: "you" }, body: allow ? "pane で許可した" : "pane で許可しなかった" });
        return true;
      });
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
