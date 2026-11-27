// Distil the person's decisions on a project into decision rules (判断ルール, PRD §4.10; "handoff" in code).
// The distiller (an agent) decides what is worth promoting; this module feeds it and guards what it returns.
import type { EventType, Handoff, Store } from "@swarm-board/core";

/** One judgement the person made on a task of the project. */
export interface DecisionRecord {
  eventId: string;
  /** e.g. "EX-3" */
  task: string;
  taskTitle: string;
  type: EventType;
  /** What the person said (FB, reason, answer, comment). */
  body: string;
  at: string;
}

export interface DistillInput {
  project: string;
  decisions: DecisionRecord[];
  /** Handoffs already in force on the project (to avoid repeating them). */
  handoffs: Handoff[];
}
export interface HandoffProposal {
  /** One line: "When X, do Y". */
  text: string;
  sourceEventIds: string[];
}
export type Distiller = (input: DistillInput) => Promise<HandoffProposal[]>;

/** Event types that carry the person's judgement. */
const DECISION_TYPES: EventType[] = [
  "comment",
  "feedback",
  "rejected",
  "archived",
  "approved_definition",
  "approved_output",
  "ask_answered",
];

/** The person (single user for now). Other humans' words — e.g. imported comments — are not the person's decisions. */
const PERSON = "you";

/** The person's decisions on the project's tasks, oldest first, minus those already behind a handoff. */
export async function collectDecisions(
  store: Store,
  orgId: string,
  project: string,
  opts: { since?: string } = {},
): Promise<DecisionRecord[]> {
  const cited = new Set((await store.listHandoffs(orgId, project)).flatMap((h) => h.sourceEventIds));
  const all = await personDecisions(store, orgId, { project, ...opts });
  return all.filter((d) => !cited.has(d.eventId)).map(({ project: _, ...d }) => d);
}

/** The person's decisions on every task of the org (decision history), oldest first, with the task's project. */
export async function collectOrgDecisions(
  store: Store,
  orgId: string,
  opts: { since?: string } = {},
): Promise<Array<DecisionRecord & { project: string | null }>> {
  return personDecisions(store, orgId, opts);
}

async function personDecisions(store: Store, orgId: string, opts: { project?: string; since?: string }) {
  const tasks = await store.listTasks(orgId, { ...(opts.project ? { project: opts.project } : {}), includeCanceled: true });
  const out: Array<DecisionRecord & { project: string | null; seq: number }> = [];
  for (const t of tasks) {
    for (const e of await store.listEvents(t.id)) {
      if (e.actor.kind !== "human" || e.actor.name !== PERSON) continue;
      if (!DECISION_TYPES.includes(e.type) || !e.body.trim()) continue;
      if (opts.since && e.createdAt < opts.since) continue;
      out.push({ eventId: e.id, task: t.identifier, taskTitle: t.title, project: t.project, type: e.type, body: e.body.trim(), at: e.createdAt, seq: e.seq });
    }
  }
  return out.sort((a, b) => a.seq - b.seq).map(({ seq: _, ...d }) => d);
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Feed the project's new decisions to the distiller and store what it promotes.
 * Proposals are dropped when they are empty, repeat a handoff in force, or cite no decision that was given.
 */
export async function distillProject(args: {
  store: Store;
  orgId: string;
  project: string;
  distiller: Distiller;
  since?: string;
}): Promise<Handoff[]> {
  const { store, orgId, project, distiller } = args;
  const decisions = await collectDecisions(store, orgId, project, args.since ? { since: args.since } : {});
  if (!decisions.length) return [];
  const handoffs = await store.listHandoffs(orgId, project);
  const known = new Set(decisions.map((d) => d.eventId));
  const texts = new Set(handoffs.map((h) => oneLine(h.text)));
  const added: Handoff[] = [];
  for (const p of await distiller({ project, decisions, handoffs })) {
    const text = oneLine(p.text ?? "");
    const sourceEventIds = [...new Set(p.sourceEventIds ?? [])].filter((id) => known.has(id));
    if (!text || texts.has(text) || !sourceEventIds.length) continue;
    texts.add(text);
    added.push(await store.addHandoff(orgId, { project, text, sourceEventIds }));
  }
  return added;
}
