// The answer keys of intake, auto close and the decisions proposal: what the person did on the board says what
// the judgement should have been (`keep`: file it / close it / propose it).
// - intake: a task an intake filed that the person archived (or canceled), or marked done before any go (finished
//   outside the board), was too much; one the person went ahead with (go, approve, moved to Todo / In Progress,
//   done after that) was right. A reject says nothing about the filing.
// - auto close: a close the person took back (undo, or moved out of Done) was wrong; one left Done was right.
// - decisions proposal: the candidates written after the person's go were right; the others, and every candidate
//   of an archived proposal, were not. The runner logs what each proposal saw so it can be judged again.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Store, Task, TaskEvent } from "@swarm-board/core";
import type { DecisionCandidate, ProposalInput } from "./decisions-proposal.ts";

export interface LedgerCase {
  id: string;
  /** What the person's handling says: file it / close it / propose it, or not. */
  keep: boolean;
  /** The person's words: material for improving the rules. */
  notes: string[];
}
export interface IntakeCase extends LedgerCase {
  input: { source: string; title: string; quote: string };
}
export interface AutoCloseCase extends LedgerCase {
  /** True when a person explicitly took back the close. */
  humanReversed?: boolean;
  /** The task as it was judged, and what the judgement reported reading. */
  input: { task: Task; events: TaskEvent[]; state: string; evidence: string; today: string };
}
export interface DecisionCase extends LedgerCase {
  /** The proposal's task: its candidates are judged again in one call. */
  proposal: string;
  input: ProposalInput;
  candidate: DecisionCandidate;
}

/** A close this old that still stands is one the person accepted. */
const SETTLED_MS = 2 * 24 * 3600_000;
export const INTAKE_ACTOR = /^(slack-intake|intake-.+)$/;
const SOURCE = /^🔍 検知元: (.+?) \//m;
const QUOTE = /^💬 根拠: (.*)$/m;
const CLOSED = /^自動で完了: (.*) \/ 証拠: (\S+)$/;
const RESULT = /候補\s*(\d+)\s*[:\uFF1A]\s*(書いた|外した)/g;

const human = (e: TaskEvent) => e.actor.kind === "human";
/** The events the person did not take back. */
export function standing(events: TaskEvent[]): TaskEvent[] {
  const undone = new Set(events.flatMap((e) => (e.type === "undo" && e.undoesEventId ? [e.undoesEventId] : [])));
  return events.filter((e) => !undone.has(e.id));
}
const words = (events: TaskEvent[]) => events.filter((e) => human(e) && e.type !== "undo" && e.body.trim()).map((e) => `${e.type}: ${e.body.trim()}`);

/** Marked done while nothing had started on it: it was finished outside the board. */
export const doneElsewhere = (e: TaskEvent) => e.type === "completed_by_human" && (e.data.from === "Triage" || e.data.from === "Backlog");

/** What the person's events (oldest first) say about the filing, the latest word counting; undefined: nothing. */
function filingVerdict(events: TaskEvent[]): boolean | undefined {
  return events.reduce<boolean | undefined>((said, e) => {
    if (e.type === "archived") return false;
    // After a go, done is how that work ended, wherever the task was moved to since.
    if (e.type === "completed_by_human") return said === true || !doneElsewhere(e);
    if (e.type === "approved_definition" || e.type === "approved_output") return true;
    if (e.type === "state_changed" && (e.data.to === "Todo" || e.data.to === "In Progress")) return true;
    return said;
  }, undefined);
}

async function allTasks(store: Store, orgId: string) {
  const tasks = await store.listTasks(orgId, { includeCanceled: true });
  return Promise.all(tasks.map(async (task) => ({ task, events: await store.listEvents(task.id) })));
}

/** Tasks an intake filed in [since, until) that the person has decided on (the latest decision counts). */
export async function intakeCases(store: Store, orgId: string, since: string, until: string): Promise<IntakeCase[]> {
  return (await allTasks(store, orgId)).flatMap(({ task, events }) => {
    const created = events.find((e) => e.type === "created");
    if (!created || created.actor.kind !== "system" || !INTAKE_ACTOR.test(created.actor.name)) return [];
    if (task.createdAt < since || task.createdAt >= until) return [];
    const mine = standing(events);
    const keep = filingVerdict(mine.filter(human));
    if (keep === undefined) return [];
    const input = { source: SOURCE.exec(task.description)?.[1] ?? "", title: task.title, quote: QUOTE.exec(task.description)?.[1] ?? "" };
    return [{ id: task.identifier, keep, input, notes: words(mine) }];
  });
}

