// `sb chief-of-staff …`: what the human told the Chief of Staff to do in the message it is answering. Each write is the
// human's (actor "you"), marked as said through the Chief of Staff with the human's own words. A decision of the human's
// (go, send back, approve, done, archive) is made too when their message asks for it: --said must quote those words.
// Only a comment can also be the Chief of Staff's own: without --said, in its own name.
import { defaultDelegate } from "./default-delegate.ts";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ALL_ORGS, SwarmBoardError, type Priority, type Task } from "@swarm-board/core";
import { defaultStateDir } from "./artifacts.ts";
import type { Args, Command, Result } from "./commands.ts";
import * as ops from "./ops.ts";
import { systemProjectOf } from "./system-project.ts";
import { addTaskFile, chatFileAt, listTaskFiles } from "./task-files.ts";

/** The runner's call dir: `said.txt` (the human's message being answered) and `acts.jsonl` (what was written). */
export const CALL_ENV = "SWARM_BOARD_CHIEF_OF_STAFF_CALL";
/** The label that puts a task at the head of the runner's line (see the runner's `byUrgency`). */
export const NOW_LABEL = "今すぐ";
/** A task the Chief of Staff filed from a request about swarm-board itself (`sb chief-of-staff dev`). */
export const FROM_CHIEF_OF_STAFF_LABEL = "from-chief-of-staff";
/** Something to do on the person's machine that the Chief of Staff's shell may not: a worker does it in a pane of its
 * own, started even when every slot is taken (the person is waiting). */
export const ERRAND_LABEL = "代行";

const YOU = { kind: "human", name: "you" } as const;
const CHIEF_OF_STAFF = { kind: "agent", name: "chief-of-staff" } as const;
const PRIORITIES: Record<string, Priority> = { none: 0, urgent: 1, high: 2, medium: 3, low: 4 };

