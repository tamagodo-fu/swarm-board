// swarm-board MCP server: the same operations as `sb`, as tools. Results are JSON text.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { defaultStateDir, ops } from "@swarm-board/cli";
import { SEND_KINDS, STATE_NAMES, SwarmBoardError, type Store, type SubmitInput } from "@swarm-board/core";
import { z } from "zod";

export interface ServerOptions {
  store: Store;
  /** SWARM_BOARD_ORG, SWARM_BOARD_AGENT, SWARM_BOARD_MCP_HUMAN. */
  env: Record<string, string | undefined>;
  /** How often `ask` re-reads the ask. Default 1000 ms. */
  pollMs?: number;
}

const task = z.string().describe('Task identifier ("EX-8") or id');
const org = z.string().optional().describe("Org key; defaults to SWARM_BOARD_ORG or the only org");
const agent = z.string().optional().describe("Agent name (claude-code, codex, grok…); defaults to SWARM_BOARD_AGENT");
const state = z.enum(STATE_NAMES as [string, ...string[]]);

type Handler<A> = (args: A) => Promise<unknown>;

export function createServer({ store, env, pollMs }: ServerOptions): McpServer {
  const server = new McpServer({ name: "swarm-board", version: "0.7.1" });
  const claimed = new Map<string, string>();
  const ctx = (o?: string): ops.OpsContext => ({ store, org: o ?? env.SWARM_BOARD_ORG, run: env.SWARM_BOARD_RUN, task: env.SWARM_BOARD_TASK, pane: env.HERDR_PANE_ID, claimed });
  const who = (a?: string) => ops.agentName(a ?? env.SWARM_BOARD_AGENT);
  /** This server acts for the human, not for an agent. */
  const forHuman = env.SWARM_BOARD_MCP_HUMAN === "1" && !env.SWARM_BOARD_AGENT;

  function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S, run: Handler<z.infer<z.ZodObject<S>>>, readOnly = false) {
    const annotations = readOnly ? { readOnlyHint: true } : { readOnlyHint: false, openWorldHint: false };
    server.registerTool(name, { description, inputSchema: shape, annotations }, (async (args: z.infer<z.ZodObject<S>>) => {
      try {
        return { content: [{ type: "text" as const, text: JSON.stringify((await run(args)) ?? null, null, 2) }] };
      } catch (e) {
        if (e instanceof SwarmBoardError) return { isError: true, content: [{ type: "text" as const, text: `${e.code}: ${e.message}` }] };
        throw e;
      }
    }) as never);
  }

  const read = <S extends z.ZodRawShape>(name: string, description: string, shape: S, run: Handler<z.infer<z.ZodObject<S>>>) =>
    tool(name, description, shape, run, true);

  // ---------- reading ----------
  read("orgs_list", "List the orgs on this board.", {}, () => ops.listOrgs(ctx()));
  read(
    "tasks_list",
    "List the org's tasks (Linear Issue shape). Canceled tasks are left out unless includeCanceled.",
    {
      org,
      states: z.array(state).optional(),
      project: z.string().optional(),
      initiative: z.string().optional().describe("Initiative key: only its tasks"),
      delegate: z.string().optional(),
      includeCanceled: z.boolean().optional(),
    },
    ({ org: o, states, ...filter }) => ops.listTasks(ctx(o), { ...filter, states: states as ops.ListInput["states"] }),
  );
  read("tasks_get", "Get one task with its definition, output, asks, runs and effects.", { task }, (a) => ops.getTask(ctx(), a.task));
  read("initiatives_list", "List the org's initiatives (Linear's Initiatives) with status, health and linked projects.", { org }, (a) => ops.listInitiatives(ctx(a.org)));
  read("initiatives_get", "One initiative by key, with its updates and the progress of its tasks.", { org, key: z.string() }, (a) => ops.getInitiative(ctx(a.org), a.key));
  read("inbox_next", "The one item waiting on the human right now (null when none).", { org }, (a) => ops.inboxNext(ctx(a.org)));
  read("handoffs", "The project's active handoffs (one-line rules from past decisions).", { org, project: z.string() }, (a) =>
    ops.handoffs(ctx(a.org), a.project),
  );

  read(
    "rules_search",
    "Before a judgement call (sending outside, choosing between options, when unsure, before asking the human): find the decision rules and the human's past decisions related to the words, most related first. Follow what you find.",
    { org, query: z.string(), project: z.string().optional(), limit: z.number().int().positive().optional() },
    (a) => ops.rulesSearch(ctx(a.org), a.query, { project: a.project, limit: a.limit }),
  );

  // ---------- filing ----------
  tool(
    "tasks_create",
    "File a task. First check tasks_list: do not file what an open task already covers. Default state Triage. Todo needs outcome/acceptance/deliverableForm (not when filing for the human).",
    {
      org,
      title: z.string(),
      description: z.string().optional(),
      state: z.enum(["Triage", "Backlog", "Todo"]).optional(),
      priority: z.number().int().min(0).max(4).optional().describe("0 none, 1 urgent, 2 high, 3 medium, 4 low"),
      dueDate: z.string().optional().describe("YYYY-MM-DD"),
      project: z.string().optional().describe("Repository folder the work belongs to: judge it from the content and set it; leave out only for a chore that belongs to none"),
      initiative: z.string().optional().describe("Initiative key (see initiatives_list)"),
      delegate: z.string().optional(),
      labels: z.array(z.string()).optional(),
      outcome: z.string().optional(),
      acceptance: z.array(z.string()).optional(),
      deliverableForm: z.string().optional(),
      premises: z.array(z.string()).optional(),
      attachments: z.array(z.object({ url: z.string(), title: z.string(), quote: z.string().optional() })).optional(),
      parent: z.string().optional().describe("Parent task (identifier, e.g. EX-107): file this as one of its sub-tasks"),
    },
    ({ org: o, priority, ...input }) => ops.createTask(ctx(o), { ...input, priority: priority as ops.CreateInput["priority"] }, { byAgent: !forHuman }),
  );

  // ---------- agent side ----------
  tool(
    "claim",
    "Take a task (the oldest claimable one for you when `task` is omitted). Returns task, lease, run and the project's handoffs, or null.",
    {
      org,
      agent,
      task: task.optional(),
      ttlSeconds: z.number().positive().optional(),
      herdrWorkspace: z.string().optional(),
      herdrPane: z.string().optional(),
      sessionId: z.string().optional(),
    },
    ({ org: o, agent: a, ttlSeconds, ...rest }) =>
      ops.claim(ctx(o), { ...rest, agent: who(a), ttlMs: ttlSeconds === undefined ? undefined : ttlSeconds * 1000 }),
  );
  tool(
    "tasks_state",
    "Move the task you work on: Backlog (shown On Hold), Triage (Draft), Todo, In Progress, In Review on your own. Done, reopening or leaving Draft only with `said`; Canceled (Archived) needs no words on a task nobody holds (an org may still ask for them on an unassigned one). Moving out of In Progress ends your run.",
    {
      task,
      agent,
      state: z.string(),
      reason: z.string().describe("Why, for the history"),
      said: z.string().optional().describe("The person's own words asking for it, quoted from a comment or answer on the task"),
      resumeOn: z.string().nullable().optional().describe("With Backlog (On Hold), also on a task already there: the day (YYYY-MM-DD) it goes back to Todo by itself; null takes the day off"),
      after: z.array(z.string()).nullable().optional().describe("With Backlog (On Hold): predecessor tasks; it goes back to Todo when they are all finished; null drops that wait"),
    },
    ({ task: t, agent: a, state, ...input }) => ops.agentMove(ctx(), t, ops.stateName(state), who(a), input),
  );
  tool(
    "tasks_block",
    "Make a task wait for another (it is not started until that one is finished), on the task you work on. remove: take it off (only what you added, unless `said`).",
    { task, agent, by: z.string().describe("The predecessor"), remove: z.boolean().optional(), said: z.string().optional().describe("The person's own words asking for it") },
    ({ task: t, agent: a, by, remove, said }) => ops.block(ctx(), t, by, { remove, said, agent: who(a) }),
  );
  tool("heartbeat", "Extend your lease on the task.", { task, agent, ttlSeconds: z.number().positive().optional() }, (a) =>
    ops.heartbeat(ctx(), a.task, who(a.agent), a.ttlSeconds === undefined ? undefined : a.ttlSeconds * 1000),
  );
  tool(
    "comment",
    "Leave a comment on a task: your own, or another one of the same org whose agent needs to know something. A running agent is not told; it reads it at its next start.",
    { task, agent, body: z.string() },
    (a) => ops.comment(ctx(), a.task, who(a.agent), a.body),
  );
  tool(
    "submit",
    "Hand the output in for review (In Progress → In Review). swarm-board sends nothing outside: name a send still to do in `send` (the person's approval hands the task back to an agent to do it), or get permission with `ask` (kind permission) and send it yourself.",
    {
      task,
      agent,
      body: z.string().describe("The output as it will arrive"),
      to: z.string().optional().describe("Destination in words"),
      send: z.string().optional().describe("A send still to do: destination and exact content. Approving the output lets an agent do exactly this"),
      sent: z.boolean().optional().describe("The approved send is done and seen to have arrived: the task is Done"),
      done: z.boolean().optional().describe("A chore (label chore:<kind>) found already done, or finished within the chore rules: the task is Done without review"),
      sendKind: z.enum(SEND_KINDS).optional().describe("Where `send` goes (default other)"),
      noSlackDraft: z.string().optional().describe("Why a Slack reply or draft handed in is not saved in Slack. Without a saved draft or this, such a submission is refused"),
      // Kept in the schema so a caller that still sends it is told why, instead of having it dropped.
      effects: z.array(z.unknown()).optional().describe("Not available yet: refused"),
      artifacts: z.array(z.string()).optional().describe("Screenshots / HTML files (absolute paths) or http(s) URLs shown with the output"),
      claims: z
        .array(
          z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("commit"), repo: z.string().describe("Absolute path of the git repo"), ref: z.string() }),
            z.object({ kind: z.literal("file"), path: z.string().describe("Absolute path") }),
          ]),
        )
        .optional()
        .describe("Commits and files you made. swarm-board checks each one; if any does not hold, nothing is submitted"),
      premises: z.array(z.string()).optional(),
      note: z.string().optional(),
    },
    ({ task: t, agent: a, body, to, send, sendKind, artifacts, claims, ...rest }) =>
      ops.submit(ctx(), t, who(a), { ...(rest as Omit<SubmitInput, "output">), output: { body, ...(to ? { to } : {}), ...(send ? { send, ...(sendKind ? { sendKind } : {}) } : {}) } }, { artifacts, claims, stateDir: defaultStateDir(env) }),
  );
  tool(
    "ask",
    "Ask the human and wait for the answer (for agents without hooks). Returns the ask; `timedOut` is true if timeoutSeconds passed first.",
    {
      task,
      agent,
      question: z.string(),
      options: z.array(z.string()).optional(),
      kind: z.enum(["question", "permission"]).optional(),
      payload: z.record(z.string(), z.unknown()).optional(),
      timeoutSeconds: z.number().positive().optional(),
    },
    async ({ task: t, agent: a, timeoutSeconds, ...input }) => {
      const r = await ops.ask(ctx(), t, { ...input, agent: who(a) }, { timeoutMs: timeoutSeconds === undefined ? undefined : timeoutSeconds * 1000, pollMs });
      return { ...r.ask, timedOut: r.timedOut };
    },
  );

  // An agent must not approve its own work: never offer human operations to a server started for an agent.
  if (forHuman) {
    registerHumanTools(tool, ctx);
    registerInitiativeTools(tool, ctx);
  }
  return server;
}

