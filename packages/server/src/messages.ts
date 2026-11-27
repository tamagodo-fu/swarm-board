// What the compose box (and the panel's 指示 / 止める) sends. Delivery to the secretary or a pane is worker D's sink.
import { randomUUID } from "node:crypto";

export type MessageTarget =
  | { kind: "secretary" }
  | { kind: "task"; taskId: string; identifier: string; agent: string | null };

export interface OutgoingMessage {
  id: string;
  orgId: string;
  /** "say": text for the target. "stop": stop the task's run (the lease is already released). */
  kind: "say" | "stop";
  to: MessageTarget;
  body: string;
  /** Secretary's model picked in the compose box (secretary only). */
  model: string | null;
  createdAt: string;
}

export interface MessageSink {
  send(message: OutgoingMessage): Promise<void>;
}

export const newMessage = (m: Omit<OutgoingMessage, "id" | "createdAt">): OutgoingMessage => ({
  ...m,
  id: randomUUID(),
  createdAt: new Date().toISOString(),
});

/** Default sink: keeps messages in memory so they can be listed (until worker D plugs a real one). */
export class Outbox implements MessageSink {
  readonly messages: OutgoingMessage[] = [];
  async send(message: OutgoingMessage): Promise<void> {
    this.messages.push(message);
  }
}
