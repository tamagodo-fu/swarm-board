// The `sb` command table: parse options → call an op → value (for --json) + text.
import type { ParseArgsOptionDescriptor } from "node:util";
import { SwarmBoardError, type Attachment, type HumanAction, type Priority, type StateName, type Task } from "@swarm-board/core";
import type { CliIo } from "./cli.ts";
import * as ops from "./ops.ts";
import { init } from "./init.ts";
import { backupCommands } from "./backup-commands.ts";
import { orgCommands } from "./org-commands.ts";
import * as reports from "./reports.ts";
import { initiativeCommands } from "./initiative-commands.ts";
import * as judgment from "./judgment.ts";
import { adoptRules } from "./rule-proposals.ts";
import { orgSkillExtra } from "./skills.ts";
import { defaultStateDir } from "./artifacts.ts";
import { resolve } from "node:path";
import type { SubmitClaim } from "./claims.ts";
import { chiefOfStaffCommands, CALL_ENV } from "./chief-of-staff-acts.ts";
import { execFile } from "node:child_process";
import { askAboutTask } from "./task-question.ts";
import { HELPER_KINDS, startHelper, type HelperKind, type HerdrCall } from "./helper.ts";

/** The herdr command, its reply parsed. */
const realHerdr: HerdrCall = (args) =>
  new Promise((ok, no) =>
    execFile("herdr", args, { encoding: "utf8", timeout: 30_000 }, (err, out) => (err ? no(err) : ok(out.trim() ? (JSON.parse(out) as { result?: Record<string, unknown> }) : {}))),
  );

export interface Args {
  values: Record<string, string | boolean | string[] | undefined>;
  positionals: string[];
  ctx: ops.OpsContext;
  io: CliIo;
}
export interface Result {
  value: unknown;
  text: string;
  code?: number;
}
export interface Command {
  usage: string;
  options?: Record<string, ParseArgsOptionDescriptor>;
  /** Only a person may run it (refused when SWARM_BOARD_AGENT is set; not exposed to agents over MCP by default). */
  human?: boolean;
  /** Runs without opening the ledger. */
  noLedger?: boolean;
  run(a: Args): Promise<Result>;
}

/** The predecessors an open task still waits for. */
const waitsFor = (t: Task) => (t.state.type === "completed" || t.state.type === "canceled" ? [] : t.blockedBy);
const waitNote = (t: Task) => {
  const notes = [t.resumeOn ? `${t.resumeOn} に Todo へ` : "", waitsFor(t).length ? `${waitsFor(t).join(", ")} 待ち${t.resumeAfter ? "、終われば Todo へ" : ""}` : ""].filter(Boolean);
  return notes.length ? ` (${notes.join("、")})` : "";
};
const taskLine = (t: Task) => `${t.identifier}\t${t.state.name}${waitNote(t)}\t${t.title}\n`;
const tasksOut = (tasks: Task[]): Result => ({ value: tasks, text: tasks.map(taskLine).join("") });
/** One --brief row: identifier, state, priority, project, delegate, flags (open asks, output, put off, due), title. */
const briefLine = (t: Task) => {
  const flags = [
    t.asks.some((q) => q.status === "open") ? `asks:${t.asks.filter((q) => q.status === "open").length}` : "",
    t.output ? `output${t.output.to ? `→${t.output.to}` : ""}${t.output.send ? "+send" : ""}` : "",
    t.putOffAt ? "put-off" : "",
    t.dueDate ? `due:${t.dueDate}` : "",
    t.resumeOn ? `todo-on:${t.resumeOn}` : "",
    waitsFor(t).length ? `waits:${waitsFor(t).join("+")}${t.resumeAfter ? "→todo" : ""}` : "",
  ].filter(Boolean).join(",");
  return `${t.identifier}\t${t.state.name}\tp${t.priority}\t${t.project ?? "-"}\t${t.delegate ?? "-"}\t${flags || "-"}\t${t.title}\n`;
};
/** The finished tasks a --brief list names when no state is asked for: the latest ones; `--state Done` lists them all. */
const BRIEF_FINISHED = 60;
/** The --brief text: open tasks a row each, then the finished ones (Done, Canceled) by number and title only, latest
 * first. With no --state, only the latest BRIEF_FINISHED of those, and a last line says how to list the rest, so the
 * output stays short enough to be read in one go and every task can still be found. */
