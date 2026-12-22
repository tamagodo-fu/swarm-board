// The Chief of Staff over every org (ALL): there is one on a board with two orgs or more. It reads all of them and
// talks in one conversation; each thing it writes for the person goes into the ledger of the org it is about.
import { ALL_ORGS, type Org, type OrgMessage, type Store, type Task } from "@swarm-board/core";
import { SLACK_PREFIX, readsSlack } from "./chief-of-staff-slack.ts";
import type { Env } from "./exec.ts";

/** The orgs a Chief of Staff looks after: every one of them, or its own. */
export const orgsOf = async (store: Store, org: Org): Promise<Org[]> => (org.key === ALL_ORGS ? store.listOrgs() : [org]);

export const isOf = (org: Org, task: Task): boolean => org.key === ALL_ORGS || task.orgId === org.id;

/** How far each org's own lines were read, by org key. */
export type SeenIn = Record<string, number>;

/** `own` (lines of the conversation over every org) with what each org's own ledger holds of it (its Slack DM, what its
 * runner reported) after `seen`: the last `limit` of them, by time. For one org: `own` as it is. */
export async function withOrgLines(store: Store, org: Org, own: OrgMessage[], limit: number, seen?: SeenIn): Promise<{ lines: OrgMessage[]; seen?: SeenIn }> {
  if (org.key !== ALL_ORGS) return { lines: own };
  const parts = await Promise.all(
    (await store.listOrgs()).map(async (o) => ({ key: o.key, lines: await store.listOrgMessages(o.id, { afterSeq: seen?.[o.key], recentLimit: limit }) })),
  );
  const lines = [...own, ...parts.flatMap((p) => p.lines.map((m) => ({ ...m, body: `[${p.key}] ${m.body}` })))];
  return {
    lines: lines.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-limit),
    seen: { ...seen, ...Object.fromEntries(parts.map((p) => [p.key, p.lines.at(-1)?.seq ?? seen?.[p.key] ?? 0])) },
  };
}

/** What the one Chief of Staff is told beside the rules ("" for the Chief of Staff of one org). */
export function allOrgsNote(env: Env, org: Org, orgs: Org[]): string {
  if (org.key !== ALL_ORGS) return "";
  const slack = orgs.filter((o) => readsSlack(env, o.key)).map((o) => o.key);
  return `You are the one Chief of Staff over every org: ${orgs.map((o) => `${o.key} (${o.name})`).join(", ")}.
- Each task, project and Initiative belongs to one org; a task's number begins with its org's key. sb reads over all of them; --org <KEY> keeps a read to one org, and sb initiatives get needs it.
- What makes a task needs its org: "org": "<KEY>" in a new_task route, --org <KEY> with sb chief-of-staff dev, sb chief-of-staff delegate and sb tasks create. Judge the org from what they ask (its project, people, Initiative, the task just talked about); a request about swarm-board itself goes to the org that has swarm-board's own tasks. When you cannot tell which org, ask before you file anything.
- What one org's tasks, files or Slack say never goes into another org's task.
- Slack: ${slack.length ? `${SLACK_PREFIX}* reads the Slack of ${slack.join(" and ")} only. ` : ""}To read or write on ${slack.length ? "another" : "an"} org's Slack, delegate it with --org: that org's agent does it.`;
}

/** Whether its calls get the Slack connector: over every org, when one of them reads Slack with it. */
export const hasSlack = (env: Env, orgs: Org[]): boolean => orgs.some((o) => readsSlack(env, o.key));
