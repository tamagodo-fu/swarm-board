// The Inbox chat with the Chief of Staff: which of its lines answer you, which are reports of ledger changes,
// and whether a line of yours still waits for its answer. The ledger does not mark a reply as such, so a
// Chief of Staff line is your answer when one of your lines waits (oldest first); otherwise it is a report.
import type { ConversationLine } from "./api.ts";

/** The runner tells nobody when the Chief of Staff fails, so the screen gives up on an answer after this long. */
export const REPLY_TIMEOUT_MS = 5 * 60_000;

/** A line typed in the compose box that the server has not saved yet. */
export interface Outgoing {
  body: string;
  at: string;
  failed: boolean;
  files?: File[];
}

export interface ChatLine {
  kind: "you" | "reply" | "report";
  h: string;
  at: string;
  refs: string[];
  /** Your lines: whether the Chief of Staff answered it. */
  answered?: boolean;
  /** Your line still on its way to the server, or refused by it. */
  sending?: "sending" | "failed";
  /** Files sent with your line; `message`: its id, once the server has it. */
  files?: Array<{ title: string; size: number; name?: string }>;
  message?: string;
}

const age = (from: string, to: string) => Date.parse(to) - Date.parse(from);

export function chatLines(conversation: ConversationLine[], outgoing: Outgoing[]): ChatLine[] {
  const waiting: ChatLine[] = [];
  const lines: ChatLine[] = conversation.map((m) => {
    if (m.author === "you") {
      const l: ChatLine = { kind: "you", h: m.body, at: m.createdAt, refs: m.refs, answered: false, files: m.files, message: m.id };
      waiting.push(l);
      return l;
    }
    while (waiting.length && age(waiting[0]!.at, m.createdAt) > REPLY_TIMEOUT_MS) waiting.shift();
    const asked = waiting.shift();
    if (asked) asked.answered = true;
    return { kind: asked ? "reply" : "report", h: m.body, at: m.createdAt, refs: m.refs };
  });
  const sent: ChatLine[] = outgoing.map((o) => ({ kind: "you", h: o.body, at: o.at, refs: [], answered: false, sending: o.failed ? "failed" : "sending", files: o.files?.map((f) => ({ title: f.name, size: f.size })) }));
  return [...lines, ...sent];
}

/** When your oldest line still waiting for an answer was sent, or null when nothing waits (or it timed out). */
export function waitingSince(lines: ChatLine[], now: string): string | null {
  const open = lines.find((l) => l.kind === "you" && !l.answered && l.sending !== "failed" && age(l.at, now) <= REPLY_TIMEOUT_MS);
  return open?.at ?? null;
}

/** Your line the Chief of Staff did not answer in time. */
export const timedOut = (l: ChatLine, now: string) => l.kind === "you" && !l.answered && !l.sending && age(l.at, now) > REPLY_TIMEOUT_MS;