const briefText = (ts: Task[], all: boolean) => {
  const ended = (t: Task) => t.state.type === "completed" || t.state.type === "canceled";
  const open = ts.filter((t) => !ended(t));
  const done = ts.filter(ended).sort((x, y) => (y.updatedAt > x.updatedAt ? 1 : y.updatedAt < x.updatedAt ? -1 : 0));
  const shown = all ? done : done.slice(0, BRIEF_FINISHED);
  const head = open.length ? "identifier\tstate\tpriority\tproject\tdelegate\tflags\ttitle\n" + open.map(briefLine).join("") : "";
  const rest = done.length - shown.length;
  const tail = done.length
    ? `${head ? "\n" : ""}finished (${done.length}${rest ? `, latest ${shown.length}` : ""}; identifier\tstate\ttitle):\n` +
      shown.map((t) => `${t.identifier}\t${t.state.name}\t${t.title}\n`).join("") +
      (rest ? `(${rest} older finished tasks: sb tasks list --brief --state Done, or sb tasks get <identifier>)\n` : "")
    : "";
  return head + tail;
};
/** A task as one row of a list to pick from: what tells tasks apart and which needs a look. `sb tasks get` has the rest. */
export const briefTask = (t: Task) => ({
  identifier: t.identifier,
  title: t.title,
  state: t.state.name,
  priority: t.priority,
  dueDate: t.dueDate,
  ...(t.resumeOn ? { resumeOn: t.resumeOn } : {}),
  ...(waitsFor(t).length ? { waitsFor: waitsFor(t) } : {}),
  project: t.project,
  initiative: t.initiative,
  delegate: t.delegate,
  labels: t.labels,
  updatedAt: t.updatedAt,
  putOff: t.putOffAt !== null,
  openAsks: t.asks.filter((q) => q.status === "open").length,
  output: t.output ? { to: t.output.to ?? null, send: !!t.output.send } : null,
});
/** The history with the handoffs (the rules handed over on every claim) said once: a later handoffs_attached keeps only
 * its lines no earlier one had, and names the seq that already has the others. Nothing else changes. */
export function historyOnce<E extends { seq: number; type: string; body: string }>(events: E[]): E[] {
  const seenAt = new Map<string, number>();
  return events.map((e) => {
    if (e.type !== "handoffs_attached" || !e.body) return e;
    const lines = e.body.split("\n");
    const fresh = lines.filter((l) => !l.trim() || !seenAt.has(l));
    const before = [...new Set(lines.filter((l) => l.trim() && seenAt.has(l)).map((l) => seenAt.get(l)!))];
    for (const l of lines) if (l.trim() && !seenAt.has(l)) seenAt.set(l, e.seq);
    if (!before.length) return e;
    const note = `(the other ${lines.length - fresh.length} lines as in seq ${before.join(", ")})`;
    const rest = fresh.join("\n").trim();
    return { ...e, body: rest ? `${rest}\n${note}` : note };
  });
}

function need(a: Args, i: number, what: string): string {
  const v = a.positionals[i];
  if (!v) throw new SwarmBoardError("validation", `missing ${what}`);
  return v;
}

const str = (a: Args, k: string) => a.values[k] as string | undefined;
const list = (a: Args, k: string) => a.values[k] as string[] | undefined;
/** `--commit` refs resolve in `--repo` (default: here); relative `--file` paths from here. */
function claimsOf(a: Args): SubmitClaim[] {
  const repo = resolve(str(a, "repo") ?? ".");
  return [
    ...(list(a, "commit") ?? []).map((ref): SubmitClaim => ({ kind: "commit", repo, ref })),
    ...(list(a, "file") ?? []).map((path): SubmitClaim => ({ kind: "file", path: resolve(path) })),
  ];
}

const stateName = ops.stateName;

const many = { type: "string", multiple: true } as const;
const one = { type: "string" } as const;
const flag = { type: "boolean" } as const;

/** `tasks block` / `tasks unblock`: the agent working on the waiting task, never the person (that is `tasks link`). */
function blockCommand(remove: boolean): Command {
  return {
    usage: remove
      ? '<EX-8> --by <EX-7> [--said "<the human\'s words>"] [--agent A] [--json]   (EX-8 no longer waits for EX-7; you take off only what you added, the rest with --said)'
      : '<EX-8> --by <EX-7> [--said "<the human\'s words>"] [--agent A] [--json]   (EX-8 waits: it is not started until EX-7 is finished; only on the task you work on)',
    options: { by: one, said: one, agent: one },
    run: async (a) => {
      const by = str(a, "by") ?? "";
      if (!by) throw new SwarmBoardError("validation", "name the task to wait for (--by)");
      return taskOut(await ops.block(a.ctx, need(a, 0, "task"), by, { remove, agent: agentOf(a), said: str(a, "said") }));
    },
  };
}
/** `tasks link` / `tasks unlink`: the person's own add and take-off. */
function linkCommand(remove: boolean): Command {
  return {
    human: true,
    usage: `<EX-8> --after <EX-7> [--json]   (${remove ? "EX-8 no longer waits for EX-7" : "EX-8 waits: it is not started until EX-7 is finished"})`,
    options: { after: one },
    run: async (a) => {
      const after = str(a, "after") ?? "";
      if (!after) throw new SwarmBoardError("validation", "name the task to wait for (--after)");
      return taskOut(await ops.block(a.ctx, need(a, 0, "task"), after, { remove }));
    },
  };
}
const agentOf = (a: Args) => ops.agentName(str(a, "agent") ?? a.io.env.SWARM_BOARD_AGENT);

/** Commands a person's own session runs too (no SWARM_BOARD_AGENT there). */
const askedAgent = (a: Args) => str(a, "agent") ?? a.io.env.SWARM_BOARD_AGENT ?? "claude-code";

function seconds(a: Args, k: string): number | undefined {
  const v = str(a, k);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new SwarmBoardError("validation", `--${k} must be seconds, got ${v}`);
  return n * 1000;
}

