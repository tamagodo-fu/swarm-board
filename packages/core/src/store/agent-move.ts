// The agent's moves of the task it works on. It goes where the work is on its own; where a move would stand for the
// person's decision (closing the task, taking it out of Draft, undoing what they moved), it quotes their words.
import type { Row, Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import { STATE_NAMES } from "../states.ts";
import type { AgentMoveOptions, RunRef, StateName, Task } from "../types.ts";
import { heldLease } from "./agent.ts";
import { addMs, agentActor, appendEvent, type Ctx, insert, newId, SYSTEM, update } from "./context.ts";
import { takeBack } from "./free-move.ts";
import { afterLine, writeResumeAfter } from "./blockers.ts";
import { checkResumeOn, isDue, resumeLine, today, writeResumeOn } from "./resume-on.ts";
import { mustTask } from "./load.ts";
import { closeOut, revokeGrants, setState } from "./transition.ts";

type R = Row & Record<string, any>;

/** The shortest quote that can name a request ("閉じて"). */
const SAID_MIN = 3;
const squash = (s: string) => s.replace(/\s+/g, "");

/** The events whose body is what the person typed. */
const TYPED = "('comment', 'feedback', 'rejected', 'ask_answered', 'approved_definition')";
/** The runner's first line over words copied from a pane: not the person's. */
const PANE_HEAD = /^pane での発言\n/;

/** Whether the person said this on the task (a comment, an answer, feedback) since its last submission. */
async function personSaid(tx: Sql, taskId: string, said: string): Promise<boolean> {
  const rows = await tx.all<R>(
    `SELECT body, data FROM events WHERE task_id = ? AND actor_kind = 'human' AND type IN ${TYPED}
     AND seq > COALESCE((SELECT MAX(seq) FROM events WHERE task_id = ? AND type = 'submitted'), 0)`,
    [taskId, taskId],
  );
  // A permission answered in the pane's dialog carries a line swarm-board wrote.
  return rows.some((r) => {
    const data = JSON.parse(String(r.data)) as { via?: string; option?: number; comment?: string };
    if (data.via === "pane") return false;
    const body = String(r.body).replace(PANE_HEAD, "");
    // A picked option's label is the agent's text: it counts whole, or by what the person added to it.
    if (data.option !== undefined && data.option !== null) return squash(body) === squash(said) || squash(data.comment ?? "").includes(squash(said));
    return squash(body).includes(squash(said));
  });
}

/** What the person did to a task: a move or decision, taking one back, or adding or taking off a predecessor. */
const ACTED = "(undoable = 1 OR type IN ('undo', 'relation_added', 'relation_removed'))";

/**
 * The words must be no older than the last thing the person did to the task, so words said before it cannot undo what
 * they did. For a task the agent does not work on, and for a predecessor the agent did not add.
 */
export async function saidSinceTheirMove(tx: Sql, taskId: string, said: string): Promise<boolean> {
  const rows = await tx.all<R>(
    `SELECT body FROM events WHERE task_id = ? AND actor_kind = 'human' AND type IN ${TYPED}
     AND seq >= COALESCE((SELECT MAX(seq) FROM events WHERE task_id = ? AND actor_kind = 'human' AND ${ACTED}), 0)`,
    [taskId, taskId],
  );
  return rows.some((r) => squash(String(r.body).replace(PANE_HEAD, "")).includes(squash(said)));
}

/** Whether the person moved or decided the task (or undid that) after the agent last let go of it. */
async function personActedSince(tx: Sql, taskId: string, agent: string): Promise<boolean> {
  const row = await tx.get<R>(
    `SELECT id FROM events WHERE task_id = ? AND actor_kind = 'human' AND ${ACTED}
     AND seq > COALESCE((SELECT MAX(seq) FROM events WHERE task_id = ? AND actor_kind = 'agent' AND actor_name = ?
       AND type IN ('submitted', 'state_changed', 'archived', 'restored', 'lease_released')), 0)`,
    [taskId, taskId, agent],
  );
  return !!row;
}

/** The quote when the person did say it on the task, "" when none was passed; refuses any other. */
export async function checkSaid(tx: Sql, t: Task, quoted: string | undefined): Promise<string> {
  const said = quoted?.trim() ?? "";
  if (!said) return "";
  if (squash(said).length < SAID_MIN) fail("validation", `quote at least ${SAID_MIN} characters of what the person said`);
  if (!(await personSaid(tx, t.id, said))) {
    fail("validation", `the person did not say "${said}" on ${t.identifier} since its last submission (words typed in the pane reach the task within a few seconds)`);
  }
  return said;
}

/**
 * The run the caller is, when it may still move the task: it holds the lease, or nobody does and it let the task go
 * itself (its own move, submit or release) as the task's latest run.
 */
export async function callersRun(tx: Sql, t: Task, agent: string, from: RunRef, said: boolean) {
  if (t.lease) return { id: heldLease(t, t.lease, agent, from).runId, holds: true };
  const run = [...t.runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt)).at(-1);
  const mine = !!run && run.agent === agent && (run.id === from.runId || (!!run.herdrPane && run.herdrPane === from.pane));
  if (!run || !mine) return fail("lease_not_held", `${agent} does not work on ${t.identifier}`);
  const last = await tx.get<R>("SELECT release_reason FROM leases WHERE run_id = ? ORDER BY acquired_at DESC", [run.id]);
  const letGo = ["moved", "submitted", "released"].includes(String(last?.release_reason)) && !(await personActedSince(tx, t.id, agent));
  if (!letGo && !said) fail("lease_not_held", `${t.identifier} was taken from this run: moving it again needs the person's words (said)`);
  return { id: run.id, holds: false };
}

