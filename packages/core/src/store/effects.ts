// Grants (content-hash checks) and the executor side of effects.
import type { Row, Sql } from "../db/sql.ts";
import { fail } from "../errors.ts";
import { contentHash } from "../hash.ts";
import type { Effect, GrantCheck } from "../types.ts";
import { agentActor, appendEvent, type Ctx, SYSTEM, toJson, update } from "./context.ts";
import { mustTask } from "./load.ts";
import { toEffect, toGrant } from "./rows.ts";
import { setState } from "./transition.ts";

type R = Row & Record<string, any>;

export function effectApi(ctx: Ctx) {
  const { db } = ctx;

  async function mustEffect(tx: Sql, id: string): Promise<Effect> {
    const r = await tx.get<R>("SELECT * FROM effects WHERE id = ?", [id]);
    return r ? toEffect(r) : fail("not_found", `effect ${id}`);
  }

  async function grantCheck(tx: Sql, taskId: string, scope: string, content: unknown): Promise<GrantCheck> {
    const t = await mustTask(ctx, tx, taskId);
    const grants = (await tx.all<R>("SELECT * FROM grants WHERE task_id = ? AND scope = ? ORDER BY created_at DESC", [t.id, scope])).map(toGrant);
    const hash = contentHash(content);
    const now = ctx.now();
    const same = grants.filter((g) => g.contentHash === hash);
    const valid = same.find((g) => !g.revokedAt && g.expiresAt > now);
    if (valid) return { ok: true, grant: valid };
    if (same.some((g) => !g.revokedAt)) return { ok: false, reason: "expired" };
    if (same.length) return { ok: false, reason: "revoked" };
    if (grants.length) return { ok: false, reason: "content_changed" };
    return { ok: false, reason: "no_grant" };
  }

  return {
    async checkGrant(taskId: string, scope: string, content: unknown): Promise<GrantCheck> {
      return db.transaction((tx) => grantCheck(tx, taskId, scope, content));
    },
    async usePermission(taskId: string, content: unknown, use: { agent: string; askId?: string; runId?: string | null }): Promise<GrantCheck> {
      return db.transaction(async (tx) => {
        const check = await grantCheck(tx, taskId, "permission", content);
        if (!check.ok) return check;
        const t = await mustTask(ctx, tx, taskId);
        const data = { grantId: check.grant.id, ...(use.askId ? { askId: use.askId } : {}), ...(use.runId ? { runId: use.runId } : {}) };
        await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "permission_used", actor: agentActor(use.agent), data });
        return check;
      });
    },
    async useSendPermission(taskId: string, use: { agent: string; runId?: string | null }): Promise<boolean> {
      return db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        if (!t.sendPermitted) return false;
        const check = await grantCheck(tx, taskId, "output", t.output);
        if (!check.ok) return false;
        const used = await tx.all<R>("SELECT data FROM events WHERE task_id = ? AND type = 'permission_used'", [t.id]);
        if (used.some((e) => JSON.parse(e.data).grantId === check.grant.id)) return false;
        const data = { grantId: check.grant.id, ...(use.runId ? { runId: use.runId } : {}) };
        await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "permission_used", actor: agentActor(use.agent), data });
        return true;
      });
    },
    async listGrants(taskId: string) {
      const t = await db.transaction((tx) => mustTask(ctx, tx, taskId));
      return (await db.all<R>("SELECT * FROM grants WHERE task_id = ? ORDER BY created_at, id", [t.id])).map(toGrant);
    },

    async dueEffects(orgId: string): Promise<Effect[]> {
      const rows = await db.all<R>(
        "SELECT * FROM effects WHERE org_id = ? AND status = 'approved' AND not_before <= ? ORDER BY not_before, created_at, id",
        [orgId, ctx.now()],
      );
      return rows.map(toEffect);
    },
    async beginEffect(effectId: string): Promise<boolean> {
      const n = await db.run("UPDATE effects SET status = 'executing' WHERE id = ? AND status = 'approved' AND not_before <= ?", [
        effectId,
        ctx.now(),
      ]);
      return n === 1;
    },
    async completeEffect(effectId: string, result: Record<string, unknown> = {}): Promise<Effect> {
      return db.transaction(async (tx) => {
        const e = await mustEffect(tx, effectId);
        if (e.status !== "executing") fail("invalid_transition", `effect ${effectId} is ${e.status}; call beginEffect first`);
        await update(tx, "effects", e.id, { status: "executed", executed_at: ctx.now(), result: toJson(result) });
        const t = await mustTask(ctx, tx, e.taskId);
        await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "effect_executed", actor: SYSTEM, body: `${e.kind} → ${e.target}`, data: { effectId: e.id, result } });
        if (t.state.name === "In Review" && !t.landing && t.effects.every((x) => x.status !== "failed")) await setState(ctx, tx, t, "Done");
        return toEffect((await tx.get<R>("SELECT * FROM effects WHERE id = ?", [e.id]))!);
      });
    },
    async failEffect(effectId: string, error: string): Promise<Effect> {
      return db.transaction(async (tx) => {
        const e = await mustEffect(tx, effectId);
        if (e.status !== "executing" && e.status !== "approved") fail("invalid_transition", `effect ${effectId} is ${e.status}`);
        await update(tx, "effects", e.id, { status: "failed", error });
        await appendEvent(ctx, tx, { orgId: e.orgId, taskId: e.taskId, type: "effect_failed", actor: SYSTEM, body: error, data: { effectId: e.id } });
        return toEffect((await tx.get<R>("SELECT * FROM effects WHERE id = ?", [e.id]))!);
      });
    },
  };
}
