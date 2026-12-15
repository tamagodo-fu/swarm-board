// The Chief of Staff's answer key: what the person's handling says the Chief of Staff should have decided. Two judgements:
// - route: where a message of the person went (an existing task / a new Triage task / just an answer), settled by
//   how the person treated the new task, or by whether they said it again or filed it themselves.
// - order: the order the Chief of Staff puts what waits on the person, against the order the person handled it.
// The say itself is only marked wrong when the person corrects it ("違う" …); it is material, not scored.
// Every Chief of Staff run is logged (`logDecision`) so the order it gave and the inbox it saw can be read back.
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxItem, OrgMessage, Store, Task, TaskEvent } from "@swarm-board/core";
import { doneElsewhere, standing } from "./ledger-cases.ts";

export type RouteKind = "task" | "new_task" | "none";

/** One item waiting on the person, as the Chief of Staff's prompt shows it (chief-of-staff-prompt.ts). */
export interface InboxView {
  identifier: string;
  kind: InboxItem["kind"];
  title: string;
  project: string | null;
  initiative: string | null;
  priority: number;
  dueDate: string | null;
  waitingSince: string;
  snoozed: boolean;
  delegate?: unknown;
  ask?: { kind: string; payload: unknown };
  output?: unknown;
}

/** One Chief of Staff run, as logged under `<state>/chief-of-staff/decisions/<org>/<YYYY-MM>.jsonl`. */
export interface Decision {
  at: string;
  trigger: { kind: "event" | "message"; seq?: number };
  views: InboxView[];
  order: string[];
  route: { kind: RouteKind; task?: string };
  routedTo: string | null;
  /** What it wrote through `sb chief-of-staff` (as the human asked). */
  acts?: Array<{ command: string; task: string }>;
  /** Claims in its reply that nothing written backed. */
  unbacked?: string[];
  /** The light model that answered the message on the spot (chief-of-staff-quick.ts). */
  quick?: string;
}

export interface ChiefOfStaffCase {
  kind: "route" | "order";
  /** "EX#2092" (the message's seq) or "EX@<time>" (the start of a handling session). */
  id: string;
  at: string;
  /** What the Chief of Staff saw, for judging again. */
  input: { orgName: string; views: InboxView[]; text: string | null; recent: OrgMessage[] };
  /** What the Chief of Staff decided then (when it is known). */
  said: { route?: { kind: RouteKind; task?: string }; order?: string[] };
  gold: {
    /** `value`: the right kind (and task); `not`: only that this kind was wrong. */
    route?: { value?: RouteKind; task?: string; not?: RouteKind; source: string };
    order?: { value: string[]; source: string };
    say?: { correction: string; source: string };
  };
  notes: string[];
}

const MIN = 60_000;
/** A message said again within this time counts as a correction of the first. */
const RESAY_MS = 30 * MIN;
/** Decisions with gaps up to this belong to one handling session. */
const SESSION_GAP_MS = 30 * MIN;
const OWN_FILING_MS = 24 * 60 * MIN;
const RECENT = 30;
const CORRECTION = /違う|ちがう|そうじゃな|じゃなくて|間違|そっちじゃ/;
const DUPLICATE = /重複|もう.{0,6}(ある|やった|終わ)|既に|すでに/;
const HANDLED = new Set(["ask_answered", "approved_definition", "approved_output", "feedback", "rejected", "archived", "completed_by_human"]);
const WENT = new Set(["approved_definition", "approved_output", "completed_by_human"]);

const human = (e: TaskEvent) => e.actor.kind === "human";
const ms = (iso: string) => Date.parse(iso);

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
  return m;
}

/** Dice coefficient of the two texts' character bigrams (0 = nothing shared, 1 = the same text). */
export function dice(a: string, b: string): number {
  const x = bigrams(a.replace(/\s+/g, ""));
  const y = bigrams(b.replace(/\s+/g, ""));
  let shared = 0;
  for (const [k, n] of x) shared += Math.min(n, y.get(k) ?? 0);
  const total = [...x.values(), ...y.values()].reduce((s, n) => s + n, 0);
  return total ? (2 * shared) / total : 1;
}

