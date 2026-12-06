// What passes between the Inbox / Slack and the Chief of Staff's chat in the herdr tab: the messages waiting for it,
// the one typed into it, and whether the tab can take one. Files under <state>/chief-of-staff/pane/<org>/, because the
// runner and the chat's hooks are different processes: the runner types, the hooks report what arrived.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Herdr } from "./herdr.ts";
import type { InboxView } from "./chief-of-staff-cases.ts";

/** In front of every line typed for the Inbox or Slack: you see where it came from, the hooks recognise it, and a
 * message starting with "/" or "!" is never a command of Claude Code's. */
export const PANE_MARK = "[Inbox/Slack] ";

export interface PaneItem {
  /** The message's place in the org conversation. */
  seq: number;
  text: string;
  model: string | null;
  /** The "waits" line was said for it. */
  noticed: boolean;
  /** What the chat is told with it apart from your words: its files and the card the DM showed ("" or absent: none). */
  files?: string;
  /** A previous attempt may have acted before the runner stopped. Recover using reads only. */
  replay?: boolean;
  failures?: number;
}

/** The message typed into the chat and not answered yet. */
export interface Inflight extends PaneItem {
  /** Requests answered by the runner keep the same cross-process claim until a reply is saved. */
  headlessPid?: number;
  sentAt: string;
  /** The chat's prompt hook saw it: this turn is the Inbox's. */
  received: boolean;
  /** What the chat is told with the message (see chief-of-staff-window.ts). */
  brief: string;
  /** The inbox and order at that time, for the decision log. */
  views: InboxView[];
  order: string[];
}

/** The line as typed: control characters (which could end the paste early) are dropped. */
export const paneLine = (text: string) => PANE_MARK + text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");

/** The `--settings` file of the Chief of Staff's chat: it names the chat's own process. */
export const chatSettingsPath = (stateDir: string, orgKey: string) => join(stateDir, "chief-of-staff", "chat", `${orgKey}-settings.json`);

export const chatTabPath = (stateDir: string, orgKey: string) => join(stateDir, "chief-of-staff", "chat", `${orgKey}-tab.json`);

function read<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

export function paneState(stateDir: string, orgKey: string) {
  const dir = join(stateDir, "chief-of-staff", "pane", orgKey);
  const queueDir = join(dir, "queue");
  const inflightPath = join(dir, "inflight.json");
  const sessionPath = join(dir, "session.json");
  const turnPath = join(dir, "turn.json");
  const draftPendingPath = join(dir, "draft-pending");
  const write = (path: string, value: unknown, flag = "w") => {
    mkdirSync(queueDir, { recursive: true });
    writeFileSync(path, JSON.stringify(value), { flag });
  };
  const queued = (): PaneItem[] => {
    let files: string[];
    try {
      files = readdirSync(queueDir);
    } catch {
      return [];
    }
    return files.flatMap((f) => read<PaneItem>(join(queueDir, f)) ?? []).sort((a, b) => a.seq - b.seq);
  };
  const inflight = () => read<Inflight>(inflightPath);
  return {
    queued,
    queuedItem: (seq: number) => read<PaneItem>(join(queueDir, `${seq}.json`)),
    inflight,
    enqueue: ({ seq, text, model, noticed, files, replay, failures }: PaneItem) => write(join(queueDir, `${seq}.json`), { seq, text, model, noticed, files, replay, failures }),
    dequeue: (seq: number) => rmSync(join(queueDir, `${seq}.json`), { force: true }),
    /** False when another process already has a message in the chat. */
    send(i: Inflight): boolean {
      try {
        write(inflightPath, i, "wx");
        return true;
      } catch {
        return false;
      }
    },
    received: (i: Inflight) => write(inflightPath, { ...i, received: true }),
    clearInflight: () => rmSync(inflightPath, { force: true }),
    pausePaneDelivery: () => write(draftPendingPath, true),
    paneDeliveryPaused: () => existsSync(draftPendingPath),
    resumePaneDelivery: () => rmSync(draftPendingPath, { force: true }),
    saveCollidedDraft(prompt: string): string {
      const path = join(dir, `draft-${randomUUID()}.txt`);
      writeFileSync(path, prompt, { flag: "wx", mode: 0o600 });
      return path;
    },
    /** Messages the chat still has to answer: nobody else answers them. */
    pendingSeqs(): number[] {
      const i = inflight();
      return [...(i ? [i.seq] : []), ...queued().map((q) => q.seq)].sort((a, b) => a - b);
    },
    /** The chat is in a turn it got from the Inbox. Written and removed by the chat's hooks only: the runner giving
     * up on the message must not lift the turn's restrictions. */
    inInboxTurn: () => read<boolean>(turnPath) === true,
    startInboxTurn: () => write(turnPath, true),
    endInboxTurn: () => rmSync(turnPath, { force: true }),
    /** The chat reports its session (SessionStart / SessionEnd hooks); null = it never did or it ended. */
    session: () => read<{ sessionId: string }>(sessionPath),
    setSession: (sessionId: string) => write(sessionPath, { sessionId }),
    endSession: () => rmSync(sessionPath, { force: true }),
  };
}

export interface LivePane {
  pane: string;
  status: "idle" | "done" | "working" | "blocked";
}

/** The Chief of Staff's chat, when it can be typed into. Null (answer with `claude -p`) unless herdr shows that very chat
 * in the pane (a shell would run the words, another claude would take them with its own permissions), and it has
 * reported through the hooks (a tab from before them never does). */
export async function livePane(herdr: Herdr, stateDir: string, orgKey: string): Promise<LivePane | null> {
  const chat = paneState(stateDir, orgKey);
  if (chat.paneDeliveryPaused() || !chat.session()) return null;
  const tab = read<{ pane: string }>(chatTabPath(stateDir, orgKey));
  if (!tab) return null;
  const info = await herdr.getPane(tab.pane).catch(() => null);
  if (info?.agent !== "claude") return null;
  const settings = chatSettingsPath(stateDir, orgKey);
  const processes = await herdr.paneProcesses(tab.pane).catch(() => []);
  if (!processes.some((argv) => argv.includes(settings))) return null;
  const status = info.status;
  return status === "idle" || status === "done" || status === "working" || status === "blocked" ? { pane: tab.pane, status } : null;
}