function parseJson(v: string, what: string): unknown {
  try {
    return JSON.parse(v);
  } catch {
    throw new SwarmBoardError("validation", `${what} is not JSON: ${v}`);
  }
}

/** A bare URL, or `{"url","title","quote"?}`. */
function attachment(v: string): Attachment {
  if (!v.trimStart().startsWith("{")) return { url: v, title: v };
  const a = parseJson(v, "--attachment") as Partial<Attachment>;
  if (typeof a.url !== "string") throw new SwarmBoardError("validation", "--attachment JSON needs a url");
  return { url: a.url, title: a.title ?? a.url, ...(a.quote ? { quote: a.quote } : {}) };
}

/** --workspace / --pane, else what herdr puts in the pane's environment. */
const herdrPlace = (a: Args): ops.HerdrPlace => ({
  herdrWorkspace: str(a, "workspace") ?? a.io.env.HERDR_WORKSPACE_ID,
  herdrPane: str(a, "pane") ?? a.io.env.HERDR_PANE_ID,
});

/** Exit codes: 0 ok, 1 error, 2 the human said no, 3 nothing to claim, 124 timed out. */
const ASK_NO = ["denied", "rejected", "canceled"];

/** The Chief of Staff's shell may not send against the org's setting: that is the human's own button. Refused here,
 * where the arguments are as the shell made them. */
function sendChoiceOf(a: Args): boolean | undefined {
  const send = ops.sendChoice(a.values);
  if (send && a.io.env[CALL_ENV]) throw new SwarmBoardError("validation", "--send is not the Chief of Staff's: the human presses 「承認して送る」 on the card");
  return send;
}