/** go / reject / archive / move / snooze / undo — only for a client that acts for the human (SWARM_BOARD_MCP_HUMAN=1). */
type Register = <S extends z.ZodRawShape>(n: string, d: string, s: S, r: Handler<z.infer<z.ZodObject<S>>>) => void;

function registerHumanTools(tool: Register, ctx: (o?: string) => ops.OpsContext) {
  const comment = z.string().optional();
  tool("tasks_go", "Human: go on the task's current decision (answer ask / approve review / approve definition). A comment on a review sends it back.", {
    task, comment, option: z.union([z.string(), z.number()]).optional().describe("a, b, … or 0, 1, …"), askId: z.string().optional(),
  }, (a) => ops.act(ctx(), a.task, "go", a));
  tool("tasks_reject", "Human: reject the task's current decision.", { task, comment, askId: z.string().optional() }, (a) => ops.act(ctx(), a.task, "reject", a));
  tool("tasks_done", "Human: mark the task as already finished (Done).", { task, comment }, (a) => ops.act(ctx(), a.task, "done", a));
  tool("tasks_archive", "Human: archive (cancel) the task.", { task, comment }, (a) => ops.act(ctx(), a.task, "archive", a));
  tool("tasks_move", "Human: move the task to any state. resumeOn, with Backlog (On Hold): the day it goes back to Todo; null takes the day off. after: predecessors it waits for before going back.", { task, state, comment, resumeOn: z.string().nullable().optional(), after: z.array(z.string()).nullable().optional() }, (a) => ops.move(ctx(), a.task, a.state as never, a.comment, undefined, a.resumeOn, a.after));
  tool("tasks_snooze", "Human: put the task off, to the end of the inbox and the start line, until the human next acts on it (clear: take it back).", { task, clear: z.boolean().optional(), comment }, (a) => ops.snooze(ctx(), a.task, !!a.clear, a.comment));
  tool("tasks_undo", "Human: undo the last human operation in the org.", { org }, (a) => ops.undo(ctx(a.org)));
}

