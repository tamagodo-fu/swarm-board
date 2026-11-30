// The "stop, then resume" path: when the guard stopped waiting, it left a note; once the human answers,
// type the answer into the same agent session (still open in its herdr pane).
import type { Ask, Store } from "@swarm-board/core";
import { clearLateNote, listLateNotes } from "@swarm-board/guard";
import type { Herdr } from "./herdr.ts";

export function lateAnswerText(ask: Ask): string {
  const p = ask.payload;
  const comment = ask.answer?.comment ? ` Comment: ${ask.answer.comment}` : "";
  if (ask.kind === "question") {
    const q = typeof p.question === "string" ? p.question : JSON.stringify(p);
    if (ask.status === "answered") return `swarm-board: the human answered your earlier question "${q}": ${ask.answer?.text ?? ""}.${comment} Continue.`;
    return `swarm-board: the human ${ask.status} your earlier question "${q}".${comment}`;
  }
  const what = JSON.stringify(p.tool_input ?? p);
  if (ask.status === "allowed") return `swarm-board: the human allowed your earlier request (${String(p.tool_name ?? "")} ${what}). Run it again now.${comment}`;
  return `swarm-board: the human ${ask.status} your earlier request (${String(p.tool_name ?? "")} ${what}).${comment} Do not retry it. If it was a send or a publish, leave it as a draft (the exact text and where it goes) and submit it for review with sb submit.`;
}

/** Relays answered asks whose hook gave up. Returns the ask ids relayed. */
export async function relayLateAnswers(store: Store, herdr: Herdr, stateDir: string, orgId: string): Promise<string[]> {
  const relayed: string[] = [];
  for (const note of listLateNotes(stateDir)) {
    const ask = await store.getAsk(note.askId);
    if (!ask || ask.orgId !== orgId) continue;
    if (ask.status === "open") continue;
    // The ask says which task and run it belongs to; the note only says "relay this one".
    const task = await store.getTask(ask.taskId);
    const pane = task?.runs.find((r) => r.id === ask.runId && r.status === "running")?.herdrPane;
    // Settled in the pane itself: the agent has its answer there, and there is nothing to type.
    if (ask.answer?.via === "pane") {
      clearLateNote(stateDir, note.askId);
      continue;
    }
    // A pane that does not take it now (a dialog is up, herdr is away) keeps the note for a later tick.
    if (pane && !(await herdr.prompt(pane, lateAnswerText(ask)).then(() => true, () => false))) continue;
    clearLateNote(stateDir, note.askId);
    relayed.push(ask.id);
  }
  return relayed;
}