const agentCommands: Record<string, Command> = {
  claim: {
    usage: "[EX-8] [--agent A] [--ttl SEC] [--workspace W] [--pane P] [--session S] [--json]   (exit 3: nothing to claim)",
    options: { agent: one, ttl: one, workspace: one, pane: one, session: one },
    run: async (a) => {
      const r = await ops.claim(a.ctx, {
        agent: agentOf(a),
        task: a.positionals[0],
        ttlMs: seconds(a, "ttl"),
        ...herdrPlace(a),
        sessionId: str(a, "session"),
      });
      if (!r) return { value: null, text: "nothing to claim\n", code: 3 };
      const handoffs = r.handoffs.length ? `\ndecision rules:\n${r.handoffs.map((h) => `- ${h.text}\n`).join("")}` : "";
      // A session started as an earlier run, outside herdr, has to say which run it is now.
      const env = a.io.env;
      const carry = env.SWARM_BOARD_RUN && env.SWARM_BOARD_RUN !== r.run.id && !r.run.herdrPane
        ? `this is a new run: put SWARM_BOARD_RUN=${r.run.id} before the later sb commands on this task\n`
        : "";
      return { value: r, text: `${taskDetail(r.task)}lease until ${r.lease.expiresAt}\n${carry}${handoffs}` };
    },
  },
  heartbeat: {
    usage: "<EX-8> [--agent A] [--ttl SEC] [--workspace W] [--pane P] [--json]",
    options: { agent: one, ttl: one, workspace: one, pane: one },
    run: async (a) => {
      const lease = await ops.heartbeat(a.ctx, need(a, 0, "task"), agentOf(a), seconds(a, "ttl"), herdrPlace(a));
      return { value: lease, text: `lease until ${lease.expiresAt}\n` };
    },
  },
  comment: {
    usage: "<EX-8> --body TEXT|- [--agent A] [--json]   (your own task or another one of its org: what its agent needs to know. A running agent is not told; it reads it at its next start)",
    options: { agent: one, body: one },
    run: async (a) => {
      const raw = str(a, "body");
      const e = await ops.comment(a.ctx, need(a, 0, "task"), agentOf(a), raw === "-" ? await a.io.readStdin() : raw);
      return { value: e, text: `${need(a, 0, "task")}: commented as ${e.actor.name}\n` };
    },
  },
  submit: {
    usage:
      "<EX-8> [--agent A] --body TEXT|- [--to WHERE] [--send WHAT [--send-kind slack-internal|slack-external|email-internal|email-external|github|other] | --sent | --done] [--no-slack-draft WHY] [--artifact FILE|URL]… [--commit REF]… [--repo DIR] [--file PATH]… [--premise P]… [--note N] [--json]   (--commit / --file are checked; a claim that does not hold refuses the submission; --done: a chore found done or finished within the chore rules is Done without review)",
    // --effect is still parsed so it is refused with the reason, not as an unknown option.
    options: { agent: one, body: one, to: one, send: one, "send-kind": one, sent: flag, done: flag, "no-slack-draft": one, effect: many, artifact: many, commit: many, repo: one, file: many, premise: many, note: one },
    run: async (a) => {
      if (list(a, "effect")) throw new SwarmBoardError("validation", ops.NO_EFFECTS);
      const raw = str(a, "body");
      const body = raw === "-" ? await a.io.readStdin() : raw;
      const to = str(a, "to");
      const send = str(a, "send");
      if (send !== undefined && body === undefined) throw new SwarmBoardError("validation", "--send needs an output (--body)");
      const kind = str(a, "send-kind");
      if (kind !== undefined && !send) throw new SwarmBoardError("validation", "--send-kind says where --send goes: pass --send too");
      const t = await ops.submit(a.ctx, need(a, 0, "task"), agentOf(a), {
        output: body === undefined ? null : { body, ...(to ? { to } : {}), ...(send ? { send } : {}), ...(kind ? { sendKind: ops.sendKind(kind) } : {}) },
        sent: a.values.sent === true,
        done: a.values.done === true,
        noSlackDraft: str(a, "no-slack-draft"),
        premises: list(a, "premise"),
        note: str(a, "note"),
      }, { artifacts: list(a, "artifact"), stateDir: defaultStateDir(a.io.env), claims: claimsOf(a) });
      return taskOut(t);
    },
  },
  helper: {
    usage:
      "<claude|codex> --prompt TEXT|- [--model M] [--direction right|down] [--json]   (in your pane only: starts a helper session beside you, under the guard, as your run)",
    options: { prompt: one, model: one, direction: one },
    run: async (a) => {
      const kind = need(a, 0, "kind (claude or codex)");
      if (!(kind in HELPER_KINDS)) throw new SwarmBoardError("validation", `a helper is claude or codex, not ${kind}`);
      const direction = str(a, "direction") ?? "right";
      if (direction !== "right" && direction !== "down") throw new SwarmBoardError("validation", "--direction is right or down");
      const raw = str(a, "prompt") ?? "";
      const request = raw === "-" ? await a.io.readStdin() : raw;
      const env = a.io.env;
      const task = env.SWARM_BOARD_TASK ? await a.ctx.store.getTask(env.SWARM_BOARD_TASK) : null;
      if (!task || task.lease?.runId !== env.SWARM_BOARD_RUN || task.lease?.agent !== env.SWARM_BOARD_AGENT) {
        throw new SwarmBoardError("lease_not_held", `this run does not hold ${task?.identifier ?? "the task"}: only the agent working on it starts helpers`);
      }
      const started = await startHelper({
        kind: kind as HelperKind, request, task: task?.identifier ?? "", env, direction,
        stateDir: defaultStateDir(env), cwd: process.cwd(), herdr: a.io.herdr ?? realHerdr, model: str(a, "model"),
      });
      // What was asked of whom stays on the task, for the person reading its history.
      await a.ctx.store.comment(task.id, `helper(${kind})を pane ${started.pane} で起動: ${request.trim().slice(0, 300)}`, { kind: "agent", name: env.SWARM_BOARD_AGENT! });
      return { value: started, text: `helper ${kind} started in pane ${started.pane}. Read it with: herdr pane read ${started.pane} --source recent\n` };
    },
  },
  ask: {
    usage:
      '<EX-8> "question" [--option LABEL]… [--kind question|permission] [--payload JSON] [--agent A] [--timeout SEC] [--json]   (waits; exit 2: no, 124: timeout)',
    options: { agent: one, option: many, kind: one, payload: one, timeout: one },
    run: async (a) => {
      const kind = str(a, "kind") ?? "question";
      if (kind !== "question" && kind !== "permission") throw new SwarmBoardError("validation", "--kind must be question or permission");
      const payload = str(a, "payload");
      const { ask, timedOut } = await ops.ask(
        a.ctx,
        need(a, 0, "task"),
        {
          agent: agentOf(a),
          kind,
          question: a.positionals[1],
          options: list(a, "option"),
          payload: payload === undefined ? undefined : (parseJson(payload, "--payload") as Record<string, unknown>),
        },
        { timeoutMs: seconds(a, "timeout"), pollMs: a.io.pollMs },
      );
      if (timedOut) {
        a.io.stderr(`timeout: no answer yet (ask ${ask.id} stays open)\n`);
        return { value: ask, text: "", code: 124 };
      }
      const ans = ask.answer;
      const text = [ans?.text ?? ask.status, ans?.comment && ans.comment !== ans.text ? ans.comment : null].filter(Boolean).join("\n");
      return { value: ask, text: `${text}\n`, code: ASK_NO.includes(ask.status) ? 2 : 0 };
    },
  },
  handoffs: {
    usage: "<project> [--json]",
    run: async (a) => {
      const hs = await ops.handoffs(a.ctx, need(a, 0, "project"));
      return { value: hs, text: hs.map((h) => `${h.text}\n`).join("") };
    },
  },
};