// ---------- the decision log ----------

const decisionsDir = (stateDir: string, org: string) => join(stateDir, "chief-of-staff", "decisions", org);
const clip = (v: unknown, n: number) => {
  const s = JSON.stringify(v) ?? "";
  return s.length > n ? `${s.slice(0, n)}…` : v;
};

/** The log keeps the inbox without outputs and with asks clipped (it is written on every run). */
export const logView = (v: InboxView): InboxView => {
  const { output: _output, ...rest } = v;
  return rest.ask ? { ...rest, ask: { kind: rest.ask.kind, payload: clip(rest.ask.payload, 500) } } : rest;
};

export function logDecision(stateDir: string, org: string, d: Decision): void {
  const dir = decisionsDir(stateDir, org);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, `${d.at.slice(0, 7)}.jsonl`), `${JSON.stringify({ ...d, views: d.views.map(logView) })}\n`);
}

export function loadDecisions(stateDir: string, org: string): Decision[] {
  try {
    const dir = decisionsDir(stateDir, org);
    return readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .sort()
      .flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Decision));
  } catch {
    return [];
  }
}

// ---------- route ----------

interface Ledger {
  tasks: Task[];
  events: Map<string, TaskEvent[]>;
  byIdentifier: Map<string, Task>;
}

/** Where the message went: the Chief of Staff's reply names the task; a task made just then is a new one. */
function routeSaid(m: OrgMessage, reply: OrgMessage | undefined, l: Ledger, logged: Decision | undefined): { kind: RouteKind; task?: string } {
  if (logged) return logged.routedTo ? { kind: logged.route.kind, task: logged.routedTo } : logged.route;
  const until = reply ? ms(reply.createdAt) + 5000 : ms(m.createdAt) + 2 * MIN;
  const made = l.tasks.find((t) => ms(t.createdAt) >= ms(m.createdAt) && ms(t.createdAt) <= until && human(l.events.get(t.id)![0]!));
  const named = reply?.refs[0] ? l.byIdentifier.get(reply.refs[0]) : undefined;
  if (named && named === made) return { kind: "new_task", task: named.identifier };
  if (named) return { kind: "task", task: named.identifier };
  if (made) return { kind: "new_task", task: made.identifier };
  return { kind: "none" };
}

/** A new task: the person's first go, archive or done on it says whether it was needed. A reject does not (its
 * comment is kept as material). */
function newTaskGold(t: Task | undefined, l: Ledger): { gold?: ChiefOfStaffCase["gold"]["route"]; notes: string[] } {
  const mine = t ? standing(l.events.get(t.id)!).filter(human) : [];
  const i = mine.findIndex((e) => ["approved_definition", "approved_output", "completed_by_human", "archived"].includes(e.type));
  const d = mine[i];
  const notes = mine.slice(0, i < 0 ? mine.length : i + 1).flatMap((e) => ((e === d || e.type === "rejected") && e.body.trim() ? [`${e.type}: ${e.body.trim()}`] : []));
  if (!d) return { notes };
  if (doneElsewhere(d)) return { gold: { not: "new_task", source: "起票したタスクを本人が着手前に完了にした" }, notes };
  if (WENT.has(d.type)) return { gold: { value: "new_task", source: "起票したタスクを本人が go した" }, notes };
  if (DUPLICATE.test(d.body)) return { gold: { value: "task", source: "起票したタスクを本人が重複としてアーカイブした" }, notes };
  return { gold: { not: "new_task", source: "起票したタスクを本人がアーカイブした" }, notes };
}