/** Why the move is the person's to decide, or null. */
function theirs(from: StateName, to: StateName): string | null {
  if (to === "Done") return "closing a task (Done)";
  if (from === "Done" || from === "Canceled") return "reopening a closed task";
  if (from === "Triage") return "taking a task out of Draft (it approves the definition)";
  return null;
}

export function agentMoveApi(ctx: Ctx) {
  return {
    async agentMove(taskId: string, to: StateName, o: AgentMoveOptions): Promise<Task> {
      return ctx.db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        const from = t.state.name;
        const reason = o.reason?.trim() ?? "";
        if (!STATE_NAMES.includes(to)) fail("validation", `unknown state ${String(to)}`);
        if (!reason) fail("validation", "say why you move it (reason)");
        const said = await checkSaid(tx, t, o.said);
        checkResumeOn(ctx, to, o.resumeOn);
        if (o.resumeAfter !== undefined && to !== "Backlog") fail("validation", "waiting for a predecessor goes with On Hold only");
        const waits = o.resumeOn !== undefined || o.resumeAfter !== undefined;
        // The one thing an agent may do to a task it never held: the day of an On Hold one nobody holds, on the person's words.
        const onlyDay = from === "Backlog" && to === "Backlog" && waits && !t.lease && !!said;
        // Archiving is the one move any agent may make, on a task nobody holds: without the person's words, unless the
        // org keeps its unassigned tasks (the person's own) for them.
        const archivesFree = to === "Canceled" && from !== "Done" && !t.lease;
        const orgKey = t.identifier.slice(0, t.identifier.lastIndexOf("-"));
        if (archivesFree && !t.delegate && ctx.opts.unassignedArchiveNeedsWords(orgKey) && !(said && (await saidSinceTheirMove(tx, t.id, said)))) {
          fail("validation", `${t.identifier} is assigned to no one: archiving it is the person's to decide: pass their words (said), said since they last moved it`);
        }
        const run = onlyDay || archivesFree ? null : await callersRun(tx, t, o.agent, o.run ?? {}, !!said);
        if (onlyDay) {
          if (!(await saidSinceTheirMove(tx, t.id, said))) fail("validation", `the person said "${said}" before they last moved ${t.identifier} or its day`);
          // Today would start it at once: that is a move, which stays the person's.
          if (o.resumeOn && o.resumeOn <= today(ctx)) fail("validation", `the day must be after today: ${o.resumeOn}`);
        }
        const actor = agentActor(o.agent);
        if (to === from) {
          // Already On Hold: only what it waits for changes.
          const lines: string[] = [];
          if (o.resumeOn !== undefined && (await writeResumeOn(ctx, tx, t, o.resumeOn))) lines.push(resumeLine(o.resumeOn));
          if (o.resumeAfter !== undefined && (await writeResumeAfter(ctx, tx, t, o.resumeAfter, actor))) lines.push(afterLine(o.resumeAfter !== null));
          if (!lines.length) return t;
          // A wait that is already over would start it at once (a finished predecessor, a day that has come): the person's.
          if (onlyDay && isDue(ctx, await mustTask(ctx, tx, t.id))) fail("validation", `${t.identifier} would go back to Todo at once: that move is the person's`);
          const data = { ...(o.resumeOn !== undefined ? { resumeOn: o.resumeOn } : {}), ...(run ? { runId: run.id } : {}), ...(said ? { said } : {}) };
          await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "updated", actor, body: [reason, ...lines].join("\n"), data });
          return mustTask(ctx, tx, t.id);
        }
        if (!run && !archivesFree) return fail("lease_not_held", `${o.agent} does not work on ${t.identifier}`);
        if (t.landing) fail("invalid_transition", `${t.identifier} is approved and sending: the person moves it`);
        const why = to === "Canceled" && from !== "Done" ? null : theirs(from, to);
        if (why && !said) fail("validation", `${why} is the person's to decide: pass their words (said)`);

        // Moving takes back the permission to send.
        await revokeGrants(ctx, tx, t.id, undefined, "output");
        const unsent = to === "Done" ? t.output?.send : undefined;
        if (to === "In Progress") {
          if (!run) return fail("lease_not_held", `${o.agent} does not work on ${t.identifier}`);
          if (!run.holds) await holdAgain(ctx, tx, t, run.id, o.agent);
          await setState(ctx, tx, t, to);
        } else {
          await takeBack(ctx, tx, t, undefined, "moved");
          const freed: Task = { ...t, lease: null, asks: [] };
          if (to === "Done") await closeOut(ctx, tx, freed);
          await setState(ctx, tx, freed, to);
        }
        if (o.resumeOn) await writeResumeOn(ctx, tx, t, o.resumeOn);
        if (o.resumeAfter) await writeResumeAfter(ctx, tx, t, o.resumeAfter, actor);
        const type = to === "Canceled" ? "archived" : from === "Canceled" ? "restored" : "state_changed";
        await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type, actor, body: [reason, o.resumeOn ? resumeLine(o.resumeOn) : "", o.resumeAfter ? afterLine(true) : ""].filter(Boolean).join("\n"), data: { from, to, ...(run ? { runId: run.id } : {}), ...(said ? { said } : {}), ...(o.resumeOn ? { resumeOn: o.resumeOn } : {}) } });
        if (unsent) await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "comment", actor: SYSTEM, body: `Done にしました。送っていません:\n${unsent}` });
        return mustTask(ctx, tx, t.id);
      });
    },
  };
}

/** The same run takes the task up again, so its pane and its `sb` calls stay the task's. */
async function holdAgain(ctx: Ctx, tx: Sql, t: Task, runId: string, agent: string): Promise<void> {
  const now = ctx.now();
  await update(tx, "runs", runId, { status: "running", ended_at: null });
  await insert(tx, "leases", {
    id: newId(),
    org_id: t.orgId,
    task_id: t.id,
    run_id: runId,
    agent,
    acquired_at: now,
    expires_at: addMs(now, ctx.opts.leaseTtlMs),
    released_at: null,
    release_reason: null,
  });
}
