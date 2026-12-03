// Delivers a message from the input box: to the Chief of Staff, or straight to the session working on a task.
import type { Store, Task } from "@swarm-board/core";
import { ASK_NOTICE, answerOpenAsk } from "./ask-answer.ts";
import type { Env } from "./exec.ts";
import { createHerdr, type Herdr } from "./herdr.ts";
import { SEND_REVOKED_NOTICE } from "./prompt.ts";
import { runningPane } from "./chief-of-staff-route.ts";
import { createChiefOfStaff, type ChiefOfStaffOptions } from "./chief-of-staff.ts";

export type MessageTo = { kind: "chief-of-staff" } | { kind: "task"; task: string };
export interface Message {
  to: MessageTo;
  text: string;
}

export interface Delivered {
  /**
   * "pane": typed into the running agent; "ask": the answer to the ask the agent waits on (nothing typed);
   * "ledger": only in the task history (no agent running); "chief-of-staff".
   */
  delivered: "pane" | "ask" | "ledger" | "chief-of-staff";
  /** Task the message ended up on (identifier), if any. */
  task: string | null;
  pane?: string;
  /** The ask answered (delivered "ask"). */
  ask?: string;
  /** Toast for the human (delivered "ask"). */
  notice?: string;
  /** The Chief of Staff's reply in the conversation. */
  say?: string;
}

export interface DeliveryOptions extends Omit<ChiefOfStaffOptions, "deliverToTask"> {
  env: Env;
  herdr?: Herdr;
}

const HUMAN = { kind: "human", name: "you" } as const;

export function createDelivery(opts: DeliveryOptions) {
  const { store } = opts;
  const herdr = opts.herdr ?? createHerdr(opts.env);

  async function orgTask(idOrIdentifier: string): Promise<Task> {
    const org = await store.getOrg(opts.org);
    const task = await store.getTask(idOrIdentifier);
    if (!org || !task || task.orgId !== org.id) throw new Error(`task not found: ${idOrIdentifier}`);
    return task;
  }

  /** Types the text into the task's running agent. Returns the pane, or null if none is running. */
  async function toAgent(task: Task, text: string): Promise<string | null> {
    const pane = runningPane(task);
    if (pane) await herdr.prompt(pane, text);
    return pane;
  }

  const chiefOfStaff = createChiefOfStaff({
    ...opts,
    deliverToTask: async (taskId, text) => {
      await toAgent(await orgTask(taskId), text);
    },
  });

  async function send(msg: Message): Promise<Delivered> {
    if (msg.to.kind === "chief-of-staff") {
      const org = await store.getOrg(opts.org);
      if (!org) throw new Error(`org not found: ${opts.org}`);
      await store.addOrgMessage(org.id, { author: "you", body: msg.text });
      const out = (await chiefOfStaff.catchUp()).at(-1);
      return { delivered: "chief-of-staff", task: out?.routedTo ?? null, say: out?.say ?? "" };
    }
    const task = await orgTask(msg.to.task);
    // The answer goes into the task history with the ask, so no separate comment.
    const ask = await answerOpenAsk(store, task, msg.text);
    if (ask) return { delivered: "ask", task: task.identifier, ask, notice: ASK_NOTICE };
    const said = await store.comment(task.id, msg.text, HUMAN);
    const pane = await toAgent(task, said.data.revokedSend ? `${msg.text}\n${SEND_REVOKED_NOTICE}` : msg.text);
    return pane ? { delivered: "pane", task: task.identifier, pane } : { delivered: "ledger", task: task.identifier };
  }

  return { send, chiefOfStaff };
}