/** Every message of the person in [since, until) that the Chief of Staff handled, with the answer the handling gives. */
function routeCases(orgKey: string, orgName: string, messages: OrgMessage[], l: Ledger, decisions: Decision[], since: string, until: string, now: number): ChiefOfStaffCase[] {
  const mine = messages.filter((m) => m.author === "you");
  return mine.flatMap((m, i) => {
    if (m.createdAt < since || m.createdAt >= until) return [];
    const next = mine[i + 1];
    const reply = messages.find((x) => x.author === "chief-of-staff" && x.seq > m.seq && (!next || x.seq < next.seq));
    if (!reply) return [];
    const said = routeSaid(m, reply, l, decisions.find((d) => d.trigger.kind === "message" && d.trigger.seq === m.seq));
    const resaid = next && ms(next.createdAt) - ms(m.createdAt) <= RESAY_MS ? next : undefined;
    const corrected = resaid && CORRECTION.test(resaid.body);
    const gold: ChiefOfStaffCase["gold"] = {};
    const notes: string[] = [];
    if (corrected) {
      gold.say = { correction: resaid!.body, source: "本人が Chief of Staff の返事を訂正した" };
      notes.push(`訂正: ${resaid!.body}`);
    }
    if (said.kind === "new_task") {
      const r = newTaskGold(said.task ? l.byIdentifier.get(said.task) : undefined, l);
      if (r.gold) gold.route = r.gold;
      notes.push(...r.notes);
    } else if (corrected || (resaid && dice(resaid.body, m.body) >= 0.5)) {
      gold.route = { not: said.kind, source: "本人が同じ話を言い直した" };
    } else {
      const own = l.tasks.find((t) => {
        const made = ms(t.createdAt) - ms(m.createdAt);
        return made > 2 * MIN && made <= OWN_FILING_MS && human(l.events.get(t.id)![0]!) && dice(`${t.title}${t.description}`, m.body) >= 0.3;
      });
      if (own) gold.route = { value: "new_task", source: `本人が同じ話を自分で起票した(${own.identifier})` };
      else if (now - ms(m.createdAt) > RESAY_MS) gold.route = { value: said.kind, ...(said.task ? { task: said.task } : {}), source: "本人が言い直さなかった" };
    }
    const views = decisions.findLast((d) => ms(d.at) <= ms(m.createdAt) + 5000)?.views ?? [];
    const recent = messages.filter((x) => x.seq < m.seq).slice(-RECENT);
    return [{ kind: "route" as const, id: `${orgKey}#${m.seq}`, at: m.createdAt, input: { orgName, views, text: m.body, recent }, said: { route: said }, gold, notes }];
  });
}

// ---------- order ----------

/** The item as the Inbox showed it when the person handled it (from the ledger, when no run was logged). */
function viewAt(t: Task, events: TaskEvent[], handled: TaskEvent): InboxView {
  const before = events.filter((e) => e.seq < handled.seq);
  const askId = (handled.data as { askId?: string }).askId;
  const opened = askId ? before.findLast((e) => e.type === "ask_opened" && (e.data as { askId?: string }).askId === askId) : undefined;
  const submitted = before.findLast((e) => e.type === "submitted");
  const went = before.findLast((e) => e.type === "approved_definition");
  const review = handled.type === "approved_output" || handled.type === "feedback" || (!!submitted && (!went || submitted.seq > went.seq));
  const kind = opened ? "ask" : review ? "review" : "definition";
  const since = (opened ?? (kind === "review" ? submitted : before.findLast((e) => e.type === "definition_set")))?.createdAt ?? t.createdAt;
  const view: InboxView = { identifier: t.identifier, kind, title: t.title, project: t.project, initiative: t.initiative, priority: t.priority, dueDate: t.dueDate, waitingSince: since, snoozed: false };
  return opened ? { ...view, ask: { kind: String((opened.data as { kind?: string }).kind ?? "question"), payload: clip(opened.body, 500) } } : view;
}

/** Fraction of the pairs of `gold` that `order` puts the same way round (1 = same order). Items missing from
 * `order` go last. */