const catalogCommands: Record<string, Command> = {
  "rules search": {
    usage: '"<words>" [--project P] [--limit N] [--json]',
    options: { project: one, limit: one },
    run: async (a) => {
      const limit = str(a, "limit");
      if (limit !== undefined && !(Number(limit) > 0)) throw new SwarmBoardError("validation", "--limit must be a positive number");
      const hits = await ops.rulesSearch(a.ctx, need(a, 0, "words"), { project: str(a, "project"), limit: limit ? Number(limit) : undefined });
      const line = (h: (typeof hits)[number]) =>
        h.kind === "rule" ? `rule\t${h.project}\t${h.text}\n` : `decision\t${h.task} ${h.at.slice(0, 10)}\t${h.text}\n`;
      return { value: hits, text: hits.map(line).join("") };
    },
  },
  "inbox next": {
    usage: "[--json]",
    run: async (a) => {
      const item = await ops.inboxNext(a.ctx);
      if (!item) return { value: null, text: "nothing waiting on you\n" };
      const ask = item.ask ? `\n${JSON.stringify(item.ask.payload, null, 2)}\n` : "";
      return { value: item, text: `${item.kind}\t${item.task.identifier}\t${item.task.title}\n${ask}` };
    },
  },
  "orgs list": {
    usage: "[--json]",
    run: async (a) => {
      const orgs = await ops.listOrgs(a.ctx);
      return { value: orgs, text: orgs.map((o) => `${o.key}\t${o.name}\n`).join("") };
    },
  },
  init: {
    usage:
      "[--yes] [--key KEY] [--name NAME] [--agent claude-code|codex|grok]… [--internal-domain D]… [--project-root DIR]… [--orgs-dir DIR] [--force] [--json]   (sets up an org: checks prerequisites, writes orgs/<key>/, creates it in the DB; asks what the flags leave open, --yes takes the defaults)",
    options: { yes: flag, force: flag, key: one, name: one, agent: many, "internal-domain": many, "project-root": many, "orgs-dir": one },
    human: true,
    run: async (a) => {
      const json = a.values.json === true;
      if (json && a.values.yes !== true) throw new SwarmBoardError("validation", "--json needs --yes");
      const io = { env: a.io.env, stdout: json ? () => undefined : a.io.stdout, ask: a.io.ask, nodeVersion: a.io.nodeVersion };
      const r = await init(a.ctx, io, {
        yes: a.values.yes === true,
        force: a.values.force === true,
        key: str(a, "key"),
        name: str(a, "name"),
        agents: list(a, "agent"),
        internalDomains: list(a, "internal-domain"),
        projectRoots: list(a, "project-root"),
        orgsDir: str(a, "orgs-dir"),
      });
      // The text is printed as it goes (the checks come before the questions).
      return { value: r, text: "" };
    },
  },
  "orgs create": {
    usage: "--key KEY --name NAME [--json]",
    options: { key: one, name: one },
    run: async (a) => {
      const o = await ops.createOrg(a.ctx, { key: str(a, "key") ?? "", name: str(a, "name") ?? "" });
      return { value: o, text: `${o.key}\t${o.name}\n` };
    },
  },
};

