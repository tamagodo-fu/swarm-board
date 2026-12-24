// The human operations: go / reject / archive, board moves, snooze. All are undoable.
import type { Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import { contentHash, shownHash } from "../hash.ts";
import { HUMAN_MOVES, STATE_NAMES } from "../states.ts";
import { FIXED_DEFINITION_LABELS } from "../types.ts";
import type { ActOptions, Actor, Ask, EventType, HumanAction, StateName, Task } from "../types.ts";
import { addMs, appendEvent, type Ctx, insert, newId, newTracker, SYSTEM, type Tracker, toJson, update, updateTaskRow, YOU } from "./context.ts";
import { mustTask } from "./load.ts";
import { checkReadyForTodo } from "./rules.ts";
import { moveFreely } from "./free-move.ts";
import { afterLine, writeResumeAfter } from "./blockers.ts";
import { checkResumeOn, resumeLine, writeResumeOn } from "./resume-on.ts";
import { cancelLanding, closeOut, revokeGrants, setState } from "./transition.ts";

export interface Outcome {
  type: EventType;
  body?: string;
  data?: Record<string, unknown>;
}
/** Null: nothing to change, so nothing is logged. */
type Step = (tx: Sql, t: Task, tr: Tracker) => Promise<Outcome | null>;

/** Runs a human action in one transaction and logs it with what it changed. Only the human's own actions are undoable, unless asked. */
async function humanAction(ctx: Ctx, taskId: string, actor: Actor, step: Step, undoable = actor.kind === "human"): Promise<Task> {
  return ctx.db.transaction(async (tx) => {
    const t = await mustTask(ctx, tx, taskId);
    const tr = newTracker();
    const out = await step(tx, t, tr);
    if (!out) return t;
    let after = await mustTask(ctx, tx, t.id);
    // Acting on a put-off task takes it off the end; in the tracker, so undo puts it back there.
    if (actor.kind === "human" && after.putOffAt && out.type !== "snoozed") {
      await updateTaskRow(ctx, tx, after, { put_off_at: null }, tr);
      after = await mustTask(ctx, tx, t.id);
    }
    await appendEvent(ctx, tx, {
      orgId: t.orgId,
      taskId: t.id,
      type: out.type,
      actor,
      body: out.body ?? "",
      data: { ...out.data, undo: { created: tr.created, before: tr.before, taskVersion: after.version } },
      undoable,
    });
    return after;
  });
}

const comment = (o: ActOptions) => (o.comment ?? "").trim();

function openAsk(t: Task, askId?: string): Ask | undefined {
  const open = t.asks.filter((a) => a.status === "open");
  if (!askId) return open[0];
  return open.find((a) => a.id === askId) ?? fail("not_found", `open ask ${askId} on ${t.identifier}`);
}

export async function approveDefinition(ctx: Ctx, tx: Sql, t: Task, tr: Tracker, c: string, actor: Actor): Promise<Outcome> {
  if (actor.kind !== "human") checkReadyForTodo(t);
  await setState(ctx, tx, t, "Todo", tr);
  return { type: "approved_definition", body: c, data: { from: t.state.name } };
}

/** Approve the output: grant for its content; outside effects wait the undo window, then land. */
/** `send`: the person's choice for an output with a send still to do; without it, the org's setting. */
export async function approveOutput(ctx: Ctx, tx: Sql, t: Task, tr: Tracker, actor: Actor, send?: boolean): Promise<Outcome> {
  if (t.landing) fail("invalid_transition", `${t.identifier} is already approved and sending`);
  if (send && !t.output?.send) fail("validation", `${t.identifier} has nothing to send`);
  const now = ctx.now();
  const toSend = t.output?.send;
  // Only the person's approval sends.
  const sending = !!toSend && actor.kind === "human" && (send ?? t.sendsOnApproval ?? true);
  // An approval that does not send leaves no permission behind.
  if (t.output && (!toSend || sending || ctx.opts.effectExecutor)) {
    await insert(
      tx,
      "grants",
      {
        id: newId(),
        org_id: t.orgId,
        task_id: t.id,
        scope: "output",
        content_hash: contentHash(t.output),
        source_ask_id: null,
        expires_at: addMs(now, ctx.opts.grantTtlMs),
        created_at: now,
        revoked_at: null,
      },
      tr,
    );
  }
  // The task goes back to an agent, under the output grant above, to do it.
  if (sending) {
    await setState(ctx, tx, t, "In Progress", tr);
    return { type: "approved_output", data: { send: toSend } };
  }
  // Approved without sending: the draft stays on the Done task for the person to send.
  const selfSend = toSend && actor.kind === "human" ? { selfSend: toSend } : {};
  if (selfSend.selfSend) {
    const to = t.output!.to ? `(送り先: ${t.output!.to})` : "";
    await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "comment", actor: SYSTEM, body: `承認しました。送っていません。自分で送ってください${to}:\n${toSend}` });
  }
  if (!ctx.opts.effectExecutor) {
    // Nothing would ever run them: close them with the approval, and say that nothing was sent.
    const unsent = t.effects.filter((e) => e.status === "proposed" || e.status === "approved" || e.status === "executing");
    for (const e of unsent) await update(tx, "effects", e.id, { status: "canceled" }, tr);
    await setState(ctx, tx, t, "Done", tr);
    if (unsent.length) {
      // A system line, not the approval's body: that is read back as the person's own words.
      const body = `swarm-board は外へ送信していません: ${unsent.map((e) => `${e.kind} → ${e.target}`).join(", ")}`;
      await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "comment", actor: SYSTEM, body });
    }
    return { type: "approved_output", data: { effects: [], unsent: unsent.map((e) => e.id), landing: false, ...selfSend } };
  }
  const effects = t.effects.filter((e) => e.status === "proposed");
  const notBefore = addMs(now, ctx.opts.landingDelayMs);
  for (const e of effects) await update(tx, "effects", e.id, { status: "approved", approved_at: now, not_before: notBefore }, tr);
  if (effects.length === 0) await setState(ctx, tx, t, "Done", tr);
  else await updateTaskRow(ctx, tx, t, {}, tr); // stays In Review while landing
  return { type: "approved_output", data: { effects: effects.map((e) => e.id), landing: effects.length > 0, ...selfSend } };
}

