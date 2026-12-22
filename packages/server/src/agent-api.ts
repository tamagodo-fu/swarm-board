// The port for confined agent panes: a listener of its own, so that allowing it in a sandbox opens nothing of the
// person's API. A request carries one run's token and reaches that run's task only: read it, claim, heartbeat,
// ask, submit, comment. The server reads no file and runs no git for it.
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { ops } from "@swarm-board/cli";
import { SwarmBoardError, type Store, type Task } from "@swarm-board/core";
import { forgetTab, readAgentGrant, rememberTab, tabOfRun, writeAgentGrant, type AgentGrant } from "@swarm-board/runner";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";

export interface AgentServerOptions {
  store: Store;
  stateDir: string;
  /** 0 picks a free port. */
  port: number;
}

interface Request {
  grant: AgentGrant;
  token: string;
  task: Task;
  input: Record<string, unknown>;
}

const refuse = (code: "validation" | "lease_not_held" | "not_found", message: string): never => {
  throw new SwarmBoardError(code, message);
};
const text = (v: unknown, name: string): string | undefined =>
  v === undefined ? undefined : typeof v === "string" ? v : refuse("validation", `${name} must be a string`);
const texts = (v: unknown, name: string): string[] | undefined =>
  v === undefined ? undefined : Array.isArray(v) && v.every((x) => typeof x === "string") ? v : refuse("validation", `${name} must be a list of strings`);

export function createAgentApp({ store, stateDir }: Omit<AgentServerOptions, "port">) {
  const app = new Hono();
  app.use(bodyLimit({ maxSize: 1024 * 1024 }));
  app.onError((err, c) => {
    if (err instanceof SwarmBoardError) return c.json({ error: err.code, message: err.message }, err.code === "validation" ? 400 : err.code === "not_found" ? 404 : 409);
    console.error(err);
    return c.json({ error: "internal", message: "internal error" }, 500);
  });
  app.get("/agent/health", (c) => c.json({ swarmBoardAgent: true }));

  /** The run's token, and the task it names must be the run's own, still its latest run. */
  const route = (path: string, handle: (r: Request) => Promise<unknown>) =>
    app.post(`/agent/${path}`, async (c: Context) => {
      const token = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
      const grant = readAgentGrant(stateDir, token);
      if (!grant) return c.json({ error: "unauthorized", message: "no such run" }, 401);
      const input = (await c.req.json().catch(() => refuse("validation", "the body must be JSON"))) as Record<string, unknown>;
      const task = await store.getTask(grant.taskId);
      if (!task) return refuse("not_found", "the task is gone");
      if (input.task !== task.identifier && input.task !== task.id) refuse("validation", `this pane works on ${task.identifier} only`);
      if (task.runs.at(-1)?.id !== grant.runId) refuse("lease_not_held", `another run has ${task.identifier}; stop working on it`);
      return c.json((await handle({ grant, token, task, input })) ?? null);
    });

  const ctx = ({ grant, task }: Request): ops.OpsContext => ({ store, org: task.orgId, run: grant.runId });
  const mustHold = ({ grant, task }: Request) => {
    if (task.lease?.runId !== grant.runId) refuse("lease_not_held", `this run does not hold ${task.identifier}`);
  };

  route("task", async ({ task }) => task);
  route("heartbeat", (r) => ops.heartbeat(ctx(r), r.task.id, r.grant.agent));
  route("claim", async (r) => {
    const { grant, token, task } = r;
    const run = task.runs.at(-1)!;
    // Also a lease that ran out and was not yet taken away: it is still this run's.
    if (run.status === "running") return ops.heartbeat(ctx(r), task.id, grant.agent);
    // Only a lapsed lease is taken back: a task the person stopped or the run gave back stays given back.
    if (run.status !== "expired") refuse("lease_not_held", `this run is over; ${task.identifier} is not yours to take again`);
    // The same pane goes on: the guard and the runner find the new run by it.
    const claim = await store.claimTask(task.id, { agent: grant.agent, herdrWorkspace: run.herdrWorkspace, herdrPane: run.herdrPane, sessionId: run.sessionId });
    writeAgentGrant(stateDir, token, { ...grant, runId: claim.run.id });
    const tab = tabOfRun(stateDir, run.id);
    if (tab) {
      rememberTab(stateDir, { tab, taskId: task.id, runId: claim.run.id });
      forgetTab(stateDir, run.id);
    }
    return claim.lease;
  });
  route("comment", async (r) => {
    mustHold(r);
    const body = text(r.input.body, "body")?.trim() || refuse("validation", "a comment needs a body");
    await store.comment(r.task.id, body, { kind: "agent", name: r.grant.agent });
    return { ok: true };
  });
  route("submit", async (r) => {
    mustHold(r);
    const { input, task, grant } = r;
    const artifacts = texts(input.artifacts, "artifacts");
    if (artifacts?.some((a) => !/^https?:\/\//.test(a))) refuse("validation", "only http(s) URLs can be attached from this pane");
    const body = text(input.body, "body");
    const to = text(input.to, "to");
    const done = await ops.submit(ctx(r), task.id, grant.agent, {
      output: body === undefined ? null : { body, ...(to ? { to } : {}) },
      noSlackDraft: "この pane は Slack の下書きを作れない",
      premises: texts(input.premises, "premises"),
      note: text(input.note, "note"),
    }, { artifacts, stateDir });
    return done;
  });
  route("ask", async (r) => {
    mustHold(r);
    const { input, task, grant } = r;
    const kind = input.kind === "permission" ? "permission" : "question";
    const question = text(input.question, "question") || refuse("validation", "no question");
    const options = texts(input.options, "options");
    const payload = { question, ...(options?.length ? { options: options.map((label) => ({ label })) } : {}) };
    return store.openAsk(task.id, { agent: grant.agent, kind, payload, runId: grant.runId });
  });
  route("answer", async ({ input, task, grant }) => {
    const ask = await store.getAsk(text(input.ask, "ask") ?? "");
    if (!ask || ask.taskId !== task.id) return refuse("not_found", "no such question");
    // A lapsed lease cancels its questions: keep it while the agent waits.
    if (ask.status === "open" && task.lease?.runId === grant.runId) await store.renewLease(task.id, grant.agent, undefined, { runId: grant.runId });
    return ask;
  });
  return app;
}

/** Local only, like the person's server. */
export async function startAgentServer(opts: AgentServerOptions) {
  const app = createAgentApp(opts);
  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const s = serve({ fetch: app.fetch, port: opts.port, hostname: "127.0.0.1" }, () => resolve(s));
    s.once("error", reject);
  });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        if ("closeAllConnections" in server) server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
