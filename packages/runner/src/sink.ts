// The server's MessageSink (packages/server/src/messages.ts, worker C): what the compose box and the
// panel's 指示 / 止める send. The shapes are restated here so the runner does not depend on the server.
import type { Task } from "@swarm-board/core";
import { ASK_NOTICE, answerOpenAsk } from "./ask-answer.ts";
import type { Env } from "./exec.ts";
import { createHerdr, type Herdr } from "./herdr.ts";
import { createChiefOfStaff, type ChiefOfStaffOptions } from "./chief-of-staff.ts";
import { ELSEWHERE_NOTICE, elsewhereOf, runsHere } from "./machine.ts";

export type MessageTarget =
  | { kind: "chief-of-staff" }
  | { kind: "task"; taskId: string; identifier: string; agent: string | null };

export interface OutgoingMessage {
  id: string;
  orgId: string;
  kind: "say" | "stop";
  to: MessageTarget;
  body: string;
  model: string | null;
  createdAt: string;
}

/** What became of a message. The server may show `notice` as a toast. */
export interface SinkResult {
  /** "ask": the answer to the ask the agent waits on (nothing typed into its pane). */
  delivered: "chief-of-staff" | "pane" | "ask" | "ledger" | "stopped";
  notice?: string;
}

export interface SinkOptions extends Omit<ChiefOfStaffOptions, "org" | "deliverToTask"> {
  env: Env;
  herdr?: Herdr;
}

/** The pane of the task's latest run (the running one for "say"; for "stop" the lease is already gone). */
function latestPane(task: Task, runningOnly: boolean): string | null {
  const runs = task.runs.filter((r) => r.herdrPane && (!runningOnly || (r.status === "running" && r.id === task.lease?.runId)));
  runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return runs[0]?.herdrPane ?? null;
}

/** What the server does with a line to the Chief of Staff: the quick answer at once, the rest left to the runner
 * (which runs the Chief of Staff; the server does not). */
export function createChiefOfStaffIntake(opts: SinkOptions) {
  const chiefs = new Map<string, ReturnType<typeof createChiefOfStaff>>();
  return (orgId: string, model: string | null): Promise<void> => {
    let c = chiefs.get(orgId);
    if (!c) {
      c = createChiefOfStaff({ ...opts, org: orgId });
      chiefs.set(orgId, c);
    }
    return c.take({ model });
  };
}

export function createMessageSink(opts: SinkOptions) {
  const { store } = opts;
  const herdr = opts.herdr ?? createHerdr(opts.env);
  const secretaries = new Map<string, ReturnType<typeof createChiefOfStaff>>();

  async function orgTask(orgId: string, taskId: string): Promise<Task> {
    const task = await store.getTask(taskId);
    if (!task || task.orgId !== orgId) throw new Error(`task not found: ${taskId}`);
    return task;
  }

  /** Read on every message: tools.json may change while the server runs. */
  async function here(task: Task): Promise<boolean> {
    const org = await store.getOrg(task.orgId);
    return runsHere(task, { elsewhere: org ? elsewhereOf(opts.env, org.key) : [] });
  }

  function chiefOfStaffOf(orgId: string) {
    let s = secretaries.get(orgId);
    if (!s) {
      s = createChiefOfStaff({
        ...opts,
        org: orgId,
        deliverToTask: async (taskId, text) => {
          const task = await orgTask(orgId, taskId);
          const pane = (await here(task)) ? latestPane(task, true) : null;
          if (pane) await herdr.prompt(pane, text);
        },
      });
      secretaries.set(orgId, s);
    }
    return s;
  }

  return {
    async send(m: OutgoingMessage): Promise<SinkResult> {
      if (m.to.kind === "chief-of-staff") {
        // The server has already written the message to the org conversation; the Chief of Staff picks it up there.
        if (m.kind === "say") await chiefOfStaffOf(m.orgId).catchUp({ model: m.model });
        return { delivered: "chief-of-staff" };
      }
      const task = await orgTask(m.orgId, m.to.taskId);
      const elsewhere = !(await here(task));
      if (elsewhere && m.kind === "stop") return { delivered: "ledger", notice: ELSEWHERE_NOTICE };
      if (m.kind === "stop") {
        const pane = latestPane(task, false);
        if (pane) await herdr.sendKeys(pane, "esc");
        return { delivered: "stopped" };
      }
      // The server has already written the message to the task history.
      if (await answerOpenAsk(store, task, m.body)) return { delivered: "ask", notice: ASK_NOTICE };
      if (elsewhere) return { delivered: "ledger", notice: ELSEWHERE_NOTICE };
      const pane = latestPane(task, true);
      if (pane) await herdr.prompt(pane, m.body);
      return { delivered: pane ? "pane" : "ledger" };
    },
  };
}