/** Writing initiatives is the human's: an agent only reads them. */
function registerInitiativeTools(tool: Register, ctx: (o?: string) => ops.OpsContext) {
  const org = z.string().optional();
  const key = z.string().describe("Initiative key");
  const health = z.enum(["onTrack", "atRisk", "offTrack"]);
  const fields = {
    description: z.string().optional(),
    owner: z.string().nullable().optional(),
    status: z.enum(["Proposed", "Planned", "Active", "Completed", "Canceled"]).optional(),
    targetDate: z.string().nullable().optional().describe("YYYY-MM-DD"),
    parentKey: z.string().nullable().optional(),
    projects: z.array(z.string()).optional().describe("Project names (replaces the list)"),
  };
  tool("initiatives_create", "Human: create an initiative.", { org, name: z.string(), ...fields }, ({ org: o, ...input }) => ops.createInitiative(ctx(o), input));
  tool("initiatives_update", "Human: edit an initiative.", { org, key, name: z.string().optional(), ...fields }, ({ org: o, key: k, ...patch }) => ops.updateInitiative(ctx(o), k, patch));
  tool("initiatives_post_update", "Human: post an update (health and text).", { org, key, health, body: z.string() }, (a) =>
    ops.postInitiativeUpdate(ctx(a.org), a.key, { health: a.health, body: a.body }),
  );
  tool("initiatives_approve_draft", "Human: approve the pending draft update, with corrections if given.", { org, key, health: health.optional(), body: z.string().optional() }, (a) =>
    ops.approveInitiativeDraft(ctx(a.org), a.key, { health: a.health, body: a.body }),
  );
  tool("initiatives_reject_draft", "Human: reject the pending draft update.", { org, key, comment: z.string().optional() }, (a) => ops.rejectInitiativeDraft(ctx(a.org), a.key, a.comment));
  tool("initiatives_assign", "Human: set the task's initiative (null: none of its own).", { task, key: z.string().nullable() }, (a) =>
    ops.assignInitiative(ctx(), a.task, a.key),
  );
}
