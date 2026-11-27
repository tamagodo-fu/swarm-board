// `sb secretary …`: what the human told the secretary to do in the message it is answering. Each write is the
// human's (actor "you"), marked as said through the secretary with the human's own words. A decision of the human's
// (go, send back, approve, done, archive) is made too when their message asks for it: --said must quote those words.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SwarmBoardError, type Priority, type Task } from "@swarm-board/core";
import type { Args, Command, Result } from "./commands.ts";
import * as ops from "./ops.ts";

/** The runner's call dir: `said.txt` (the human's message being answered) and `acts.jsonl` (what was written). */
export const CALL_ENV = "SWARM_BOARD_SECRETARY_CALL";
/** The label that puts a task at the head of the runner's line (see the runner's `byUrgency`). */
export const NOW_LABEL = "今すぐ";

const YOU = { kind: "human", name: "you" } as const;
const PRIORITIES: Record<string, Priority> = { none: 0, urgent: 1, high: 2, medium: 3, low: 4 };

/** The words name the task as a whole token: "DEN-17" does not name DEN-1. */
function names(words: string, identifier: string): boolean {
  const id = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9-])${id}(?![0-9])`, "i").test(words);
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** The human's words this write rests on; they must be in the message of this call. */
function said(a: Args): { text: string; log: (entry: Record<string, unknown>) => void } {
  const dir = a.io.env[CALL_ENV];
  if (!dir) throw new SwarmBoardError("validation", "sb secretary runs only inside a secretary call (no message from the human to act on)");
  let message: string;
  try {
    message = readFileSync(join(dir, "said.txt"), "utf8");
  } catch {
    throw new SwarmBoardError("validation", "no message from the human in this call");
  }
  const text = squash((a.values.said as string | undefined) ?? "");
  if (text.length < 2) throw new SwarmBoardError("validation", "--said: quote the human's words that ask for this");
  if (!squash(message).includes(text)) throw new SwarmBoardError("validation", `--said "${text}" is not in the human's message`);
  return { text, log: (entry) => appendFileSync(join(dir, "acts.jsonl"), JSON.stringify({ ...entry, said: text }) + "\n") };
}

const mark = (words: string) => `(秘書経由: 本人「${words}」)`;
const out = (t: Task): Result => ({ value: t, text: `${t.identifier}\t${t.state.name}\tpriority ${t.priority}\n` });

function need(a: Args, i: number, what: string): string {
  const v = a.positionals[i];
  if (!v) throw new SwarmBoardError("validation", `missing ${what}`);
  return v;
}

const SAID = { said: { type: "string" } } as const;

export const secretaryCommands: Record<string, Command> = {
  "secretary move": {
    human: true,
    usage: '<EX-8> <state> --said "<the human\'s words>" [--comment C] [--json]   (any state, the human\'s decisions too: go, approve, send back, done, archive; --said must name the task, e.g. "EX-8 承認して")',
    options: { ...SAID, comment: { type: "string" } },
    run: async (a) => {
      const words = said(a);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const to = ops.stateName(need(a, 1, "state"));
      // Every move rests on words that name this task, so words about one task cannot move another (decisions included,
      // and no chain of moves gets around it).
      if (!names(words.text, t.identifier)) {
        throw new SwarmBoardError("validation", `moving ${t.identifier} needs the human's words to name it: --said must quote words that name ${t.identifier}`);
      }
      const extra = ((a.values.comment as string | undefined) ?? "").trim();
      const moved = await ops.move(a.ctx, t.identifier, to, [extra, mark(words.text)].filter(Boolean).join("\n"));
      words.log({ command: "move", task: t.identifier, from: t.state.name, to });
      return out(moved);
    },
  },
  "secretary comment": {
    human: true,
    usage: '<EX-8> --body TEXT --said "<the human\'s words>" [--json]',
    options: { ...SAID, body: { type: "string" } },
    run: async (a) => {
      const words = said(a);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const body = ((a.values.body as string | undefined) ?? "").trim();
      if (!body) throw new SwarmBoardError("validation", "--body is empty");
      const e = await a.ctx.store.comment(t.id, `${body}\n${mark(words.text)}`, YOU);
      words.log({ command: "comment", task: t.identifier });
      return { value: e, text: `${t.identifier}: commented\n` };
    },
  },
  "secretary priority": {
    human: true,
    usage: '<EX-8> urgent|high|medium|low|none|0-4 --said "<the human\'s words>" [--json]',
    options: SAID,
    run: async (a) => {
      const words = said(a);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const raw = need(a, 1, "priority").toLowerCase();
      const priority = PRIORITIES[raw] ?? (/^[0-4]$/.test(raw) ? (Number(raw) as Priority) : undefined);
      if (priority === undefined) throw new SwarmBoardError("validation", `priority must be urgent, high, medium, low, none or 0-4, got ${raw}`);
      const updated = await a.ctx.store.updateTask(t.id, { priority }, YOU);
      await a.ctx.store.comment(t.id, `優先度 ${t.priority} → ${priority} ${mark(words.text)}`, YOU);
      words.log({ command: "priority", task: t.identifier, from: t.priority, to: priority });
      return out(updated);
    },
  },
  "secretary now": {
    human: true,
    usage: '<EX-8> --said "<the human\'s words>" [--json]   (今すぐ進めて: a Todo or sent-back task goes to the head of the runner\'s line, Urgent)',
    options: SAID,
    run: async (a) => {
      const words = said(a);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const updated = await a.ctx.store.updateTask(t.id, nowPatch(t), YOU);
      await a.ctx.store.comment(t.id, `今すぐ進める(次の tick で最初に起動) ${mark(words.text)}`, YOU);
      words.log({ command: "now", task: t.identifier, state: t.state.name });
      return out(updated);
    },
  },
};

/** 今すぐ進める: a Todo or sent-back task that waits to start gets 「今すぐ」 and Urgent (refused for any other). */
export function nowPatch(t: Task): { priority: Priority; labels: string[] } {
  const waits = t.state.name === "Todo" || (t.state.name === "In Progress" && !t.lease && !t.heldByHand);
  if (!waits) throw new SwarmBoardError("invalid_transition", notWaiting(t));
  return { priority: 1, labels: t.labels.includes(NOW_LABEL) ? t.labels : [...t.labels, NOW_LABEL] };
}

function notWaiting(t: Task): string {
  if (t.lease) return `${t.identifier} is already running (${t.lease.agent})`;
  if (t.state.name === "In Review") return `${t.identifier} waits on the human's decision in the Inbox`;
  return `${t.identifier} is ${t.state.name}: move it to Todo first`;
}
