// What the person says on another machine about a task whose agent runs here. That machine writes it in the ledger over
// the link, but cannot type into a pane here: each comment also leaves a note, which this machine's runner takes to the
// agent's pane (runner/src/remote-comments.ts).
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store, TaskEvent } from "@swarm-board/core";
import { wakeRunner } from "./runner-wake.ts";

export interface RemoteComment {
  id: string;
  seq: number;
  taskId: string;
  text: string;
  at: string;
  /** The comment took back the permission to send. */
  revokedSend: boolean;
}

const dirOf = (stateDir: string) => join(stateDir, "remote-comments");

export function leaveRemoteComment(stateDir: string, e: TaskEvent): void {
  mkdirSync(dirOf(stateDir), { recursive: true });
  const note: RemoteComment = { id: e.id, seq: e.seq, taskId: e.taskId!, text: e.body, at: e.createdAt, revokedSend: e.data.revokedSend === true };
  writeFileSync(join(dirOf(stateDir), `${e.id}.json`), JSON.stringify(note));
}

/** Oldest first. */
export function listRemoteComments(stateDir: string): RemoteComment[] {
  let names: string[];
  try {
    names = readdirSync(dirOf(stateDir));
  } catch {
    return [];
  }
  const notes: RemoteComment[] = [];
  for (const n of names.filter((x) => x.endsWith(".json"))) {
    try {
      notes.push(JSON.parse(readFileSync(join(dirOf(stateDir), n), "utf8")) as RemoteComment);
    } catch {
      // Being written: the next look has it.
    }
  }
  return notes.sort((a, b) => a.seq - b.seq);
}

export function clearRemoteComment(stateDir: string, id: string): void {
  rmSync(join(dirOf(stateDir), `${id}.json`), { force: true });
}

/** The store another machine's calls go to: what the person says on a task is noted, and the runner woken. */
export function notingComments(store: Store, stateDir: string): Store {
  return {
    ...store,
    async comment(taskId, body, actor, opts) {
      const e = await store.comment(taskId, body, actor, opts);
      // A setting's or a decision's mark (keepSend), or what is said with a 後回し (keepPutOff), is no word to the agent;
      // one with a time of its own is a copy of what was said elsewhere (a pane, Slack).
      if (e.actor.kind === "human" && !opts?.keepSend && !opts?.keepPutOff && opts?.createdAt === undefined) {
        leaveRemoteComment(stateDir, e);
        wakeRunner(stateDir);
      }
      return e;
    },
  };
}
