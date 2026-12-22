import { statSync } from "node:fs";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { addChatFile, askAboutTask, defaultStateDir, addTaskFile, arrangedInbox, chiefOfStaffStatePath, listChatFiles, listTaskFiles, MESSAGE_ID, nowPatch, queuePath, readChatFile, readStartQueue, readTaskFile, removeTaskFile, startLine, startStatus, TASK_FILE_MAX_BYTES, wakeRunner, type TaskFile } from "@swarm-board/cli";
import { answerOpenAsk, ASK_NOTICE, createChiefOfStaffIntake, createMessageSink, EFFORT_LINE, MODEL_LINE, SEND_REVOKED_NOTICE } from "@swarm-board/runner";
import { ALL_ORGS, attention, conversationOf, SwarmBoardError, reportWeekOf, type ErrorCode, type HumanAction, type InitiativeInput, type InitiativeUpdateInput, type Org, type Store, type Task } from "@swarm-board/core";
import { readArtifact } from "./artifacts.ts";
import { Live } from "./live.ts";
import { newMessage, type Delivery, type MessageSink, type MessageTarget, type OutgoingMessage } from "./messages.ts";
import { pulse } from "./pulse.ts";

export interface AppOptions {
  store: Store;
  /** Takes messages for a task to its agent. Default: the runner's sink (herdr), when `env` and `stateDir` are given;
   * with neither, they stay in the ledger only. The Chief of Staff reads the conversation itself (the runner wakes it). */
  sink?: MessageSink;
  /** Environment with `herdr` on PATH, for the default sink. */
  env?: Record<string, string | undefined>;
  /** Change-feed polling interval, ms. Default 1000. */
  pollMs?: number;
  /** `<stateDir>/artifacts`: the files agents attached to their outputs, one folder per task. Omit to serve none. */
  artifactsDir?: string;
  /** The runner's state dir: its `queue/<org>.json` says what started and what waits. Omit to know none. */
  stateDir?: string;
}

const HUMAN = { kind: "human", name: "you" } as const;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

const STATUS: Record<ErrorCode, 400 | 404 | 409> = {
  not_found: 404,
  validation: 400,
  missing_definition: 400,
  cross_org: 400,
  invalid_transition: 409,
  blocked: 409,
  lease_held: 409,
  lease_not_held: 409,
  conflict: 409,
  nothing_to_undo: 409,
  cannot_undo: 409,
};

const ACTIONS: HumanAction[] = ["go", "reject", "archive", "done"];

export const bad = (message: string): never => {
  throw new SwarmBoardError("validation", message);
};

async function body(c: Context): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (!text) return {};
  try {
    const v: unknown = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // fall through
  }
  return bad("body must be a JSON object");
}

const optBool = (v: unknown, name: string): boolean | undefined =>
  v === undefined || v === null ? undefined : typeof v === "boolean" ? v : bad(`${name} must be true or false`);

const optString = (v: unknown, name: string): string | undefined =>
  v === undefined || v === null ? undefined : typeof v === "string" ? v : bad(`${name} must be a string`);

const STATUSES = ["Planned", "Proposed", "Active", "Completed", "Canceled"];
const HEALTHS = ["onTrack", "atRisk", "offTrack"];
const TEXT_FIELDS = ["name", "description", "owner"] as const;
const NULLABLE_FIELDS = ["owner", "targetDate", "parentKey"] as const;

/** The initiative fields present in a request body; null clears a field that may be empty. */
function initiativeFields(b: Record<string, unknown>): Partial<InitiativeInput> {
  const out: Record<string, unknown> = {};
  for (const f of [...TEXT_FIELDS, "targetDate", "parentKey", "status"] as const) {
    if (b[f] === undefined) continue;
    const empty = b[f] === null && (NULLABLE_FIELDS as readonly string[]).includes(f);
    if (!empty && typeof b[f] !== "string") bad(`${f} must be a string`);
    out[f] = b[f];
  }
  if (out.status !== undefined && !STATUSES.includes(out.status as string)) bad(`status must be one of ${STATUSES.join(", ")}`);
  if (b.projects !== undefined) {
    if (!Array.isArray(b.projects) || !b.projects.every((p) => typeof p === "string")) bad("projects must be a list of project names");
    out.projects = b.projects;
  }
  return out;
}

