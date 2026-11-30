// `sb secretary …`: what the human told the secretary to do in the message it is answering. Each write is the
// human's (actor "you"), marked as said through the secretary with the human's own words. A decision of the human's
// (go, send back, approve, done, archive) is made too when their message asks for it: --said must quote those words.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SwarmBoardError, type Priority, type Task } from "@swarm-board/core";
import { defaultStateDir } from "./artifacts.ts";
import type { Args, Command, Result } from "./commands.ts";
import * as ops from "./ops.ts";
import { systemProjectOf } from "./system-project.ts";
import { addTaskFile, chatFileAt, listTaskFiles } from "./task-files.ts";

/** The runner's call dir: `said.txt` (the human's message being answered) and `acts.jsonl` (what was written). */
export const CALL_ENV = "SWARM_BOARD_SECRETARY_CALL";
/** The label that puts a task at the head of the runner's line (see the runner's `byUrgency`). */
export const NOW_LABEL = "今すぐ";
/** A task the secretary filed from a request about swarm-board itself (`sb secretary dev`). */
export const FROM_SECRETARY_LABEL = "from-secretary";

const YOU = { kind: "human", name: "you" } as const;
const PRIORITIES: Record<string, Priority> = { none: 0, urgent: 1, high: 2, medium: 3, low: 4 };

/** The words name the task as a whole token: "EX-17" does not name EX-1. */
function names(words: string, identifier: string): boolean {
  const id = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9-])${id}(?![0-9])`, "i").test(words);
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** The human's words this write rests on; they must be in the message of this call. */
function said(a: Args): { text: string; message: string; log: (entry: Record<string, unknown>) => void } {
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
  return { text, message: message.trim(), log: (entry) => appendFileSync(join(dir, "acts.jsonl"), JSON.stringify({ ...entry, said: text }) + "\n") };
}

const mark = (words: string) => `(Chief of Staff 経由: 本人「${words}」)`;
const out = (t: Task): Result => ({ value: t, text: `${t.identifier}\t${t.state.name}\tpriority ${t.priority}\n` });

function need(a: Args, i: number, what: string): string {
  const v = a.positionals[i];
  if (!v) throw new SwarmBoardError("validation", `missing ${what}`);
  return v;
}

const SAID = { said: { type: "string" } } as const;

const CLOSED = ["Done", "Canceled"];

export const secretaryCommands: Record<string, Command> = {
  "secretary dev": {
    human: true,
    usage: '--title TEXT --said "<the human\'s words>" [--body TEXT] [--triage] [--json]   (a feature request or bug about swarm-board itself: a Todo task of the system project that starts first; --triage: unclear, wait in Triage)',
    options: { ...SAID, title: { type: "string" }, body: { type: "string" }, triage: { type: "boolean" } },
    run: async (a) => {
      const words = said(a);
      const title = squash((a.values.title as string | undefined) ?? "");
      if (!title) throw new SwarmBoardError("validation", "--title is empty");
      const org = await ops.resolveOrg(a.ctx);
      const project = systemProjectOf(a.io.env, org.key);
      const summary = ((a.values.body as string | undefined) ?? "").trim();
      // The human's whole message first; the secretary's summary is marked as its own.
      const asked = `本人の発言:\n「${words.message}」`;
      const description = summary ? `${asked}\n\nChief of Staff のまとめ:\n${summary}` : asked;
      // The same message sent again (an answer that got lost) does not file the request twice.
      const before = (await a.ctx.store.listTasks(org.id, { project })).find(
        (t) => t.title === title && t.description?.startsWith(asked) && t.labels.includes(FROM_SECRETARY_LABEL) && !CLOSED.includes(t.state.name),
      );
      if (before) {
        words.log({ command: "dev", task: before.identifier });
        return { value: before, text: `${before.identifier}\talready filed (${before.state.name})\n` };
      }
      const triage = a.values.triage === true;
      const made = await a.ctx.store.createTask(
        org.id,
        {
          title,
          description,
          project,
          labels: ["system-feedback", FROM_SECRETARY_LABEL, ...(triage ? [] : [NOW_LABEL])],
          ...(triage
            ? {}
            : {
                state: "Todo" as const,
                priority: 1 as const,
                definition: {
                  outcome: title,
                  acceptance: ["agent が確かめる: 本人の要望のとおりに直り、型検査と試験が通る", "人が判断する: 要望の受け取り方が本人の意図に合っているか"],
                  deliverableForm: "swarm-board の変更(commit)と、何をどう変えたか・反映に要る操作の報告",
                },
              }),
        },
        YOU,
      );
      await a.ctx.store.comment(made.id, `${triage ? "要望を Triage に置く" : "要望を受けて、定義の承認を待たずに Todo にし、今すぐ起こす"} ${mark(words.text)}`, YOU);
      words.log({ command: "dev", task: made.identifier });
      const next = triage ? "Triage に置いた(起動しない)" : `runner の次の確認で、空きがあれば herdr の workspace swarm-board の tab「${made.identifier}」に dev が起きる`;
      return { value: made, text: `${made.identifier}\t${made.state.name}\t${next}\n` };
    },
  },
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
  "secretary attach": {
    human: true,
    usage: '<EX-8> <file> --said "<the human\'s words>" [--json]   (copies a file the human gave in the conversation, by the path you were given, onto the task\'s files)',
    options: SAID,
    run: async (a) => {
      const words = said(a);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const path = need(a, 1, "file");
      const org = await ops.resolveOrg(a.ctx);
      if (t.orgId !== org.id) throw new SwarmBoardError("cross_org", `${t.identifier} belongs to another org`);
      const stateDir = defaultStateDir(a.io.env);
      const given = chatFileAt(stateDir, org.id, path);
      if (!given) throw new SwarmBoardError("validation", `${path}: not a file given in this org's conversation`);
      const kept = addTaskFile(stateDir, t.id, given.file.title, given.body);
      const at = listTaskFiles(stateDir, t.id).find((f) => f.name === kept.name)!.path;
      await a.ctx.store.comment(t.id, `ファイルを添付: ${kept.title}(${at})\n${mark(words.text)}`, YOU);
      words.log({ command: "attach", task: t.identifier, file: kept.title });
      return { value: kept, text: `${t.identifier}: attached ${kept.title}\n` };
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
