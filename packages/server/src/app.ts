import { statSync } from "node:fs";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { nowPatch, queuePath, readStartQueue, startLine, startStatus } from "@swarm-board/cli";
import { answerOpenAsk, ASK_NOTICE, createMessageSink, EFFORT_LINE, MODEL_LINE } from "@swarm-board/runner";
import { attention, SwarmBoardError, type ErrorCode, type HumanAction, type Org, type Store, type Task } from "@swarm-board/core";
import { readArtifact } from "./artifacts.ts";
import { Live } from "./live.ts";
import { newMessage, type Delivery, type MessageSink, type MessageTarget, type OutgoingMessage } from "./messages.ts";
import { summarize } from "./summary.ts";

export interface AppOptions {
  store: Store;
  /** Takes messages for a task to its agent. Default: the runner's sink (herdr), when `env` and `stateDir` are given;
   * with neither, they stay in the ledger only. The secretary reads the conversation itself (the runner wakes it). */
  sink?: MessageSink;
  /** Environment with `herdr` on PATH, for the default sink. */
  env?: Record<string, string | undefined>;
  /** How long 後回し (l) pushes an item to the end of the inbox. Default 3 h. */
  laterMs?: number;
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
  missing_goal: 400,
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

const optString = (v: unknown, name: string): string | undefined =>
  v === undefined || v === null ? undefined : typeof v === "string" ? v : bad(`${name} must be a string`);

export interface App extends Hono {
  /** Stops the change-feed timers. */
  close(): void;
}

export function createApp(opts: AppOptions): App {
  const { store } = opts;
  const laterMs = opts.laterMs ?? 3 * 3600_000;
  const sink: MessageSink | null =
    opts.sink ?? (opts.env && opts.stateDir ? createMessageSink({ store, env: opts.env, stateDir: opts.stateDir }) : null);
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
    try {
      return String(statSync(queuePath(opts.stateDir!, o.key)).mtimeMs);
    } catch {
      return "";
    }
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
  const task = async (c: Context): Promise<Task> =>
    (await store.getTask(c.req.param("id")!)) ?? fail404(`task ${c.req.param("id")}`);
  /** A decision's comment also stays on the task as your comment, right after the decision (nothing when empty). */
  const decided = async (result: Task, comment: string | undefined): Promise<Task> => {
    const text = comment?.trim();
    if (text) await store.comment(result.id, text, HUMAN);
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
        const waiting = tasks.filter((t) => ["rev", "wait"].includes(attention(t) ?? "")).length;
        return { ...o, waiting };
      }),
    );
    return c.json(rows);
  });

  app.get("/api/orgs/:org/inbox", async (c) => c.json(await store.inboxQueue((await org(c)).id)));

  app.post("/api/orgs/:org/undo", async (c) => c.json(await store.undo((await org(c)).id)));

  app.get("/api/orgs/:org/goals", async (c) => c.json(await store.listGoals((await org(c)).id)));
  app.get("/api/orgs/:org/projects", async (c) => c.json(await store.listProjects((await org(c)).id)));

  app.get("/api/orgs/:org/tasks", async (c) => {
    const o = await org(c);
    const project = c.req.query("project") || undefined;
    return c.json(await store.listTasks(o.id, { project, includeCanceled: true }));
  });

  /** Board "+": title and source URL are required; a goal too when the org has goals. */
  app.post("/api/orgs/:org/tasks", async (c) => {
    const o = await org(c);
    const b = await body(c);
    const title = (optString(b.title, "title") ?? "").trim() || bad("title is required");
    const url = (optString(b.url, "url") ?? "").trim();
    if (!/^https?:\/\/\S+$/.test(url)) bad("url (the source) must be an http(s) URL");
    const state = (optString(b.state, "state") ?? "Triage") as "Triage" | "Backlog";
    if (state !== "Triage" && state !== "Backlog") bad("state must be Triage or Backlog");
    const goal = optString(b.goal, "goal") || null;
    const goals = await store.listGoals(o.id);
    if (goal && !goals.some((g) => g.key === goal)) bad(`unknown goal ${goal}`);
    const created = await store.createTask(o.id, {
      title,
      state,
      goal,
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
    const moved = await store.move(t.id, to as Task["state"]["name"], { comment });
    // The move took the task from its agent: interrupt it in its pane, as 止める does.
    if (t.lease && !moved.lease) await stopPane(t);
    return c.json(await decided(moved, comment));
  });

  app.get("/api/orgs/:org/summary", async (c) => {
    const days = Number(c.req.query("days") ?? 7);
    if (!(days > 0)) bad("days must be a positive number");
    return c.json(await summarize(store, (await org(c)).id, days));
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

  /** The org's conversation with the secretary (oldest first). `?afterSeq=n` returns only newer lines. */
  app.get("/api/orgs/:org/conversation", async (c) => {
    const o = await org(c);
    const raw = c.req.query("afterSeq");
    const afterSeq = raw === undefined ? undefined : Number.isInteger(Number(raw)) && raw !== "" ? Number(raw) : bad("afterSeq must be an integer");
    return c.json(await store.listOrgMessages(o.id, { afterSeq }));
  });

  /** The secretary (worker D) writes its replies here: { author: "secretary", body, refs?: ["EX-8"] }. */
  app.post("/api/orgs/:org/conversation", async (c) => {
    const o = await org(c);
    const b = await body(c);
    const raw = optString(b.author, "author") ?? "secretary";
    const author = raw === "you" || raw === "secretary" ? raw : bad("author must be you or secretary");
    const refs = b.refs === undefined ? [] : Array.isArray(b.refs) && b.refs.every((r) => typeof r === "string") ? (b.refs as string[]) : bad("refs must be a list of task identifiers");
    const msg = await store.addOrgMessage(o.id, { author, body: optString(b.body, "body") ?? "", refs });
    return c.json(msg, 201);
  });

  /**
   * Compose box: `to` is "secretary" or a task (id / identifier) whose agent gets it directly.
   * While the task's agent waits on an ask, the words are the answer to it (it would not read its pane).
   */
  app.post("/api/messages", async (c) => {
    const b = await body(c);
    const o = (await store.getOrg(optString(b.org, "org") ?? bad("org is required"))) ?? fail404(`org ${String(b.org)}`);
    const text = (optString(b.body, "body") ?? "").trim() || bad("body is required");
    const toRaw = optString(b.to, "to") ?? "secretary";
    if (toRaw === "secretary") {
      await store.addOrgMessage(o.id, { author: "you", body: text });
      const msg = newMessage({ orgId: o.id, kind: "say", to: { kind: "secretary" }, body: text, model: optString(b.model, "model") ?? null });
      // A sink given by the caller hears these too; the default one leaves them to the runner's secretary.
      await opts.sink?.send(msg);
      return c.json({ ...msg, delivered: "secretary" }, 202);
    }
    const t = (await store.getTask(toRaw)) ?? fail404(`task ${toRaw}`);
    if (t.orgId !== o.id) bad("the task belongs to another org");
    const to: MessageTarget = { kind: "task", taskId: t.id, identifier: t.identifier, agent: t.lease?.agent ?? t.delegate };
    const msg = newMessage({ orgId: o.id, kind: "say", to, body: text, model: null });
    // The pane's model / effort line is a setting for the runner: not an answer, and nothing the agent reads.
    const setting = MODEL_LINE.test(text) || EFFORT_LINE.test(text);
    // The answer goes into the history with the ask, so no separate comment.
    if (!setting && (await answerOpenAsk(store, t, text))) return c.json({ ...msg, delivered: "ask", notice: ASK_NOTICE }, 202);
    await store.comment(t.id, text, HUMAN);
    const delivery: Delivery = setting ? { delivered: "ledger" } : await deliver(msg);
    return c.json({ ...msg, ...delivery }, 202);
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
    const goal = optString(b.goal, "goal");
    if (goal === undefined) bad("only goal can be changed here");
    if (!(await store.listGoals(t.orgId)).some((g) => g.key === goal)) bad(`unknown goal ${goal}`);
    return c.json(await store.updateTask(t.id, { goal }, HUMAN));
  });

  app.get("/api/tasks/:id", async (c) => {
    const t = await task(c);
    const o = await store.getOrg(t.orgId);
    return c.json({ task: t, events: await store.listEvents(t.id), start: o ? startOf(t, o.key) : null });
  });

  /** Per task id: whether it started, or where it waits to (only tasks that wait to start or run). */
  app.get("/api/orgs/:org/starts", async (c) => {
    const o = await org(c);
    const queue = queueOf(o.key);
    const rows: Record<string, { status: NonNullable<ReturnType<typeof startStatus>>; line: string }> = {};
    for (const t of await store.listTasks(o.id, { states: ["Todo", "In Progress"] })) {
      const status = startStatus(t, queue);
      if (status) rows[t.id] = { status, line: startLine(status) };
    }
    return c.json(rows);
  });

  /** 今すぐ進める (the rule of `sb secretary now`, as the human's own act): 「今すぐ」 and Urgent, first on the next tick. */
  app.post("/api/tasks/:id/now", async (c) => {
    const t = await task(c);
    const updated = await store.updateTask(t.id, nowPatch(t), HUMAN);
    await store.comment(t.id, "今すぐ進める(次の tick で最初に起動)", HUMAN);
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
    return c.json(await decided(await store.act(t.id, action, { comment, option, askId }), comment));
  });

  /** A file the agent attached to its output. Sandboxed: an HTML report's scripts never run with the board's rights. */
  app.get("/api/tasks/:id/artifacts/:file", async (c) => {
    const t = await task(c);
    const found = opts.artifactsDir ? readArtifact(opts.artifactsDir, t.id, c.req.param("file")) : null;
    if (!found) return fail404("artifact");
    return c.body(new Uint8Array(found.body), 200, {
      "content-type": found.type,
      "content-security-policy": "sandbox allow-scripts",
      "x-content-type-options": "nosniff",
    });
  });

  app.post("/api/tasks/:id/later", async (c) => {
    const t = await task(c);
    const comment = optString((await body(c)).comment, "comment");
    return c.json(await decided(await store.snooze(t.id, new Date(Date.now() + laterMs).toISOString()), comment));
  });

  return app;
}

function fail404(what: string): never {
  throw new SwarmBoardError("not_found", `${what} not found`);
}
