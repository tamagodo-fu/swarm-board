// What the compose box (and the panel's 指示 / 止める) sends to a task's agent or the Chief of Staff.
// By then the words are in the ledger; the sink (the runner's createMessageSink) takes them to the pane.
import { randomUUID } from "node:crypto";

export type MessageTarget =
  | { kind: "chief-of-staff" }
  | { kind: "task"; taskId: string; identifier: string; agent: string | null };

export interface OutgoingMessage {
  id: string;
  orgId: string;
  /** "say": text for the target. "stop": stop the task's run (the lease is already released). */
  kind: "say" | "stop";
  to: MessageTarget;
  body: string;
  /** Chief of Staff's model picked in the compose box (Chief of Staff only). */
  model: string | null;
  createdAt: string;
}

/** What became of a message: typed into the pane, answered an ask, only in the ledger… */
export interface Delivery {
  delivered: "chief-of-staff" | "pane" | "ask" | "ledger" | "stopped";
  /** A line for the human (toast). */
  notice?: string;
}

export interface MessageSink {
  send(message: OutgoingMessage): Promise<Delivery | void>;
}

export const newMessage = (m: Omit<OutgoingMessage, "id" | "createdAt">): OutgoingMessage => ({
  ...m,
  id: randomUUID(),
  createdAt: new Date().toISOString(),
});