const reportCommands: Record<string, Command> = {
  kinds: {
    usage: "[--since YYYY-MM-DD] [--until YYYY-MM-DD] [--json]   (tasks per kind=… label and per source; default: the last 7 days)",
    options: { since: one, until: one },
    run: async (a) => {
      const p = reports.period(str(a, "since"), str(a, "until"));
      const { kinds, sources } = await reports.kindCounts(a.ctx, p);
      const table = (head: string, rows: Array<{ filed: number; asks: number; rejected: number; archived: number; done: number; name: string }>) => [
        `${head}\tfiled\tasks\trejected\tarchived\tdone`,
        ...rows.map((k) => [k.name, k.filed, k.asks, k.rejected, k.archived, k.done].join("\t")),
      ];
      return {
        value: { ...p, kinds, sources },
        text: [
          `${p.since} .. ${p.until}`,
          ...table("kind", kinds.map((k) => ({ ...k, name: k.kind }))),
          "",
          ...table("source", sources.map((s) => ({ ...s, name: s.source }))),
          "",
        ].join("\n"),
      };
    },
  },
  "judgment learning": {
    usage: "[--json]   (first-review outcomes and evolution proposals)",
    run: async (a) => {
      const value = await judgment.learning(a.ctx, defaultStateDir(a.io.env));
      return { value, text: JSON.stringify(value, null, 2) + "\n" };
    },
  },
  "judgment scores": {
    usage: "[--json]   (the judgement skill's latest score and trend per judgement, from activity-based evaluations)",
    run: async (a) => {
      const { rows, latest } = await judgment.scores(a.ctx, defaultStateDir(a.io.env));
      if (!latest) return { value: { rows, latest }, text: "no evaluation yet\n" };
      const fmt = (s: number | null) => (s === null ? "—" : s.toFixed(2));
      const short = (r: (typeof rows)[number]) => r.latest.score === null && (judgment.LEDGER_JUDGMENTS as readonly string[]).includes(r.judgment);
      const lines = rows.map((r) => [r.judgment, short(r) ? "件数不足" : fmt(r.latest.score), r.latest.n, r.trend.map((t) => `${t.at} ${fmt(t.score)}`).join(" → ")].join("\t"));
      return {
        value: { rows, latest: { at: latest.at, since: latest.since, until: latest.until, usage: latest.usage } },
        text: [`${latest.since} .. ${latest.until} (${latest.usage.calls} cases, $${latest.usage.costUsd})`, "judgment\tscore\tcases\ttrend", ...lines, ""].join("\n"),
      };
    },
  },
  "judgment rules": {
    usage: "<name>… [--json]   (the rules in force for the org, e.g. definition priority: its own file, else the template's)",
    run: async (a) => {
      const found = await judgment.rules(a.ctx, a.io.env, a.positionals);
      const warning = a.io.env.SWARM_BOARD_ORGS_DIR ? null : "SWARM_BOARD_ORGS_DIR is not set: the org's own rules cannot be seen; these are the template's";
      const text = [...(warning ? [`warning: ${warning}`] : []), ...found.map((r) => `# ${r.name} (${r.file})\n${r.body}\n`)].join("\n");
      return { value: { rules: found, warning }, text };
    },
  },
  "skills extra": {
    usage: "<skill name> [--json]   (the org's own additions to a shipped skill, orgs/<key>/skills/<name>/SKILL.md: follow them too, they win where the two differ)",
    run: async (a) => {
      const name = need(a, 0, "skill name");
      const org = await ops.resolveOrg(a.ctx);
      const extra = orgSkillExtra(a.io.env.SWARM_BOARD_ORGS_DIR, org.key, name);
      const warning = a.io.env.SWARM_BOARD_ORGS_DIR ? null : "SWARM_BOARD_ORGS_DIR is not set: the org's additions cannot be seen";
      const text = [...(warning ? [`warning: ${warning}`] : []), extra ? `# ${name} の Org での追記 (${extra.file})\n${extra.body}\n` : `${name}: この Org の追記は無い\n`].join("\n");
      return { value: { name, file: extra?.file ?? null, body: extra?.body ?? null, warning }, text };
    },
  },
  "rules adopt": {
    usage: "<proposal id> [--only 1,3] [--json]   (adds the decision rules of a proposal the person went ahead with; --only: those numbers)",
    options: { only: one },
    run: async (a) => {
      const only = str(a, "only")?.split(",").map(Number);
      const added = await adoptRules(a.ctx, defaultStateDir(a.io.env), need(a, 0, "proposal id"), only);
      return { value: added, text: added.map((h) => `added [${h.project}] ${h.text}\n`).join("") };
    },
  },
  "judgment apply": {
    usage: "<proposal id> [--dir DIR] [--json]   (writes the approved proposal into the org's orgs/<key>/judgment/; nothing is committed)",
    options: { dir: one },
    run: async (a) => {
      const to = str(a, "dir");
      const dir = to ? resolve(to) : undefined;
      const p = await judgment.applyProposal(a.ctx, defaultStateDir(a.io.env), need(a, 0, "proposal id"), dir);
      return { value: p, text: `applied ${p.id}: ${Object.keys(p.files).join(", ")} in ${p.dir}\n` };
    },
  },
  "intake usage": {
    usage: "[--json]   (the intakes' runs and tokens by day and source)",
    run: async (a) => {
      const days = await reports.intakeUsage(a.ctx, a.io.env.SWARM_BOARD_STATE_DIR);
      const rows = days.map((d) => [d.day, d.source, d.runs, d.empty, d.failed, d.messages, d.filed, d.resolved, d.tokens.total, d.costUsd].join("\t"));
      return { value: days, text: days.length ? ["day\tsource\truns\tempty\tfailed\tmessages\tfiled\tresolved\ttokens\tcost_usd", ...rows, ""].join("\n") : "no records yet\n" };
    },
  },
};

