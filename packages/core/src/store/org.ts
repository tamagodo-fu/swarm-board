// Org-wide reads and writes that are not about one task: the change counter and the Chief of Staff's conversation.
// The conversation is kept as events with no task (type "org_message"), so it shares the org's event numbers.
import type { Param, Row } from "../db/sql.ts";
import { fail } from "../errors.ts";
import type { Actor, OrgMessage, OrgMessageAuthor, OrgMessageInput, OrgMessageQuery, ShownCard } from "../types.ts";
import { appendEvent, type Ctx, fromJson, YOU } from "./context.ts";

type R = Row & Record<string, any>;

const CHIEF_OF_STAFF: Actor = { kind: "agent", name: "chief-of-staff" };
const actorOf = (a: OrgMessageAuthor): Actor => (a === "you" ? YOU : CHIEF_OF_STAFF);

const toMessage = (r: R): OrgMessage => {
  const data = fromJson<{ refs?: string[]; card?: ShownCard; orgs?: string[] }>(r.data, {});
  return {
    id: r.id,
    orgId: r.org_id,
    seq: Number(r.seq),
    author: r.actor_kind === "human" ? "you" : "chief-of-staff",
    body: r.body,
    refs: data.refs ?? [],
    ...(data.card ? { card: data.card } : {}),
    ...(data.orgs ? { orgs: data.orgs } : {}),
    createdAt: r.created_at,
  };
};

export function orgApi(ctx: Ctx) {
  const { db } = ctx;
  return {
    async findOrg(id: string): Promise<string | null> {
      const tables = ["tasks", "runs", "asks", "events", "effects", "task_relations", "handoffs", "initiative_updates"];
      const r = await db.get<R>(tables.map((t) => `SELECT org_id FROM ${t} WHERE id = ?`).join(" UNION ALL ") + " LIMIT 1", tables.map(() => id));
      return r?.org_id ?? null;
    },

    async latestSeq(orgId: string): Promise<number> {
      const r = await db.get<R>("SELECT event_seq FROM orgs WHERE id = ?", [orgId]);
      return r ? Number(r.event_seq) : fail("not_found", `org ${orgId}`);
    },

    async addOrgMessage(orgId: string, i: OrgMessageInput): Promise<OrgMessage> {
      if (i.author !== "you" && i.author !== "chief-of-staff") fail("validation", "author must be you or chief-of-staff");
      if (!i.body?.trim()) fail("validation", "the message is empty");
      return db.transaction(async (tx) => {
        const refs = i.refs ?? [];
        // A line about several orgs (`orgs`) has its tasks in other ledgers: joinLedgers looked them up.
        for (const ref of i.orgs ? [] : refs) {
          const t = await tx.get<R>("SELECT id FROM tasks WHERE org_id = ? AND identifier = ?", [orgId, ref]);
          if (!t) fail("validation", `no task ${ref} in this org`);
        }
        const id = await appendEvent(ctx, tx, { id: i.id, orgId, taskId: null, type: "org_message", actor: actorOf(i.author), body: i.body, data: { refs, ...(i.card ? { card: i.card } : {}), ...(i.orgs ? { orgs: i.orgs } : {}) } });
        return toMessage((await tx.get<R>("SELECT * FROM events WHERE id = ?", [id]))!);
      });
    },

    async listOrgMessages(orgId: string, o: OrgMessageQuery = {}): Promise<OrgMessage[]> {
      const filters = ["org_id = ?", "type = 'org_message'", "seq > ?"];
      const params: Param[] = [orgId, o.afterSeq ?? 0];
      if (o.beforeSeq !== undefined) {
        filters.push("seq < ?");
        params.push(o.beforeSeq);
      }
      if (o.author !== undefined) {
        filters.push(o.author === "you" ? "actor_kind = 'human'" : "actor_kind <> 'human'");
      }
      const order = o.recentLimit === undefined ? "seq" : "seq DESC LIMIT ?";
      if (o.recentLimit !== undefined) params.push(o.recentLimit);
      const rows = await db.all<R>(`SELECT * FROM events WHERE ${filters.join(" AND ")} ORDER BY ${order}`, params);
      return (o.recentLimit === undefined ? rows : rows.reverse()).map(toMessage);
    },
  };
}
