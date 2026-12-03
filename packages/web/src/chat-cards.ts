// Which tasks the conversation with the Chief of Staff puts a decision card under, and which you cut in with
// (they go to the head of the one-at-a-time flow), and whether you ask for that flow again. Pure functions only.
import type { OrgMessage } from "@swarm-board/core/types";

/** Most cards under one line: a reply that lists everything stays readable. */
const MAX_CARDS = 3;

/** For each line, the tasks whose card goes under it: the latest line that talks about a task (the Chief of Staff's)
 * or opens it (yours, from the list) and has a card to `show` for it. */
export function cardsByLine<L extends { kind: string; refs?: string[] }>(lines: L[], shows: (ref: string, line: L) => boolean = () => true): string[][] {
  const taken = new Set<string>();
  const out: string[][] = lines.map(() => []);
  for (let n = lines.length - 1; n >= 0; n--) {
    const l = lines[n]!;
    if (l.kind !== "reply" && l.kind !== "report" && l.kind !== "card") continue;
    out[n] = (l.refs ?? []).filter((r) => !taken.has(r) && shows(r, l)).slice(0, MAX_CARDS);
    for (const r of out[n]!) taken.add(r);
  }
  return out;
}

/** Words that put a task before the others (not 「優先度を下げて」). */
const PUSH_IN = /優先(して|し(たい|よう)|させ|で|的|に)|優先度を?(上げ|あげ|緊急|高)|先に|先やり|差し込|割り込/;

/** Words that call the one-at-a-time flow back. A line naming a task is about that task, not the flow. */
const RESUME = /再開|ガンガン聞いて|次(の(件|判断))?を?(出して|聞いて)/;
export const asksToResume = (text: string) => RESUME.test(text) && !/[A-Z][A-Z0-9]*-\d+/.test(text);

/** Where the flow comes back to for your latest such line after `afterSeq` (just before it), or null. */
export function resumedAt(conversation: OrgMessage[], afterSeq: number): string | null {
  const m = conversation.findLast((x) => x.seq > afterSeq && x.author === "you" && asksToResume(x.body));
  return m ? new Date(Date.parse(m.createdAt) - 1).toISOString() : null;
}

/** The tasks of the replies after `afterSeq` to a line of yours that cuts in, in the replies' order. */
export function pushedIn(conversation: OrgMessage[], afterSeq: number): string[] {
  let said = "";
  const out: string[] = [];
  for (const m of conversation) {
    if (m.author === "you") said = m.body;
    else if (m.seq > afterSeq && PUSH_IN.test(said)) out.push(...m.refs);
  }
  return out;
}
