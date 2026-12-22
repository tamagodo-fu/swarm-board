// The conversation with the Chief of Staff as the person reads it: one, over every org. Under it lie the lines kept for
// all orgs together, and each org's own (what was said in its Slack DM, what its runner reported), which stay in that
// org's ledger.
import { ALL_ORGS, type Org, type OrgMessage, type Store } from "./types.ts";

/** Oldest first. For ALL each line names its orgs, and `seq` is its place by time (a ledger counts only its own). */
export async function conversationOf(store: Store, org: Org, o: { recentLimit?: number } = {}): Promise<OrgMessage[]> {
  if (org.key !== ALL_ORGS) return store.listOrgMessages(org.id, o);
  const own = (await store.listOrgs()).map(async (x) => (await store.listOrgMessages(x.id, o)).map((m) => ({ ...m, orgs: [x.key] })));
  const lines = (await Promise.all([store.listOrgMessages(org.id, o), ...own])).flat();
  // A stable sort: lines of one ledger written in the same instant keep their order.
  lines.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let last = 0;
  const placed = lines.map((m) => ({ ...m, seq: (last = Math.max(last + 1, Date.parse(m.createdAt) * 1000)) }));
  return o.recentLimit === undefined ? placed : placed.slice(-o.recentLimit || placed.length);
}

/** The lines of the conversation over all orgs to keep, by their ids: a line of the person's and the answers after it go
 * together, and `keep` is given every org any of them names. */
export function keptLines(lines: OrgMessage[], keep: (orgs: Set<string>) => boolean): string[] {
  const turns: OrgMessage[][] = [];
  for (const m of lines) {
    if (m.author === "you" || !turns.length) turns.push([]);
    turns.at(-1)!.push(m);
  }
  return turns.filter((t) => keep(new Set(t.flatMap((m) => m.orgs ?? [])))).flat().map((m) => m.id);
}