export const COMMANDS: Record<string, Command> = {
  ...agentCommands,
  ...catalogCommands,
  ...initiativeCommands,
  ...chiefOfStaffCommands,
  ...reportCommands,
  ...backupCommands,
  ...orgCommands,
  "tasks list": {
    usage: "[--state S]… [--project P] [--initiative KEY] [--delegate A] [--all] [--brief] [--json]   (--brief: one short row a task, for picking one; sb tasks get has the rest)",
    options: { state: many, project: one, initiative: one, delegate: one, all: { type: "boolean" }, brief: { type: "boolean" } },
    run: async (a) =>
      (a.values.brief === true ? (ts: Task[]): Result => ({ value: ts.map(briefTask), text: briefText(ts, !!list(a, "state")?.length) }) : tasksOut)(
        await ops.listTasks(a.ctx, {
          states: list(a, "state")?.map(stateName),
          project: str(a, "project"),
          initiative: str(a, "initiative"),
          delegate: str(a, "delegate"),
          includeCanceled: a.values.all === true,
        }),
      ),
  },
  "tasks create": {
    usage:
      "--title T [--state Triage|Backlog|Todo] [--description D] [--priority 0-4] [--due YYYY-MM-DD] [--project P] [--initiative KEY] [--delegate A] [--label L]… [--outcome O --acceptance C… --form F] [--attachment URL|JSON]… [--premise P]… [--parent EX-x] [--json]   (an agent's Todo needs a definition; the human's does not)",
    options: {
      title: one, state: one, description: one, priority: one, due: one, project: one, initiative: one, delegate: one,
      label: many, outcome: one, acceptance: many, form: one, premise: many, attachment: many, parent: one,
    },
    run: async (a) => {
      const state = str(a, "state");
      const t = await ops.createTask(a.ctx, {
        title: str(a, "title") ?? "",
        description: str(a, "description"),
        state: state ? (stateName(state) as ops.CreateInput["state"]) : undefined,
        priority: str(a, "priority") === undefined ? undefined : (Number(str(a, "priority")) as Priority),
        dueDate: str(a, "due"),
        project: str(a, "project"),
        initiative: str(a, "initiative"),
        delegate: str(a, "delegate"),
        labels: list(a, "label"),
        outcome: str(a, "outcome"),
        acceptance: list(a, "acceptance"),
        deliverableForm: str(a, "form"),
        premises: list(a, "premise"),
        attachments: list(a, "attachment")?.map(attachment),
        parent: str(a, "parent"),
      }, { byAgent: !!(a.io.env.SWARM_BOARD_AGENT || a.io.env[CALL_ENV]) });
      return { value: t, text: taskLine(t) };
    },
  },
  "tasks redefine": {
    usage: "<EX-8> [--outcome O] [--acceptance C]… [--form F] [--reason R] [--agent A] [--json]   (the agent holding the task rewrites its definition)",
    options: { outcome: one, acceptance: many, form: one, reason: one, agent: one },
    run: async (a) => {
      const t = await ops.redefine(a.ctx, need(a, 0, "task"), agentOf(a), {
        outcome: str(a, "outcome"),
        acceptance: list(a, "acceptance"),
        deliverableForm: str(a, "form"),
        reason: str(a, "reason"),
      });
      return { value: t, text: taskLine(t) };
    },
  },
  "tasks define": {
    usage: "<EX-8> --outcome O --acceptance C… --form F [--reason R] [--agent A] [--json]   (a definition draft for a Triage or Backlog task; the person approves it)",
    options: { outcome: one, acceptance: many, form: one, reason: one, agent: one },
    run: async (a) =>
      taskOut(
        await ops.define(a.ctx, need(a, 0, "task"), askedAgent(a), {
          outcome: str(a, "outcome"),
          acceptance: list(a, "acceptance"),
          deliverableForm: str(a, "form"),
          reason: str(a, "reason"),
        }),
      ),
  },
  "tasks priority": {
    usage: "<EX-8> 1|2|3|4 --reason R [--agent A] [--json]   (1 Urgent, 2 High, 3 Medium, 4 Low)",
    options: { reason: one, agent: one },
    run: async (a) => taskOut(await ops.prioritize(a.ctx, need(a, 0, "task"), askedAgent(a), Number(need(a, 1, "priority")), str(a, "reason"))),
  },
  "tasks project": {
    usage: "<EX-8> <folder name> [--json]   (the repository folder the task's agent works in; an agent can only fill an empty one)",
    run: async (a) => taskOut(await ops.setProject(a.ctx, need(a, 0, "task"), need(a, 1, "project"), a.io.env.SWARM_BOARD_AGENT)),
  },
  "tasks go": actCommand("go", "<EX-8> [--comment C] [--option a|0] [--ask ASK_ID] [--send | --no-send] [--json]   (approving an output with a send: --send has an agent send it, --no-send leaves it to you; default: tools.json delivery)", ops.SEND_OPTIONS),
  "tasks reject": actCommand("reject", "<EX-8> [--comment C] [--ask ASK_ID] [--json]"),
  "tasks archive": actCommand("archive", "<EX-8> [--comment C] [--json]"),
  "tasks done": actCommand("done", "<EX-8> [--comment C] [--send | --no-send] [--json]", ops.SEND_OPTIONS),
  "tasks state": {
    usage: '<EX-8> <state> --reason R [--said "<the human\'s words>"] [--until YYYY-MM-DD|none] [--after EX-7,…|none] [--agent A] [--json]   (--after, with On Hold: back to Todo when those tasks are finished, with --until too when both hold; --until, with On Hold: the day it goes back to Todo by itself; also on a task already On Hold, none takes it off. The agent holding the task moves it: On Hold/Backlog, Draft/Triage, Todo, In Progress, In Review on its own; Done, reopening or leaving Draft only with --said, quoted from the task; Archived needs no words on a task nobody holds, unless the org keeps its unassigned tasks: tools.json agentArchive)',
    options: { reason: one, said: one, agent: one, until: one, after: one },
    run: async (a) =>
      taskOut(await ops.agentMove(a.ctx, need(a, 0, "task"), stateName(need(a, 1, "state")), agentOf(a), { reason: str(a, "reason"), said: str(a, "said"), resumeOn: ops.untilDay(str(a, "until")), after: ops.afterList(str(a, "after")) })),
  },
  "tasks move": {
    human: true,
    usage: "<EX-8> <state> [--comment C] [--until YYYY-MM-DD|none] [--after EX-7,…|none] [--send | --no-send] [--json]   (--until / --after: with On Hold, what it waits for to go back to Todo; --send / --no-send: In Review → Done with a send still to do)",
    options: { comment: one, until: one, after: one, ...ops.SEND_OPTIONS },
    run: async (a) => taskOut(await ops.move(a.ctx, need(a, 0, "task"), stateName(need(a, 1, "state")), str(a, "comment"), sendChoiceOf(a), ops.untilDay(str(a, "until")), ops.afterList(str(a, "after")))),
  },
  "tasks block": blockCommand(false),
  "tasks unblock": blockCommand(true),
  "tasks link": linkCommand(false),
  "tasks unlink": linkCommand(true),
  "tasks snooze": {
    human: true,
    usage: "<EX-8> [--clear] [--comment C] [--json]",
    options: { clear: { type: "boolean" }, comment: one },
    run: async (a) => taskOut(await ops.snooze(a.ctx, need(a, 0, "task"), !!a.values.clear, str(a, "comment"))),
  },
  "tasks undo": {
    human: true,
    usage: "[--json]",
    run: async (a) => {
      const r = await ops.undo(a.ctx);
      return { value: r, text: `undid ${r.undone.type}${r.task ? ` on ${r.task.identifier} (now ${r.task.state.name})` : ""}\n` };
    },
  },
  "tasks ask": {
    human: true,
    usage: '<EX-8> "question" [--json]   (a task In Review: a copy of the agent\'s conversation answers; the task does not move)',
    run: async (a) => {
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const r = await askAboutTask({ store: a.ctx.store, task: t, question: need(a, 1, "question"), stateDir: defaultStateDir(a.io.env), env: a.io.env });
      return { value: r, text: `${r.answer}\n` };
    },
  },
  "tasks model": {
    human: true,
    usage: "<EX-8> sonnet|opus|fable [--json]   (the model of the task's next Claude Code pane; fable for explore tasks only)",
    run: async (a) => {
      const model = need(a, 1, "model");
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      if (model !== "sonnet" && model !== "opus" && !(model === "fable" && t.labels.includes("kind=explore"))) throw new SwarmBoardError("validation", `model must be sonnet or opus (fable: explore tasks only), got ${model}`);
      const e = await a.ctx.store.comment(t.id, `pane のモデル: ${model}`, undefined, { keepSend: true });
      return { value: e, text: `${t.identifier}: next pane on ${model}\n` };
    },
  },
  "tasks effort": {
    human: true,
    usage: "<EX-8> low|medium|high|xhigh [--json]   (the effort of the task's next Claude Code pane)",
    run: async (a) => {
      const effort = need(a, 1, "effort");
      if (!["low", "medium", "high", "xhigh"].includes(effort)) throw new SwarmBoardError("validation", `effort must be low, medium, high or xhigh, got ${effort}`);
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      const e = await a.ctx.store.comment(t.id, `pane の effort: ${effort}`, undefined, { keepSend: true });
      return { value: e, text: `${t.identifier}: next pane with effort ${effort}\n` };
    },
  },
  "tasks get": {
    usage: "<EX-8> [--history] [--json]   (--history: comments and what happened, oldest first)",
    options: { history: { type: "boolean" } },
    run: async (a) => {
      const t = await ops.getTask(a.ctx, need(a, 0, "task"));
      if (a.values.history !== true) return { value: t, text: taskDetail(t) };
      const history = historyOnce(await a.ctx.store.listEvents(t.id));
      const lines = history.map((e) => `${e.createdAt.slice(0, 16)}\t${e.type}\t${e.actor.name}\t${e.body}`.trimEnd());
      return { value: { ...t, history }, text: `${taskDetail(t)}\nhistory:\n${lines.join("\n")}\n` };
    },
  },
};

