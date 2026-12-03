// The weekly report's answer key: what the person did with each draft says what it should have been.
// - approved as it was: the draft is right.
// - corrected and approved: the corrected health and text are right.
// - rejected: that draft is wrong; their comment is material for improving the rules.
// - not handled yet: nothing is known.
// The runner logs what each draft saw (`<state>/initiative-drafts/log/<org>.jsonl`) so it can be written again.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { InitiativeHealth, InitiativeUpdateInput, Store } from "@swarm-board/core";
import type { DraftData } from "./initiative-drafts.ts";
import { dice } from "./chief-of-staff-cases.ts";

/** A text this close to a rejected one is the same draft again. */
const SAME = 0.8;

export interface DraftLog {
  id: string;
  at: string;
  key: string;
  data: DraftData;
  drafted: InitiativeUpdateInput;
}

export interface WeeklyCase {
  /** "EX IN-1@<drafted at>" */
  id: string;
  at: string;
  data: DraftData;
  drafted: InitiativeUpdateInput;
  gold: { value: InitiativeUpdateInput; not?: undefined; source: string } | { value?: undefined; not: InitiativeUpdateInput; source: string };
  notes: string[];
}

const logFile = (stateDir: string, org: string) => join(stateDir, "initiative-drafts", "log", `${org}.jsonl`);

export function logDraft(stateDir: string, org: string, entry: DraftLog): void {
  mkdirSync(join(stateDir, "initiative-drafts", "log"), { recursive: true });
  appendFileSync(logFile(stateDir, org), `${JSON.stringify(entry)}\n`);
}

function loadLog(stateDir: string, org: string): DraftLog[] {
  try {
    return readFileSync(logFile(stateDir, org), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as DraftLog);
  } catch {
    return [];
  }
}

/** The org's handled drafts made in [since, until). */
export async function weeklyCases(o: { store: Store; stateDir: string; org: string; since: string; until: string }): Promise<WeeklyCase[]> {
  const out: WeeklyCase[] = [];
  for (const l of loadLog(o.stateDir, o.org).filter((l) => l.at >= o.since && l.at < o.until)) {
    const u = await o.store.getInitiativeUpdate(l.id);
    if (!u || u.state === "draft") continue;
    const asDrafted = u.health === l.drafted.health && u.body === l.drafted.body;
    const gold: WeeklyCase["gold"] =
      u.state === "rejected"
        ? { not: l.drafted, source: "本人が棄却した" }
        : { value: { health: u.health as InitiativeHealth, body: u.body }, source: asDrafted ? "本人がそのまま承認した" : "本人が直して承認した" };
    out.push({ id: `${o.org} ${l.key}@${l.at}`, at: l.at, data: l.data, drafted: l.drafted, gold, notes: u.comment ? [u.comment] : [] });
  }
  return out;
}

/** 0-1. Against the right answer: half for the health (exact), half for the text's nearness (character bigrams).
 * Against a rejected draft: 0 for writing it again, else 1. */
export function weeklyPoints(c: WeeklyCase, reply: InitiativeUpdateInput | null): number {
  if (!reply) return 0;
  const { value, not } = c.gold;
  if (not) return reply.health === not.health && dice(reply.body, not.body) >= SAME ? 0 : 1;
  return (Number(reply.health === value!.health) + dice(reply.body, value!.body)) / 2;
}