export async function sendBack(ctx: Ctx, tx: Sql, t: Task, tr: Tracker, type: EventType, c: string): Promise<Outcome> {
  if (t.landing) await cancelLanding(ctx, tx, t, tr);
  await setState(ctx, tx, t, "In Progress", tr);
  return { type, body: c };
}

export async function archive(ctx: Ctx, tx: Sql, t: Task, tr: Tracker, c: string): Promise<Outcome> {
  if (t.state.name === "Canceled") fail("invalid_transition", `${t.identifier} is already archived`);
  await setState(ctx, tx, t, "Canceled", tr);
  return { type: "archived", body: c, data: { from: t.state.name } };
}

/** The human says it is already finished (e.g. done outside the board). */
async function markDone(ctx: Ctx, tx: Sql, t: Task, tr: Tracker, c: string, actor: Actor, send?: boolean): Promise<Outcome> {
  if (t.state.name === "Done" || t.state.name === "Canceled") fail("invalid_transition", `${t.identifier} is already ${t.state.name}`);
  // 完了 on a review with a send still to do approves it.
  if (t.state.name === "In Review" && !t.landing && t.output?.send && actor.kind === "human") {
    return { ...(await approveOutput(ctx, tx, t, tr, actor, send)), body: c };
  }
  await closeOut(ctx, tx, t, tr);
  await setState(ctx, tx, t, "Done", tr);
  return { type: "completed_by_human", body: c, data: { from: t.state.name } };
}

async function answerAsk(ctx: Ctx, tx: Sql, t: Task, tr: Tracker, ask: Ask, action: "go" | "reject", o: ActOptions): Promise<Outcome> {
  const c = comment(o);
  const now = ctx.now();
  if (action === "reject") {
    // "No" while an approved send is on its way takes the permission to send back too.
    if (t.sendPermitted) await revokeGrants(ctx, tx, t.id, tr, "output");
    const status = ask.kind === "permission" ? "denied" : "rejected";
    await update(tx, "asks", ask.id, { status, answer: toJson({ allow: false, comment: c || undefined }), answered_at: now }, tr);
    return { type: "rejected", body: c, data: { askId: ask.id } };
  }
  if (ask.kind === "permission") {
    await update(tx, "asks", ask.id, { status: "allowed", answer: toJson({ allow: true, comment: c || undefined }), answered_at: now }, tr);
    await insert(
      tx,
      "grants",
      {
        id: newId(),
        org_id: t.orgId,
        task_id: t.id,
        scope: "permission",
        content_hash: contentHash(ask.payload),
        source_ask_id: ask.id,
        expires_at: addMs(now, ctx.opts.grantTtlMs),
        created_at: now,
        revoked_at: null,
      },
      tr,
    );
    return { type: "ask_answered", body: c, data: { askId: ask.id, allow: true } };
  }
  const options = (ask.payload.options as Array<{ label: string }> | undefined) ?? [];
  let text = c;
  if (o.option !== undefined) {
    const picked = options[o.option] ?? fail("validation", `option ${o.option} does not exist`);
    text = picked.label;
  }
  if (!text) fail("validation", "pick an option or answer with a comment");
  const answer = { option: o.option, text, comment: o.option !== undefined && c ? c : undefined };
  await update(tx, "asks", ask.id, { status: "answered", answer: toJson(answer), answered_at: now }, tr);
  // Words of their own may say "not yet": only picking an option leaves an approved send standing.
  if (t.sendPermitted && c) await revokeGrants(ctx, tx, t.id, tr, "output");
  return { type: "ask_answered", body: text, data: { askId: ask.id, ...answer } };
}

