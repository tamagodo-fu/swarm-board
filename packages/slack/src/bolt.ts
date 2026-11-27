// Socket Mode → inbox. Listened to: button clicks (sb_*), the comment modal, and texts in the bot's DM (message.im).
// Every reply goes through the inbox (the owner's DM only). Each thing received is logged on one line, success or not.
import type { ActionInput, MessageInput, SubmitInput } from "./inbox.ts";

type Listener = (args: any) => Promise<void>;

/** The part of Bolt's `App` used here. */
export interface BoltLike {
  action(id: RegExp, fn: Listener): void;
  view(id: string, fn: Listener): void;
  event(name: string, fn: Listener): void;
}

export interface InboxHandlers {
  handleAction(a: ActionInput): Promise<void>;
  handleSubmit(s: SubmitInput): Promise<void>;
  handleMessage(m: MessageInput): Promise<void>;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** One line, short enough for the log. */
const oneLine = (s: string) => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > 60 ? `${flat.slice(0, 60)}…` : flat;
};

export function wireBolt(app: BoltLike, inbox: InboxHandlers, log: (m: string) => void): void {
  app.action(/^sb_/, async ({ ack, body, action }) => {
    await ack();
    const user = String(body?.user?.id ?? "");
    log(`received action ${action?.action_id} from ${user}`);
    await inbox
      .handleAction({ user, action_id: String(action?.action_id ?? ""), value: String(action?.value ?? ""), trigger_id: body?.trigger_id })
      .catch((e: unknown) => log(`ERROR action ${action?.action_id}: ${message(e)}`));
  });
  app.view("sb_comment", async ({ ack, body, view }) => {
    await ack();
    const user = String(body?.user?.id ?? "");
    const comment = String(view?.state?.values?.comment?.text?.value ?? "");
    log(`received comment from ${user}: ${oneLine(comment)}`);
    await inbox
      .handleSubmit({ user, metadata: String(view?.private_metadata ?? "{}"), comment })
      .catch((e: unknown) => log(`ERROR comment: ${message(e)}`));
  });
  app.event("message", async ({ event }) => {
    // Only a plain text in the bot's DM: edits, deletions and other subtypes, and bot posts (its own included) are skipped.
    if (event?.channel_type !== "im" || event.subtype || event.bot_id || typeof event.user !== "string") return;
    const text = String(event.text ?? "");
    log(`received text from ${event.user}: ${oneLine(text)}`);
    await inbox
      .handleMessage({ user: event.user, text, ts: String(event.ts ?? "") })
      .catch((e: unknown) => log(`ERROR text: ${message(e)}`));
  });
}