function health(v: unknown): InitiativeUpdateInput["health"] | undefined {
  if (v === undefined) return undefined;
  return HEALTHS.includes(v as string) ? (v as InitiativeUpdateInput["health"]) : bad(`health must be one of ${HEALTHS.join(", ")}`);
}

export interface App extends Hono {
  /** Stops the change-feed timers. */
  close(): void;
}

export function createApp(opts: AppOptions): App {
  const { store } = opts;
  const sink: MessageSink | null =
    opts.sink ?? (opts.env && opts.stateDir ? createMessageSink({ store, env: opts.env, stateDir: opts.stateDir }) : null);
  /** Without a sink of the caller's: a line to the Chief of Staff gets its quick answer here at once (the rest waits for
   * the runner's Chief of Staff). */
  const intake = !opts.sink && opts.env && opts.stateDir ? createChiefOfStaffIntake({ store, env: opts.env, stateDir: opts.stateDir }) : null;
  /** The ledger already has what was said or done, so a pane that cannot be reached does not fail the request. */
  const deliver = async (msg: OutgoingMessage): Promise<Delivery> => {
    const ledgerOnly: Delivery = { delivered: "ledger" };
    if (!sink) return ledgerOnly;
    try {
      return (await sink.send(msg)) ?? ledgerOnly;
    } catch (err) {
      console.error(`swarm-board: could not deliver to the pane: ${err instanceof Error ? err.message : String(err)}`);
      return { ...ledgerOnly, notice: "agent の pane に届けられませんでした。タスクの経緯には残っています" };
    }
  };
  const queueOf = (orgKey: string) => (opts.stateDir ? readStartQueue(opts.stateDir, orgKey) : null);
  const queueStamp = async (orgId: string) => {
    const o = opts.stateDir ? await store.getOrg(orgId) : null;
    if (!o) return "";
    const mtime = (path: string) => {
      try {
        return String(statSync(path).mtimeMs);
      } catch {
        return "";
      }
    };
    const all = await store.getOrg(ALL_ORGS);
    const keys = o.key === ALL_ORGS ? (await store.listOrgs()).map((x) => x.key) : [o.key];
    const files = [...keys.map((k) => queuePath(opts.stateDir!, k)), ...[...keys, ALL_ORGS].map((k) => chiefOfStaffStatePath(opts.stateDir!, k))];
    // One org on screen still shows the conversation over all of them.
    return [...files.map(mtime), all && all.id !== o.id ? await store.latestSeq(all.id) : ""].join("|");
  };
  const live = new Live(store, opts.pollMs ?? 1000, queueStamp);
  /** Started, or where it waits to start (null: not a task that waits to start). */
  const startOf = (t: Task, orgKey: string) => {
    const status = startStatus(t, queueOf(orgKey));
    return status ? { status, line: startLine(status) } : null;
  };
  const app = new Hono() as App;
  app.close = () => live.close();

  // Local only and no auth: refuse foreign Host names (DNS rebinding) and other sites' pages (CSRF).
  app.use("/api/*", async (c, next) => {
    const url = new URL(c.req.url);
    if (!LOCAL_HOSTS.has(url.hostname)) return c.json({ error: "forbidden", message: "local host only" }, 403);
    const origin = c.req.header("origin");
    if (origin && origin !== url.origin) return c.json({ error: "forbidden", message: "cross-origin request" }, 403);
    await next();
  });

  // After any write through the API, push the change right away (instead of waiting for the next poll).
  app.use("/api/*", async (c, next) => {
    await next();
    if (c.req.method !== "GET") await live.checkAll();
  });

  const org = async (c: Context): Promise<Org> =>
    (await store.getOrg(c.req.param("org")!)) ?? fail404(`org ${c.req.param("org")}`);
  /** The org whose conversation the person has: there is one Chief of Staff over all orgs, whichever is on screen. */
  const talk = async (o: Org): Promise<Org> => (await store.getOrg(ALL_ORGS)) ?? o;
  const task = async (c: Context): Promise<Task> =>
    (await store.getTask(c.req.param("id")!)) ?? fail404(`task ${c.req.param("id")}`);
  /** A decision's comment also stays on the task as your comment, right after the decision (nothing when empty). */
  const decided = async (result: Task, comment: string | undefined, o: { keepPutOff?: boolean; keepSend?: boolean } = { keepSend: true }): Promise<Task> => {
    const text = comment?.trim();
    if (text) await store.comment(result.id, text, HUMAN, o);
    return result;
  };

  app.onError((err, c) => {
    if (err instanceof SwarmBoardError) return c.json({ error: err.code, message: err.message }, STATUS[err.code]);
    return c.json({ error: "internal", message: err.message }, 500);
  });

  app.get("/api/orgs", async (c) => {
    const orgs = await store.listOrgs();
    const rows = await Promise.all(
      orgs.map(async (o) => {
        const tasks = await store.listTasks(o.id);
        // a week of update drafts is one report to go through
        const reports = new Set((await store.listInitiativeDrafts(o.id)).map((d) => reportWeekOf(d.createdAt))).size;
        const waiting = tasks.filter((t) => ["rev", "wait"].includes(attention(t) ?? "")).length + reports;
        return { ...o, waiting };
      }),
    );
    // Every org at once comes first: it is what the screen opens on.
    const all = await store.getOrg(ALL_ORGS);
    return c.json(all ? [{ ...all, waiting: rows.reduce((n, r) => n + r.waiting, 0) }, ...rows] : rows);
  });

  app.get("/api/orgs/:org/inbox", async (c) => {
    const o = await org(c);
    const keys = new Map((await store.listOrgs()).map((x) => [x.id, x.key]));
    return c.json(arrangedInbox(await store.inboxQueue(o.id), opts.stateDir, o.key).map((i) => ({ ...i, org: keys.get(i.task.orgId) })));
  });

  app.post("/api/orgs/:org/undo", async (c) => c.json(await store.undo((await org(c)).id)));

  const knownInitiative = async (orgId: string, key: string): Promise<string> =>
    (await store.getInitiative(orgId, key)) ? key : bad(`unknown initiative ${key}`);

  app.get("/api/orgs/:org/initiatives", async (c) => c.json(await store.listInitiatives((await org(c)).id)));
  app.post("/api/orgs/:org/initiatives", async (c) => {
    const o = await org(c);
    const fields = initiativeFields(await body(c));
    const name = fields.name ?? bad("name is required");
    return c.json(await store.createInitiative(o.id, { ...fields, name }, HUMAN), 201);
  });
  app.get("/api/orgs/:org/initiatives/:key", async (c) => {
    const o = await org(c);
    const key = c.req.param("key");
    const initiative = (await store.getInitiative(o.id, key)) ?? fail404(`initiative ${key}`);
    return c.json({ initiative, updates: await store.listInitiativeUpdates(o.id, key) });
  });
  app.patch("/api/orgs/:org/initiatives/:key", async (c) => {
    const o = await org(c);
    return c.json(await store.updateInitiative(o.id, c.req.param("key"), initiativeFields(await body(c)), HUMAN));
  });
  app.post("/api/orgs/:org/initiatives/:key/updates", async (c) => {
    const o = await org(c);
    const b = await body(c);
    const input = { health: health(b.health) ?? bad("health is required"), body: optString(b.body, "body") ?? "" };
    return c.json(await store.postInitiativeUpdate(o.id, c.req.param("key"), input, HUMAN), 201);
  });
  app.get("/api/orgs/:org/initiative-drafts", async (c) => c.json(await store.listInitiativeDrafts((await org(c)).id)));
  app.post("/api/initiative-drafts/:id/approve", async (c) => {
    const b = await body(c);
    return c.json(await store.approveInitiativeDraft(c.req.param("id"), { health: health(b.health), body: optString(b.body, "body") }));
  });
  app.post("/api/initiative-drafts/:id/reject", async (c) =>
    c.json(await store.rejectInitiativeDraft(c.req.param("id"), optString((await body(c)).comment, "comment"))));

  app.get("/api/orgs/:org/projects", async (c) => c.json(await store.listProjects((await org(c)).id)));

  app.get("/api/orgs/:org/tasks", async (c) => {
    const o = await org(c);
    const project = c.req.query("project") || undefined;
    return c.json(await store.listTasks(o.id, { project, includeCanceled: true }));
  });

  /** Board "+": title and source URL are required; the initiative is optional. */
  app.post("/api/orgs/:org/tasks", async (c) => {
    const o = await org(c);
    const b = await body(c);
    const title = (optString(b.title, "title") ?? "").trim() || bad("title is required");
    const url = (optString(b.url, "url") ?? "").trim();
    if (!/^https?:\/\/\S+$/.test(url)) bad("url (the source) must be an http(s) URL");
    const state = (optString(b.state, "state") ?? "Triage") as "Triage" | "Backlog";
    if (state !== "Triage" && state !== "Backlog") bad("state must be Triage or Backlog");
    const initiative = optString(b.initiative, "initiative") || null;
    if (initiative) await knownInitiative(o.id, initiative);
    const created = await store.createTask(o.id, {
      title,
      state,
      initiative,
      project: optString(b.project, "project") || null,
      description: optString(b.description, "description") ?? "",
      attachments: [{ url, title: optString(b.sourceTitle, "sourceTitle") || url }],
    });
    return c.json(created, 201);
  });

  /** Tells the sink to stop the run that held `t` (the lease is already released). */
  const stopPane = (t: Task) =>
    deliver(newMessage({ orgId: t.orgId, kind: "stop", to: { kind: "task", taskId: t.id, identifier: t.identifier, agent: t.lease!.agent }, body: "", model: null }));

  app.post("/api/tasks/:id/move", async (c) => {
    const t = await task(c);
    const b = await body(c);
    const to = optString(b.to, "to") ?? bad("to is required");
    const comment = optString(b.comment, "comment");
    // null takes the day off; left out keeps it
    const resumeOn = b.resumeOn === null ? null : optString(b.resumeOn, "resumeOn");
    const after = b.resumeAfter;
    if (after != null && !(Array.isArray(after) && after.every((x) => typeof x === "string"))) bad("resumeAfter must be a list of task ids or null");
    const moved = await store.move(t.id, to as Task["state"]["name"], { comment, send: optBool(b.send, "send"), resumeOn, resumeAfter: after as string[] | null | undefined });
    // The move took the task from its agent: interrupt it in its pane, as 止める does.
    if (t.lease && !moved.lease) await stopPane(t);
    return c.json(await decided(moved, comment, { keepSend: moved.version !== t.version }));
  });

  app.post("/api/tasks/:id/blockers", async (c) => {
    const t = await task(c);
    const b = await body(c);
    const predecessor = optString(b.predecessor, "predecessor") ?? bad("predecessor is required");
    return c.json(optBool(b.remove, "remove") ? await store.unblock(t.id, predecessor) : await store.block(t.id, predecessor));
  });

  app.get("/api/orgs/:org/pulse", async (c) => {
    const weeks = Number(c.req.query("weeks") ?? 8);
    if (!(Number.isInteger(weeks) && weeks > 0 && weeks <= 104)) bad("weeks must be a whole number from 1 to 104");
    return c.json(await pulse(store, (await org(c)).id, weeks));
  });

  /** Messages waiting in the server: none. Each one is in the ledger (and typed into the pane) before the POST returns. */
  app.get("/api/orgs/:org/messages", async (c) => {
    await org(c);
    return c.json([]);
  });

  app.get("/api/orgs/:org/stream", async (c) => {
    const o = await org(c);
    return streamSSE(c, async (stream) => {
      let wake: () => void = () => {};
      let pending = false;
      const unsubscribe = await live.subscribe(o.id, () => {
        pending = true;
        wake();
      });
      stream.onAbort(() => {
        unsubscribe();
        wake();
      });
      await stream.writeSSE({ event: "ready", data: o.id });
      while (!stream.aborted) {
        if (!pending) await new Promise<void>((r) => (wake = r));
        if (stream.aborted) break;
        pending = false;
        await stream.writeSSE({ event: "change", data: o.id });
      }
      unsubscribe();
    });
  });

  /** The conversation with the Chief of Staff (oldest first). `?afterSeq=n` returns only newer lines. */
  app.get("/api/orgs/:org/conversation", async (c) => {
    const o = await talk(await org(c));
    const raw = c.req.query("afterSeq");
    const afterSeq = raw === undefined ? undefined : Number.isInteger(Number(raw)) && raw !== "" ? Number(raw) : bad("afterSeq must be an integer");
    const lines = (await conversationOf(store, o)).filter((m) => m.seq > (afterSeq ?? 0));
    return c.json(lines.map((m) => {
      const files = chatFiles(m.orgId, m.id);
      return files.length ? { ...m, files } : m;
    }));
  });

  /** The Chief of Staff (worker D) writes its replies here: { author: "chief-of-staff", body, refs?: ["EX-8"] }. */
  app.post("/api/orgs/:org/conversation", async (c) => {
    const o = await talk(await org(c));
    const b = await body(c);
    const raw = optString(b.author, "author") ?? "chief-of-staff";
    const author = raw === "you" || raw === "chief-of-staff" ? raw : bad("author must be you or chief-of-staff");
    const refs = b.refs === undefined ? [] : Array.isArray(b.refs) && b.refs.every((r) => typeof r === "string") ? (b.refs as string[]) : bad("refs must be a list of task identifiers");
    const msg = await store.addOrgMessage(o.id, { author, body: optString(b.body, "body") ?? "", refs });
    return c.json(msg, 201);
  });

  /**
   * Compose box: `to` is "chief-of-staff" or a task (id / identifier) whose agent gets it directly.
   * While the task's agent waits on an ask, the words are the answer to it (it would not read its pane).
   */
  app.post("/api/messages", async (c) => {
    const b = await body(c);
    const o = (await store.getOrg(optString(b.org, "org") ?? bad("org is required"))) ?? fail404(`org ${String(b.org)}`);
    const toRaw = optString(b.to, "to") ?? "chief-of-staff";
    /** The id the screen sent its files under, before this line (to the Chief of Staff only). */
    const id = optString(b.id, "id");
    if (id !== undefined && (!MESSAGE_ID.test(id) || toRaw !== "chief-of-staff")) bad("id must be a message id of a line to the Chief of Staff");
    const words = (optString(b.body, "body") ?? "").trim();
    const heard = await talk(o);
    const text = words || (id && chatFiles(heard.id, id).length ? "ファイルを添付しました" : bad("body is required"));
    if (toRaw === "chief-of-staff") {
      await store.addOrgMessage(heard.id, { id, author: "you", body: text });
      const msg = newMessage({ orgId: heard.id, kind: "say", to: { kind: "chief-of-staff" }, body: text, model: optString(b.model, "model") ?? null });
      // A sink given by the caller hears these too. Else the quick answer runs now, after the reply (it takes seconds),
      // and what it hands on is left to the runner's Chief of Staff.
      // Then the runner is woken: what was handed on does not wait for its next look.
      const stateDir = opts.stateDir;
      if (opts.sink) await opts.sink.send(msg);
      else if (intake && stateDir)
        void intake(heard.id, msg.model)
          .catch((err: unknown) => console.error(`swarm-board: the quick answer failed: ${err instanceof Error ? err.message : String(err)}`))
          .finally(() => wakeRunner(stateDir));
      return c.json({ ...msg, delivered: "chief-of-staff" }, 202);
    }
    const t = (await store.getTask(toRaw)) ?? fail404(`task ${toRaw}`);
    if (o.key !== ALL_ORGS && t.orgId !== o.id) bad("the task belongs to another org");
    const to: MessageTarget = { kind: "task", taskId: t.id, identifier: t.identifier, agent: t.lease?.agent ?? t.delegate };
    const msg = newMessage({ orgId: t.orgId, kind: "say", to, body: text, model: null });
    // The pane's model / effort line is a setting for the runner: not an answer, and nothing the agent reads.
    const setting = MODEL_LINE.test(text) || EFFORT_LINE.test(text);
    // The answer goes into the history with the ask, so no separate comment.
    if (!setting && (await answerOpenAsk(store, t, text))) return c.json({ ...msg, delivered: "ask", notice: ASK_NOTICE }, 202);
    const said = await store.comment(t.id, text, HUMAN, { keepSend: setting });
    // An instruction to a task On Hold means it should go on: Todo is how an agent is asked to take it up.
    if (!setting && t.state.name === "Backlog") await store.move(t.id, "Todo");
    // The agent in the pane hears at once that it may no longer send.
    const typed = said.data.revokedSend ? { ...msg, body: `${text}\n${SEND_REVOKED_NOTICE}` } : msg;
    const delivery: Delivery = setting ? { delivered: "ledger" } : await deliver(typed);
    return c.json({ ...msg, ...delivery }, 202);
  });

  /** A question about a task In Review: a copy of the agent's conversation answers it, and the task does not move. */
  app.post("/api/tasks/:id/ask", async (c) => {
    const t = await task(c);
    const question = optString((await body(c)).question, "question") ?? bad("question is required");
    const answer = await askAboutTask({ store, task: t, question, stateDir: opts.stateDir ?? defaultStateDir(opts.env ?? {}), env: opts.env ?? {} });
    return c.json(answer);
  });

  /** Panel 止める: give the task back to Todo and interrupt the agent in its pane. */
  app.post("/api/tasks/:id/stop", async (c) => {
    const t = await task(c);
    if (!t.lease) bad("the task is not running");
    const released = await store.stop(t.id);
    await stopPane(t);
    return c.json(released);
  });

  app.patch("/api/tasks/:id", async (c) => {
    const t = await task(c);
    const b = await body(c);
    if (b.initiative === undefined) bad("only initiative can be changed here");
    const initiative = optString(b.initiative, "initiative") || null;
    if (initiative) await knownInitiative(t.orgId, initiative);
    return c.json(await store.updateTask(t.id, { initiative }, HUMAN));
  });

  app.get("/api/tasks/:id", async (c) => {
    const t = await task(c);
    const o = await store.getOrg(t.orgId);
    return c.json({ task: t, events: await store.listEvents(t.id), start: o ? startOf(t, o.key) : null });
  });

  /** Per task id: whether it started, or where it waits to (only tasks that wait to start or run). */
  app.get("/api/orgs/:org/starts", async (c) => {
    const o = await org(c);
    const keys = new Map((await store.listOrgs()).map((x) => [x.id, x.key]));
    const queues = new Map([...keys].map(([id, key]) => [id, queueOf(key)]));
    const rows: Record<string, { status: NonNullable<ReturnType<typeof startStatus>>; line: string }> = {};
    for (const t of await store.listTasks(o.id, { states: ["Todo", "In Progress"] })) {
      const status = startStatus(t, queues.get(t.orgId) ?? null);
      if (status) rows[t.id] = { status, line: startLine(status) };
    }
    return c.json(rows);
  });

  /** 今すぐ進める (the rule of `sb chief-of-staff now`, as the human's own act): 「今すぐ」 and Urgent, first on the next tick. */
  app.post("/api/tasks/:id/now", async (c) => {
    const t = await task(c);
    const updated = await store.updateTask(t.id, nowPatch(t), HUMAN);
    await store.comment(t.id, "今すぐ進める(次の tick で最初に起動)", HUMAN, { keepSend: true });
    return c.json(updated);
  });

  app.post("/api/tasks/:id/act", async (c) => {
    const t = await task(c);
    const b = await body(c);
    const action = b.action as HumanAction;
    if (!ACTIONS.includes(action)) bad(`action must be one of ${ACTIONS.join(", ")}`);
    const option = b.option === undefined || b.option === null ? undefined : Number.isInteger(b.option) ? (b.option as number) : bad("option must be an integer");
    const comment = optString(b.comment, "comment");
    const askId = optString(b.askId, "askId");
    return c.json(await decided(await store.act(t.id, action, { comment, option, askId, send: optBool(b.send, "send") }), comment));
  });

  /** A file the agent attached to its output. Sandboxed: an HTML report's scripts never run with the board's rights. */
  app.get("/api/tasks/:id/artifacts/:file", async (c) => {
    const t = await task(c);
    const found = opts.artifactsDir ? readArtifact(opts.artifactsDir, t.id, c.req.param("file")) : null;
    if (!found) return fail404("artifact");
    return c.body(new Uint8Array(found.body), 200, {
      "content-type": found.type,
      // A report an agent wrote runs its own inline script and style, and loads nothing from anywhere.
      "content-security-policy": /^(text\/html|image\/svg)/.test(found.type)
        ? "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:"
        : "sandbox allow-scripts",
      "x-content-type-options": "nosniff",
    });
  });

  // ---- files the person attaches to a task, for its agent, or hands the Chief of Staff with a line (task-files.ts in the cli) ----
  const filesState = () => opts.stateDir ?? bad("this server keeps no files (no state folder)");
  /** As listed for the screen: where a file is on disk stays on the server. */
  const listed = (files: Array<TaskFile & { path: string }>) => files.map(({ path: _, ...f }) => f);
  const chatFiles = (orgId: string, messageId: string) => (opts.stateDir ? listed(listChatFiles(opts.stateDir, orgId, messageId)) : []);
  /** Shown in the browser itself; any other kind is downloaded, never run as a page of the board. */
  const INLINE: Record<string, string> = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
    ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8",
  };
  const limit = bodyLimit({ maxSize: TASK_FILE_MAX_BYTES, onError: (c) => c.json({ error: "validation", message: "larger than 50 MB" }, 413) });
  /** The upload: the file is the request body, its name a header. */
  const uploaded = async (c: Context): Promise<{ name: string; body: Uint8Array }> => {
    const raw = c.req.header("x-file-name") ?? bad("x-file-name is missing");
    let name: string;
    try {
      name = decodeURIComponent(raw);
    } catch {
      return bad("x-file-name must be URI-encoded");
    }
    return { name, body: new Uint8Array(await c.req.arrayBuffer()) };
  };
  const handBack = (c: Context, found: { body: Buffer; file: TaskFile } | null) => {
    if (!found) return fail404("file");
    const ext = (/\.[^.]+$/.exec(found.file.title)?.[0] ?? "").toLowerCase();
    const inline = INLINE[ext];
    return c.body(new Uint8Array(found.body), 200, {
      "content-type": inline ?? "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(found.file.title)}`,
      "content-security-policy": "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      "x-content-type-options": "nosniff",
    });
  };

  app.get("/api/tasks/:id/files", async (c) => {
    const t = await task(c);
    return c.json(opts.stateDir ? listed(listTaskFiles(opts.stateDir, t.id)) : []);
  });

  app.post("/api/tasks/:id/files", limit, async (c) => {
    const t = await task(c);
    const { name, body } = await uploaded(c);
    return c.json(addTaskFile(filesState(), t.id, name, body));
  });

  app.get("/api/tasks/:id/files/:name", async (c) => {
    const t = await task(c);
    return handBack(c, opts.stateDir ? readTaskFile(opts.stateDir, t.id, c.req.param("name")) : null);
  });

  /** A file of a line not sent yet: the screen sends its files first, then the line with the same id. */
  app.post("/api/orgs/:org/chat-files/:message", limit, async (c) => {
    const o = await talk(await org(c));
    const { name, body } = await uploaded(c);
    return c.json(addChatFile(filesState(), o.id, c.req.param("message"), name, body));
  });

  app.get("/api/orgs/:org/chat-files/:message/:name", async (c) => {
    const o = await talk(await org(c));
    // A line of the conversation may be one org's own (said in its Slack DM), with its files there.
    const orgs = o.key === ALL_ORGS ? [o, ...(await store.listOrgs())] : [o];
    const found = opts.stateDir ? orgs.map((x) => readChatFile(opts.stateDir!, x.id, c.req.param("message"), c.req.param("name"))).find((f) => f) : null;
    return handBack(c, found ?? null);
  });

  app.delete("/api/tasks/:id/files/:name", async (c) => {
    const t = await task(c);
    if (!removeTaskFile(filesState(), t.id, c.req.param("name"))) return fail404("file");
    return c.json({ ok: true });
  });

  app.post("/api/tasks/:id/later", async (c) => {
    const t = await task(c);
    const comment = optString((await body(c)).comment, "comment");
    return c.json(await decided(await store.snooze(t.id), comment, { keepPutOff: true }));
  });

  return app;
}

function fail404(what: string): never {
  throw new SwarmBoardError("not_found", `${what} not found`);
}
