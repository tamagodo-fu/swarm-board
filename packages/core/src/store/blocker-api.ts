// Adding and taking off a predecessor, by the person or by the agent that works on the waiting task.
import type { Row } from "../db/sql.ts";
import { fail } from "../errors.ts";
import type { BlockBy, Task } from "../types.ts";
import { callersRun, checkSaid, saidSinceTheirMove } from "./agent-move.ts";
import { addBlocker, dropMetWait } from "./blockers.ts";
import { agentActor, appendEvent, type Ctx, YOU } from "./context.ts";
import { mustTask } from "./load.ts";

type R = Row & Record<string, any>;

export function blockerApi(ctx: Ctx) {
  return {
    async block(taskId: string, predecessorId: string, by: BlockBy = {}): Promise<Task> {
      return ctx.db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        const a = by.agent;
        if (a) await callersRun(tx, t, a.name, a.run ?? {}, !!(await checkSaid(tx, t, a.said)));
        await addBlocker(ctx, tx, t, await mustTask(ctx, tx, predecessorId), a ? agentActor(a.name) : (by.actor ?? YOU));
        return mustTask(ctx, tx, t.id);
      });
    },

    async unblock(taskId: string, predecessorId: string, by: BlockBy = {}): Promise<Task> {
      return ctx.db.transaction(async (tx) => {
        const t = await mustTask(ctx, tx, taskId);
        const pred = await mustTask(ctx, tx, predecessorId);
        const edge = t.relations.find((r) => r.type === "blocks" && r.direction === "incoming" && r.taskId === pred.id);
        if (!edge) return fail("not_found", `${t.identifier} does not wait for ${pred.identifier}`);
        const a = by.agent;
        if (a) {
          const said = await checkSaid(tx, t, a.said);
          await callersRun(tx, t, a.name, a.run ?? {}, !!said);
          const added = await tx.all<R>("SELECT actor_kind, actor_name, data FROM events WHERE org_id = ? AND type = 'relation_added'", [t.orgId]);
          const mine = added.some((e) => e.actor_kind === "agent" && e.actor_name === a.name && JSON.parse(String(e.data)).relationId === edge.id);
          if (!mine && !(said && (await saidSinceTheirMove(tx, t.id, said)))) {
            fail("validation", `${a.name} did not add ${pred.identifier}: taking it off needs words the person said after adding it (said)`);
          }
        }
        await tx.run("DELETE FROM task_relations WHERE id = ?", [edge.id]);
        const actor = a ? agentActor(a.name) : (by.actor ?? YOU);
        const body = `先行を外した: ${pred.identifier}`;
        await appendEvent(ctx, tx, { orgId: t.orgId, taskId: t.id, type: "relation_removed", actor, body, data: { relationId: edge.id, type: "blocks", to: t.id } });
        await dropMetWait(ctx, tx, t.id);
        return mustTask(ctx, tx, t.id);
      });
    },
  };
}