export function humanApi(ctx: Ctx) {
  return {
    /** go / reject / archive on the current decision: open ask > In Review > Triage (mock `act`). */
    act(taskId: string, action: HumanAction, o: ActOptions = {}): Promise<Task> {
      return humanAction(ctx, taskId, o.actor ?? YOU, async (tx, t, tr) => {
        const c = comment(o);
        if (o.expectedHash !== undefined) {
          const shown = t.state.name === "In Progress" ? t.asks.find((a) => a.status === "open" && (!o.askId || a.id === o.askId)) : undefined;
          if (shownHash(t, shown ?? null) !== o.expectedHash) fail("conflict", `${t.identifier} changed since it was shown`);
        }
        if (action === "archive") return archive(ctx, tx, t, tr, c);
        if (action === "done") return markDone(ctx, tx, t, tr, c, o.actor ?? YOU, o.send);
        // asks are answered only while the agent is working on the task
        const ask = t.state.name === "In Progress" ? openAsk(t, o.askId) : undefined;
        if (ask) return answerAsk(ctx, tx, t, tr, ask, action, o);
        if (t.state.name === "In Review") {
          if (action === "reject") return sendBack(ctx, tx, t, tr, "rejected", c);
          return c ? sendBack(ctx, tx, t, tr, "feedback", c) : approveOutput(ctx, tx, t, tr, o.actor ?? YOU, o.send);
        }
        if (t.state.name === "Triage") {
          const actor = o.actor ?? YOU;
          // A comment on a go is a question or a correction: the definition is redrafted with it, not started.
          // A fixed definition has nobody to redraft it: go approves it with the comment, reject discards it.
          const fixed = t.labels.some((l) => FIXED_DEFINITION_LABELS.includes(l));
          if (action === "go" && !(c && actor.kind === "human" && !fixed)) return approveDefinition(ctx, tx, t, tr, c, actor);
          if (fixed) return archive(ctx, tx, t, tr, c);
          await updateTaskRow(ctx, tx, t, { drafting: 1 }, tr);
          return { type: action === "go" ? "feedback" : "rejected", body: c };
        }
        return fail("invalid_transition", `${t.identifier} (${t.state.name}) has nothing waiting on you`);
      }, o.undoable || (o.actor ?? YOU).kind === "human");
    },

    /** Board drag (mock `move`). The human goes anywhere (free-move.ts); others follow HUMAN_MOVES. */
    move(taskId: string, to: StateName, o: { comment?: string; actor?: Actor; send?: boolean; resumeOn?: string | null; resumeAfter?: string[] | null } = {}): Promise<Task> {
      const actor = o.actor ?? YOU;
      return humanAction(ctx, taskId, actor, async (tx, t, tr) => {
        const from = t.state.name;
        const c = (o.comment ?? "").trim();
        if (!STATE_NAMES.includes(to)) fail("validation", `unknown state ${String(to)}`);
        checkResumeOn(ctx, to, o.resumeOn);
        if (o.resumeAfter !== undefined && to !== "Backlog") fail("validation", "waiting for a predecessor goes with On Hold only");
        if (actor.kind === "human") {
          // Already On Hold: only what it waits for changes.
          if (to === "Backlog" && from === "Backlog") {
            const lines: string[] = [];
            if (o.resumeOn !== undefined && (await writeResumeOn(ctx, tx, t, o.resumeOn, tr))) lines.push(resumeLine(o.resumeOn));
            if (o.resumeAfter !== undefined && (await writeResumeAfter(ctx, tx, t, o.resumeAfter, actor, tr))) lines.push(afterLine(o.resumeAfter !== null));
            if (!lines.length) return null;
            return { type: "updated", body: [c, ...lines].filter(Boolean).join("\n"), data: o.resumeOn !== undefined ? { resumeOn: o.resumeOn } : {} };
          }
          const out = await moveFreely(ctx, tx, t, tr, to, c, actor, o.send);
          if (!out || (!o.resumeOn && !o.resumeAfter)) return out;
          const lines: string[] = [];
          if (o.resumeOn && (await writeResumeOn(ctx, tx, t, o.resumeOn, tr))) lines.push(resumeLine(o.resumeOn));
          if (o.resumeAfter && (await writeResumeAfter(ctx, tx, t, o.resumeAfter, actor, tr))) lines.push(afterLine(true));
          return { ...out, body: [out.body, ...lines].filter(Boolean).join("\n"), data: { ...out.data, ...(o.resumeOn ? { resumeOn: o.resumeOn } : {}) } };
        }
        if (o.resumeOn !== undefined || o.resumeAfter !== undefined) fail("validation", "an agent sets the day with its own move (sb tasks state … --until / --after)");
        if (!HUMAN_MOVES[from].includes(to)) fail("invalid_transition", `${actor.name} cannot move ${t.identifier} from ${from} to ${to}`);
        if (to === "Canceled") return archive(ctx, tx, t, tr, c);
        if (to === "Todo" && from === "Triage") return approveDefinition(ctx, tx, t, tr, c, actor);
        if (from === "In Review" && to === "Done") return approveOutput(ctx, tx, t, tr, actor, o.send);
        if (from === "In Review" && to === "In Progress") {
          if (!c) fail("validation", "write a comment to send it back for changes");
          return sendBack(ctx, tx, t, tr, "feedback", c);
        }
        if (to === "Todo") checkReadyForTodo(t);
        await setState(ctx, tx, t, to, tr);
        return { type: from === "Canceled" ? "restored" : "state_changed", body: c, data: { from, to } };
      });
    },

    /** 止める: take the task back from its agent to Todo. Open asks are canceled. */
    stop(taskId: string, o: { comment?: string; actor?: Actor } = {}): Promise<Task> {
      return humanAction(ctx, taskId, o.actor ?? YOU, async (tx, t, tr) => {
        const l = t.lease ?? fail("invalid_transition", `${t.identifier} has no agent working on it`);
        const now = ctx.now();
        await update(tx, "leases", l.id, { released_at: now, release_reason: "stopped" }, tr);
        await update(tx, "runs", l.runId, { status: "ended", ended_at: now }, tr);
        for (const a of t.asks.filter((x) => x.status === "open")) await update(tx, "asks", a.id, { status: "canceled", answered_at: now }, tr);
        await revokeGrants(ctx, tx, t.id, tr, "output");
        await setState(ctx, tx, t, "Todo", tr);
        return { type: "stopped", body: (o.comment ?? "").trim(), data: { agent: l.agent, runId: l.runId } };
      });
    },

    snooze(taskId: string, actor: Actor = YOU): Promise<Task> {
      return humanAction(ctx, taskId, actor, async (tx, t, tr) => {
        // Putting a task off says it matters less than the rest: drop it to Low, and a Triage task put off
        // a second time leaves the Inbox for Backlog (the person can pull it back from the board).
        const before = await tx.get<{ n: number }>(`SELECT COUNT(*) AS n FROM events WHERE task_id = ? AND type = 'snoozed'`, [t.id]);
        await updateTaskRow(ctx, tx, t, { put_off_at: ctx.now(), priority: 4 }, tr);
        const toBacklog = (before?.n ?? 0) > 0 && t.state.name === "Triage";
        if (toBacklog) await setState(ctx, tx, await mustTask(ctx, tx, t.id), "Backlog", tr);
        return { type: "snoozed", data: { priorityFrom: t.priority, toBacklog } };
      });
    },

    unsnooze(taskId: string, actor: Actor = YOU): Promise<Task> {
      return humanAction(ctx, taskId, actor, async (tx, t, tr) => {
        await updateTaskRow(ctx, tx, t, { put_off_at: null }, tr);
        return { type: "unsnoozed" };
      });
    },
  };
}