export function concordance(order: string[], gold: string[]): number {
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length + gold.indexOf(id));
  let pairs = 0;
  let same = 0;
  for (let i = 0; i < gold.length; i++)
    for (let j = i + 1; j < gold.length; j++) {
      pairs++;
      if (rank(gold[i]!) < rank(gold[j]!)) same++;
    }
  return pairs ? same / pairs : 1;
}

/** One case per handling session (the person's decisions with gaps up to 30 minutes) with 2+ tasks. */
function orderCases(orgKey: string, orgName: string, l: Ledger, decisions: Decision[], since: string, until: string): ChiefOfStaffCase[] {
  const handled = l.tasks
    .flatMap((t) => l.events.get(t.id)!.filter((e) => human(e) && HANDLED.has(e.type)).map((e) => ({ t, e })))
    .sort((a, b) => a.e.createdAt.localeCompare(b.e.createdAt));
  const sessions: Array<typeof handled> = [];
  for (const h of handled) {
    const last = sessions.at(-1)?.at(-1);
    if (last && ms(h.e.createdAt) - ms(last.e.createdAt) <= SESSION_GAP_MS) sessions.at(-1)!.push(h);
    else sessions.push([h]);
  }
  return sessions.flatMap((s) => {
    const start = s[0]!.e.createdAt;
    if (start < since || start >= until) return [];
    const firsts = s.filter((h, i) => s.findIndex((x) => x.t.id === h.t.id) === i);
    const logged = decisions.findLast((d) => d.at <= start && ms(start) - ms(d.at) <= 6 * 60 * MIN);
    const inLog = logged ? firsts.filter((h) => logged.views.some((v) => v.identifier === h.t.identifier)) : [];
    const fromLog = inLog.length >= 2;
    const picked = fromLog ? inLog : firsts;
    if (picked.length < 2) return [];
    // Rebuilt items go oldest-waiting first: listing them in the handled order would give the answer away.
    const views = fromLog
      ? logged!.views
      : picked.map((h) => viewAt(h.t, l.events.get(h.t.id)!, h.e)).sort((x, y) => x.waitingSince.localeCompare(y.waitingSince) || x.identifier.localeCompare(y.identifier));
    const notes = picked.filter((h) => h.e.body.trim()).map((h) => `${h.t.identifier} ${h.e.type}: ${h.e.body.trim()}`);
    return [{
      kind: "order" as const,
      id: `${orgKey}@${start}`,
      at: start,
      input: { orgName, views, text: null, recent: [] },
      said: fromLog ? { order: logged!.order } : {},
      gold: { order: { value: picked.map((h) => h.t.identifier), source: fromLog ? "本人が裁いた順(Chief of Staff の記録の受信箱)" : "本人が裁いた順(受信箱は DB から復元)" } },
      notes,
    }];
  });
}

/** The Chief of Staff's answer key of the org in [since, until). */
export async function chiefOfStaffCases(o: { store: Store; org: string; stateDir?: string; since: string; until: string; now: Date }): Promise<ChiefOfStaffCase[]> {
  const org = await o.store.getOrg(o.org);
  if (!org) throw new Error(`org not found: ${o.org}`);
  const tasks = (await o.store.listTasks(org.id, { includeCanceled: true })).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const events = new Map(await Promise.all(tasks.map(async (t) => [t.id, await o.store.listEvents(t.id)] as const)));
  const l: Ledger = { tasks, events, byIdentifier: new Map(tasks.map((t) => [t.identifier, t])) };
  const decisions = o.stateDir ? loadDecisions(o.stateDir, org.key) : [];
  const messages = await o.store.listOrgMessages(org.id);
  return [
    ...routeCases(org.key, org.name, messages, l, decisions, o.since, o.until, o.now.getTime()),
    ...orderCases(org.key, org.name, l, decisions, o.since, o.until),
  ];
}