/** Closes auto close made in [since, until). */
export async function autoCloseCases(store: Store, orgId: string, since: string, until: string, now: Date): Promise<AutoCloseCase[]> {
  return (await allTasks(store, orgId)).flatMap(({ task, events }) => {
    const close = events.findLast((e) => e.actor.name === "auto-close" && e.type === "completed_by_human");
    const m = close && CLOSED.exec(close.body);
    if (!close || !m || close.createdAt < since || close.createdAt >= until) return [];
    const undone = events.some((e) => e.type === "undo" && e.undoesEventId === close.id);
    const after = events.filter((e) => e.seq > close.seq);
    const movedBack = task.state.name !== "Done" && after.some((e) => human(e) && (e.type === "state_changed" || e.type === "restored"));
    const keep = !undone && !movedBack;
    // Not yet seen, or left Done for another reason (e.g. archived later): says nothing.
    if (keep && (task.state.name !== "Done" || now.getTime() - Date.parse(close.createdAt) < SETTLED_MS)) return [];
    const seen: Task = { ...task, state: { name: (close.data.from as Task["state"]["name"]) ?? "Backlog", type: "backlog" } };
    const input = { task: seen, events: events.filter((e) => e.seq < close.seq), state: m[1]!, evidence: m[2]!, today: close.createdAt.slice(0, 10) };
    const humanReversed = movedBack || after.some((e) => human(e) && e.type === "undo" && e.undoesEventId === close.id);
    return [{ id: task.identifier, keep, humanReversed, input, notes: words(after) }];
  });
}

// ---------- decisions proposal ----------

export interface ProposalLog {
  task: string;
  input: ProposalInput;
  candidates: DecisionCandidate[];
}

const logFile = (stateDir: string, org: string) => join(stateDir, "decision-loop", "log", `${org}.jsonl`);

export function logProposal(stateDir: string, org: string, entry: ProposalLog): void {
  mkdirSync(join(stateDir, "decision-loop", "log"), { recursive: true });
  appendFileSync(logFile(stateDir, org), `${JSON.stringify(entry)}\n`);
}

function loadProposalLog(stateDir: string, org: string): ProposalLog[] {
  try {
    return readFileSync(logFile(stateDir, org), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ProposalLog);
  } catch {
    return [];
  }
}

/** Candidate number (1-based) → written or not; null while the person has not settled the proposal. */
function outcomes(task: Task, events: TaskEvent[], count: number): Map<number, boolean> | null {
  const mine = standing(events).filter(human);
  if (task.state.name === "Canceled" && mine.some((e) => e.type === "archived")) {
    return new Map(Array.from({ length: count }, (_, i) => [i + 1, false]));
  }
  if (task.state.name !== "Done" || !mine.some((e) => e.type === "approved_output")) return null;
  return new Map([...(task.output?.body ?? "").matchAll(RESULT)].map((m) => [Number(m[1]), m[2] === "書いた"]));
}

/** The candidates of the org's proposals filed in [since, until) that the person has settled. */
export async function decisionCases(store: Store, orgId: string, stateDir: string, since: string, until: string): Promise<DecisionCase[]> {
  const org = await store.getOrg(orgId);
  if (!org) return [];
  const log = loadProposalLog(stateDir, org.key);
  if (!log.length) return [];
  const all = await allTasks(store, org.id);
  return log.flatMap((l) => {
    const found = all.find((x) => x.task.identifier === l.task);
    if (!found || found.task.createdAt < since || found.task.createdAt >= until) return [];
    const written = outcomes(found.task, found.events, l.candidates.length);
    const notes = words(standing(found.events));
    return l.candidates.flatMap((candidate, i) => {
      const keep = written?.get(i + 1);
      return keep === undefined ? [] : [{ id: `${l.task}#${i + 1}`, proposal: l.task, keep, input: l.input, candidate, notes }];
    });
  });
}