/** The task numbers of `identifier`'s org written in the words, as whole tokens ("EX-17" is not EX-1). */
function numbersIn(words: string, identifier: string): string[] {
  const key = identifier.slice(0, identifier.lastIndexOf("-"));
  return [...words.matchAll(new RegExp(`(?<![A-Za-z0-9-])${key}-[0-9]+`, "gi"))].map((m) => m[0].toUpperCase());
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

function callDir(a: Args): string {
  const dir = a.io.env[CALL_ENV];
  if (!dir) throw new SwarmBoardError("validation", "sb chief-of-staff runs only inside a Chief of Staff call (no message from the human to act on)");
  return dir;
}

/** What was written, for the runner to check the reply against. */
const logAct = (dir: string, entry: Record<string, unknown>) => appendFileSync(join(dir, "acts.jsonl"), JSON.stringify(entry) + "\n");

/** The human's words this write rests on; they must be in the message of this call. */
function said(a: Args): { text: string; message: string; log: (entry: Record<string, unknown>) => void } {
  const dir = callDir(a);
  let message: string;
  try {
    message = readFileSync(join(dir, "said.txt"), "utf8");
  } catch {
    throw new SwarmBoardError("validation", "no message from the human in this call");
  }
  const text = squash((a.values.said as string | undefined) ?? "");
  if (text.length < 2) throw new SwarmBoardError("validation", "--said: quote the human's words that ask for this");
  if (!squash(message).includes(text)) throw new SwarmBoardError("validation", `--said "${text}" is not in the human's message`);
  return { text, message: message.trim(), log: (entry) => logAct(dir, { ...entry, said: text }) };
}

const mark = (words: string, note = "") => `(Chief of Staff 経由: 本人「${words}」${note})`;

/**
 * The mark of a decision on `identifier`. Which task words without a number mean is the Chief of Staff's reading of the
 * conversation, and the mark says so. Quoted words that name other tasks only are about those.
 */
function markFor(words: string, identifier: string): string {
  const numbers = numbersIn(words, identifier);
  if (numbers.includes(identifier.toUpperCase())) return mark(words);
  if (numbers.length) {
    throw new SwarmBoardError("validation", `the quoted words name ${numbers.join(", ")}, not ${identifier}: if the human also asked for ${identifier}, quote in --said the words that ask for it`);
  }
  return mark(words, " 番号の指定なし。対象は Chief of Staff が会話から特定");
}
const out = (t: Task): Result => ({ value: t, text: `${t.identifier}\t${t.state.name}\tpriority ${t.priority}\n` });

function need(a: Args, i: number, what: string): string {
  const v = a.positionals[i];
  if (!v) throw new SwarmBoardError("validation", `missing ${what}`);
  return v;
}

const SAID = { said: { type: "string" } } as const;

const CLOSED = ["Done", "Canceled"];

export const chiefOfStaffCommands: Record<string, Command> = {
  "chief-of-staff dev": {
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
      // The human's whole message first; the Chief of Staff's summary is marked as its own.
      const asked = `本人の発言:\n「${words.message}」`;
      const description = summary ? `${asked}\n\nChief of Staff のまとめ:\n${summary}` : asked;
      // The same message sent again (an answer that got lost) does not file the request twice.
      const before = (await a.ctx.store.listTasks(org.id, { project })).find(
        (t) => t.title === title && t.description?.startsWith(asked) && t.labels.includes(FROM_CHIEF_OF_STAFF_LABEL) && !CLOSED.includes(t.state.name),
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
          labels: ["system-feedback", FROM_CHIEF_OF_STAFF_LABEL, ...(triage ? [] : [NOW_LABEL])],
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
  "chief-of-staff delegate": {
    human: true,
    usage: '--title TEXT --said "<the human\'s words>" [--body TEXT] [--json]   (something the human asks now that the Chief of Staff cannot do itself, e.g. open a file or show it on localhost: a worker does it in a pane of its own)',
    options: { ...SAID, title: { type: "string" }, body: { type: "string" } },
    run: async (a) => {
      const words = said(a);
      const title = squash((a.values.title as string | undefined) ?? "");
      if (!title) throw new SwarmBoardError("validation", "--title is empty");
      const org = await ops.resolveOrg(a.ctx);
      const summary = ((a.values.body as string | undefined) ?? "").trim();
      const asked = `本人の発言:\n「${words.message}」`;
      const description = summary ? `${asked}\n\nChief of Staff のまとめ:\n${summary}` : asked;
      // Only while it has not run to its end: "open it again" later is a new errand.
      const before = (await a.ctx.store.listTasks(org.id, { states: ["Todo", "In Progress"] })).find(
        (t) => t.title === title && t.description?.startsWith(asked) && t.labels.includes(ERRAND_LABEL),
      );
      if (before) {
        words.log({ command: "delegate", task: before.identifier });
        return { value: before, text: `${before.identifier}\talready filed (${before.state.name})\n` };
      }
      const made = await a.ctx.store.createTask(
        org.id,
        {
          title,
          description,
          labels: [ERRAND_LABEL, NOW_LABEL],
          delegate: defaultDelegate(a.io.env, org.key),
          state: "Todo",
          priority: 1,
          definition: { outcome: title, acceptance: ["agent が確かめる: 本人の頼んだことができている"], deliverableForm: "何をしたかの短い報告(URL や止め方があれば添える)" },
        },
        YOU,
      );
      await a.ctx.store.comment(made.id, `worker に任せる ${mark(words.text)}`, YOU);
      words.log({ command: "delegate", task: made.identifier });
      return { value: made, text: `${made.identifier}\t${made.state.name}\trunner の次の確認で herdr の workspace swarm-board の tab「${made.identifier}」に worker が起きる\n` };
    },
  },
  "chief-of-staff move": {
    human: true,
    usage: '<EX-8> <state> --said "<the human\'s words>" [--comment C] [--until YYYY-MM-DD|none] [--after EX-7,…|none] [--no-send] [--json]   (--after, with On Hold: back to Todo when those tasks are finished; --until, with On Hold: the day it goes back to Todo by itself; any state, the human\'s decisions too: go, approve, send back, done, archive; the words need no task number: pick the task the conversation is about; approving an output with a send follows tools.json delivery; --no-send when they say not to send it. Sending against the setting is the human\'s own button on the card)',
    options: { ...SAID, comment: { type: "string" }, until: { type: "string" }, after: { type: "string" }, "no-send": { type: "boolean" } },
    run: async (a) => {
      const words = said(a);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const to = ops.stateName(need(a, 1, "state"));
      const marked = markFor(words.text, t.identifier);
      const extra = ((a.values.comment as string | undefined) ?? "").trim();
      const moved = await ops.move(a.ctx, t.identifier, to, [extra, marked].filter(Boolean).join("\n"), a.values["no-send"] === true ? false : undefined, ops.untilDay(a.values.until as string | undefined), ops.afterList(a.values.after as string | undefined));
      words.log({ command: "move", task: t.identifier, from: t.state.name, to });
      return out(moved);
    },
  },
  "chief-of-staff snooze": {
    human: true,
    usage: '<EX-8> --said "<the human\'s words>" [--clear] [--json]   (後回し: the task goes to the end of the Inbox and the runner\'s line; --clear takes it back)',
    options: { ...SAID, clear: { type: "boolean" } },
    run: async (a) => {
      const words = said(a);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const updated = await ops.snooze(a.ctx, t.identifier, a.values.clear === true, markFor(words.text, t.identifier));
      words.log({ command: "snooze", task: t.identifier });
      return out(updated);
    },
  },
  "chief-of-staff answer": {
    human: true,
    usage: '<EX-8> --said "<the human\'s words>" [--option a|0] [--comment C] [--json]   (the answer to the question the agent waits on: the picked option, else --comment, else the quoted words; never a permission)',
    options: { ...SAID, option: { type: "string" }, comment: { type: "string" } },
    run: async (a) => {
      const words = said(a);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const marked = markFor(words.text, t.identifier);
      const ask = t.state.name === "In Progress" ? t.asks.find((x) => x.status === "open" && x.kind === "question" && !x.payload.paneDialog) : undefined;
      if (!ask) throw new SwarmBoardError("invalid_transition", `${t.identifier} has no open question to answer (a permission, or a dialog of its pane, is the human's to allow, on its card)`);
      const option = ops.optionIndex(a.values.option as string | undefined);
      const comment = ((a.values.comment as string | undefined) ?? "").trim() || (option === undefined ? words.text : undefined);
      const answered = await a.ctx.store.act(t.id, "go", { comment, option, askId: ask.id });
      await a.ctx.store.comment(t.id, `質問に回答 ${marked}`, YOU, { keepSend: true });
      words.log({ command: "answer", task: t.identifier });
      return out(answered);
    },
  },
  "chief-of-staff comment": {
    human: true,
    usage: '<EX-8> --body TEXT [--said "<the human\'s words>"] [--json]   (with --said it is the human\'s comment, without it your own)',
    options: { ...SAID, body: { type: "string" } },
    run: async (a) => {
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const body = ((a.values.body as string | undefined) ?? "").trim();
      if (!body) throw new SwarmBoardError("validation", "--body is empty");
      if (a.values.said === undefined) {
        const dir = callDir(a);
        const org = await ops.resolveOrg(a.ctx);
        if (org.key !== ALL_ORGS && t.orgId !== org.id) throw new SwarmBoardError("cross_org", `${t.identifier} belongs to another org`);
        const own = await a.ctx.store.comment(t.id, body, CHIEF_OF_STAFF);
        logAct(dir, { command: "comment", task: t.identifier, own: true });
        return { value: own, text: `${t.identifier}: commented as ${own.actor.name}\n` };
      }
      const words = said(a);
      const e = await a.ctx.store.comment(t.id, `${body}\n${mark(words.text)}`, YOU);
      words.log({ command: "comment", task: t.identifier });
      return { value: e, text: `${t.identifier}: commented\n` };
    },
  },
  "chief-of-staff attach": {
    human: true,
    usage: '<EX-8> <file> --said "<the human\'s words>" [--json]   (copies a file the human gave in the conversation, by the path you were given, onto the task\'s files)',
    options: SAID,
    run: async (a) => {
      const words = said(a);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const path = need(a, 1, "file");
      const org = await ops.resolveOrg(a.ctx);
      if (org.key !== ALL_ORGS && t.orgId !== org.id) throw new SwarmBoardError("cross_org", `${t.identifier} belongs to another org`);
      const stateDir = defaultStateDir(a.io.env);
      // Given in the conversation over every org, or in that of the task's own.
      const given = chatFileAt(stateDir, org.id, path) ?? chatFileAt(stateDir, t.orgId, path);
      if (!given) throw new SwarmBoardError("validation", `${path}: not a file given in this org's conversation`);
      const kept = addTaskFile(stateDir, t.id, given.file.title, given.body);
      const at = listTaskFiles(stateDir, t.id).find((f) => f.name === kept.name)!.path;
      await a.ctx.store.comment(t.id, `ファイルを添付: ${kept.title}(${at})\n${mark(words.text)}`, YOU, { keepSend: true });
      words.log({ command: "attach", task: t.identifier, file: kept.title });
      return { value: kept, text: `${t.identifier}: attached ${kept.title}\n` };
    },
  },
  "chief-of-staff priority": {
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
      await a.ctx.store.comment(t.id, `優先度 ${t.priority} → ${priority} ${mark(words.text)}`, YOU, { keepSend: true });
      words.log({ command: "priority", task: t.identifier, from: t.priority, to: priority });
      return out(updated);
    },
  },
  "chief-of-staff project": {
    human: true,
    usage: '<EX-8> <folder name> --said "<the human\'s words>" [--json]   (set or change the repository folder a task works in)',
    options: SAID,
    run: async (a) => {
      const words = said(a);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const updated = await ops.setProject(a.ctx, t.identifier, need(a, 1, "project"), undefined);
      await a.ctx.store.comment(t.id, `project ${t.project ?? "なし"} → ${updated.project} ${mark(words.text)}`, YOU, { keepSend: true });
      words.log({ command: "project", task: t.identifier, from: t.project, to: updated.project });
      return out(updated);
    },
  },
  "chief-of-staff now": {
    human: true,
    usage: '<EX-8> --said "<the human\'s words>" [--json]   (今すぐ進めて: a Todo or sent-back task goes to the head of the runner\'s line, Urgent)',
    options: SAID,
    run: async (a) => {
      const words = said(a);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      // What they ask for is already so: no failure to report back to them.
      if (t.lease) return { value: t, text: `${t.identifier}\talready running (${t.lease.agent}): nothing to start\n` };
      const updated = await a.ctx.store.updateTask(t.id, nowPatch(t), YOU);
      await a.ctx.store.comment(t.id, `今すぐ進める(次の tick で最初に起動) ${mark(words.text)}`, YOU, { keepSend: true });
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
  if (t.state.name === "In Review") {
    return `${t.identifier} waits on the human's review. If their words ask for changes, send it back (chief-of-staff move ${t.identifier} "In Progress" --comment "<what to change>"); if their words do not say whether to send it back or approve it, ask them`;
  }
  return `${t.identifier} is ${t.state.name}: move it to Todo first`;
}