function taskOut(t: Task): Result {
  return { value: t, text: taskLine(t) };
}

function actCommand(action: HumanAction, usage: string, extra: Command["options"] = {}): Command {
  return {
    human: true,
    usage,
    options: { comment: one, option: one, ask: one, ...extra },
    run: async (a) =>
      taskOut(await ops.act(a.ctx, need(a, 0, "task"), action, { comment: str(a, "comment"), option: str(a, "option"), askId: str(a, "ask"), send: sendChoiceOf(a) })),
  };
}

function taskDetail(t: Task): string {
  const lines = [
    `${t.identifier}  ${t.title}`,
    `state: ${t.state.name}${t.landing ? " (landing)" : ""}  priority: ${t.priority}  project: ${t.project ?? "-"}  initiative: ${t.initiative ?? "-"}  delegate: ${t.delegate ?? "-"}`,
  ];
  if (waitNote(t)) lines.push(`waits:${waitNote(t)}`);
  if (t.description) lines.push("", t.description);
  if (t.definition) {
    lines.push("", `outcome: ${t.definition.outcome}`, `form: ${t.definition.deliverableForm}`);
    for (const c of t.definition.acceptance) lines.push(`- ${c}`);
  }
  if (t.output) lines.push("", `output${t.output.to ? ` → ${t.output.to}` : ""}:`, t.output.body);
  if (t.output?.send) {
    const head = t.sendPermitted ? "approved, send exactly this (the permission is live):"
      : t.state.name === "In Review" ? (t.sendsOnApproval === false ? "approving this output does not send (the human sends it):" : "approving this output sends:")
      : t.state.name === "Done" ? "not sent (the human sends it):"
      : "no permission to send this (do not send):";
    lines.push("", head, t.output.send);
  }
  return lines.join("\n") + "\n";
}
