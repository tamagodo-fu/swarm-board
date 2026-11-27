// When the hook stops waiting, the ask stays open on the board. The note tells the runner to type the
// answer into the agent's session once the human answers (the "stop, then resume" path).
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface LateNote {
  askId: string;
  taskId: string;
  runId: string | null;
  event: string;
}

const dirOf = (stateDir: string) => join(stateDir, "late-asks");

export function leaveLateNote(stateDir: string, note: LateNote): void {
  mkdirSync(dirOf(stateDir), { recursive: true });
  writeFileSync(join(dirOf(stateDir), `${note.askId}.json`), JSON.stringify(note));
}

export function listLateNotes(stateDir: string): LateNote[] {
  let names: string[];
  try {
    names = readdirSync(dirOf(stateDir));
  } catch {
    return [];
  }
  const notes: LateNote[] = [];
  for (const n of names.filter((x) => x.endsWith(".json"))) {
    try {
      const note = JSON.parse(readFileSync(join(dirOf(stateDir), n), "utf8")) as LateNote;
      if (typeof note.askId === "string") notes.push(note);
    } catch {
      // A half-written or foreign file: skip it.
    }
  }
  return notes;
}

export function clearLateNote(stateDir: string, askId: string): void {
  if (!/^[\w-]+$/.test(askId)) return;
  rmSync(join(dirOf(stateDir), `${askId}.json`), { force: true });
}
