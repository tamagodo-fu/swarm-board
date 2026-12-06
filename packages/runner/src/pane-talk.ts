// What the person types straight into a task's pane, and the agent's answer, become comments on the task, so the
// history can be followed from the board. Read from the Claude Code session of each run (as run-outputs.ts does),
// which also covers panes that were already open. Codex and Grok panes are not read.
import { statSync } from "node:fs";
import type { Store, TaskEvent } from "@swarm-board/core";
import { transcriptPath } from "./run-outputs.ts";
import { oldestTranscriptLines } from "./transcript-lines.ts";

/** Only runs that ended, and words said, this recently are copied. */
const WINDOW_MS = 24 * 3600_000;
/** Words typed this long after the same comment was written are that comment, delivered to the pane by swarm-board. */
const DELIVERY_MS = 3600_000;

const HEAD = { human: "pane での発言", agent: "pane での返答" } as const;

export const isPaneTalk = (body: string): boolean => body.startsWith(`${HEAD.human}\n`) || body.startsWith(`${HEAD.agent}\n`);

/** Words typed into a pane that are not the person's: the runner's first and resume prompts, late answers and
 * nudges, and Claude Code's own command lines. */
const MACHINE = /^(You are working on swarm-board task |swarm-board task \S+ was started again|swarm-board: the human |swarm-board の runner より|<(local-command|command-|bash-))/;

interface Entry {
  type?: string;
  timestamp?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  promptSource?: string;
  origin?: { kind?: string };
  message?: { id?: string; content?: unknown; stop_reason?: string };
  attachment?: { type?: string; commandMode?: string; prompt?: unknown; origin?: { kind?: string } };
}

interface Said {
  who: "human" | "agent";
  text: string;
  at: string;
}

type Block = { type?: string; text?: string };

function textOf(content: unknown): string {
  const text = typeof content === "string" ? content : Array.isArray(content) ? (content as Block[]).flatMap((b) => (b.type === "text" ? [b.text ?? ""] : [])).join("\n") : "";
  // Claude Code wraps what was pasted (also what herdr types in) in these tags.
  return text.replace(/<\/?pasted_content[^>]*>/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** The person's recent words and the final answer of each turn they spoke in, oldest first. */
async function talkIn(lines: AsyncIterable<string>, since: number, delivered: (text: string, at: string) => boolean): Promise<Said[]> {
  const out: Said[] = [];
  let last: Said | undefined;
  const say = (said: Said) => {
    last = Date.parse(said.at) < since ? undefined : said;
    if (last) out.push(last);
  };
  let awaiting = false;
  let answerId: string | undefined;
  for await (const line of lines) {
    let e: Entry;
    try {
      e = JSON.parse(line) as Entry;
    } catch {
      continue; // a line being written, or empty
    }
    if (e.isSidechain || e.isMeta || e.isCompactSummary || !e.timestamp) continue;
    const at = e.timestamp;
    const hear = (content: unknown): boolean => {
      const text = textOf(content);
      if (!text || MACHINE.test(text) || delivered(text, at)) return false;
      say({ who: "human", text, at });
      return true;
    };
    const a = e.attachment;
    if (a?.type === "queued_command") {
      // Typed while the agent worked: the turn goes on and answers it.
      if (a.commandMode === "prompt" && a.origin?.kind === "human" && hear(a.prompt)) awaiting = true;
    } else if (e.type === "user") {
      const content = e.message?.content;
      if (Array.isArray(content) && (content as Block[]).every((b) => b.type === "tool_result")) continue;
      // Anything else starts another turn (or interrupts this one).
      awaiting = e.origin?.kind === "human" && e.promptSource !== "sdk" && hear(content);
    } else if (e.type === "assistant" && e.message?.stop_reason === "end_turn") {
      const text = textOf(e.message.content);
      if (!text) continue;
      if (awaiting) say({ who: "agent", text, at });
      // One message can be written as several lines.
      else if (last?.who === "agent" && e.message.id === answerId) {
        last = { ...last, text: `${last.text}\n${text}` };
        out[out.length - 1] = last;
      } else continue;
      awaiting = false;
      answerId = e.message.id;
    }
  }
  return out;
}

const key = (at: string, body: string) => `${new Date(at).toISOString()}\n${body}`;

export function createPaneTalk(store: Store, opts: { claudeProjectsDir: string; now: () => Date }) {
  /** Size of each transcript when last read: an unchanged one is not read again. */
  const read = new Map<string, number>();

  return {
    /** Returns the identifiers of the tasks that got comments. */
    async tick(orgId: string): Promise<string[]> {
      const since = opts.now().getTime() - WINDOW_MS;
      const copied: string[] = [];
      for (const task of await store.listTasks(orgId, { includeCanceled: true })) {
        const runs = task.runs.filter((r) => r.agent === "claude-code" && r.sessionId && (!r.endedAt || Date.parse(r.endedAt) >= since));
        for (const sessionId of new Set(runs.map((r) => r.sessionId!))) {
          const path = transcriptPath(opts.claudeProjectsDir, sessionId);
          if (!path) continue;
          const { size } = statSync(path);
          const seen = `${task.id}:${path}`;
          if (read.get(seen) === size) continue;

          const events: TaskEvent[] = await store.listEvents(task.id);
          const comments = events.filter((e) => e.type === "comment");
          const have = new Set(comments.map((e) => key(e.createdAt, e.body)));
          const elsewhere = comments.filter((e) => e.actor.kind === "human" && !isPaneTalk(e.body));
          const delivered = (text: string, at: string) =>
            elsewhere.some((e) => e.body.trim() === text && Math.abs(Date.parse(at) - Date.parse(e.createdAt)) <= DELIVERY_MS);

          for (const said of await talkIn(oldestTranscriptLines(path, size), since, delivered)) {
            const body = `${HEAD[said.who]}\n${said.text}`;
            if (have.has(key(said.at, body))) continue;
            const actor = said.who === "human" ? ({ kind: "human", name: "you" } as const) : ({ kind: "agent", name: "claude-code" } as const);
            await store.comment(task.id, body, actor, { createdAt: said.at });
            have.add(key(said.at, body));
            if (!copied.includes(task.identifier)) copied.push(task.identifier);
          }
          read.set(seen, size);
        }
      }
      return copied;
    },
  };
}
