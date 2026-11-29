// The owner's Inbox in a Slack DM: one item at a time, the same item the screen shows first.
// Buttons write to the ledger through core with the server's rules (act / 後回し = snooze / undo).
// Only the owner's clicks count; everyone else's are logged and ignored. Messages go only to the owner's DM.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readStartQueue, startLine, startStatus } from "@swarm-board/cli";
import { shownHash, SwarmBoardError, type HumanAction, type InboxItem, type Org, type Store } from "@swarm-board/core";
import type { SlackClient } from "./client.ts";
import { choiceLabel, choiceMessage, commentModal, doneMessage, itemMessage, noteMessage, questionOf, refusedNote } from "./view.ts";

/** Slack fetches a link to preview it: a URL an agent wrote must not be fetched just by being shown. */
const NO_UNFURL = { unfurl_links: false, unfurl_media: false } as const;

export interface SlackInboxOptions {
  store: Store;
  /** Org key or id. */
  org: string;
  client: SlackClient;
  /** The only Slack user who may act (U… or W…). Messages go only to the DM with this user. */
  user: string;
  /** Where the bot remembers the message on screen (survives restarts). The secretary's order is read from here too. */
  stateDir: string;
  /** The board's URL, for the 画面で開く link. */
  webUrl: string;
  /** How long 後回し pushes an item back (same default as the server: 3 h). */
  laterMs?: number;
  now?: () => Date;
  log?: (msg: string) => void;
}

/** A button press, as Slack delivers it. */
export interface ActionInput {
  user: string;
  action_id: string;
  value: string;
  trigger_id?: string;
}

/** The comment modal's submission. */
export interface SubmitInput {
  user: string;
  metadata: string;
  comment: string;
}

/** A text the owner wrote in the DM (a plain message, no subtype). */
export interface MessageInput {
  user: string;
  text: string;
  ts: string;
}

/** A message in the DM: the item waiting on the owner, or the last handled one (with 元に戻す). */
interface Msg {
  key: string;
  taskId: string;
  identifier: string;
  title: string;
  channel: string;
  ts: string;
}

/** A text the owner wrote in the DM, waiting on its choice message. Keyed by the text's ts. */
interface Pending {
  text: string;
  /** The item shown when it was written; a choice for another item is stale. */
  itemKey: string;
  channel: string;
  ts: string;
}

interface State {
  shown: Msg | null;
  /** `start`: the start line it shows (followed while it is the last handled message). */
  lastDone: (Msg & { label: string; start?: string | null }) | null;
  pending: Record<string, Pending>;
  /** The org conversation is relayed to the DM after this seq (null: not watching yet). */
  secretarySeq: number | null;
  /** The secretary's lines reach the DM only until this time (ms), set when the owner writes to it from Slack. */
  replyUntil?: number | null;
}

/** How long after a text from Slack the secretary's lines are relayed (it also talks on every ledger change). */
const REPLY_WINDOW_MS = 15 * 60_000;

const EMPTY: State = { shown: null, lastDone: null, pending: {}, secretarySeq: null };

/** `exact`: the label is shown as is (a choice already names 許可 / 拒否). */
type Op = { action: HumanAction; label: string; option?: number; exact?: boolean } | { action: "later"; label: string };

/** Choices for a DM text and the action each one takes. Chief of Staff に送る (sb_csecretary) goes to the secretary instead. */
const CHOICES: Record<string, "go" | "reject" | "archive"> = { sb_cgo: "go", sb_creject: "reject", sb_carchive: "archive" };

const OPS: Record<string, Op> = {
  sb_go: { action: "go", label: "進める" },
  sb_reject: { action: "reject", label: "棄却" },
  sb_done: { action: "done", label: "完了済み" },
  sb_archive: { action: "archive", label: "アーカイブ" },
  sb_later: { action: "later", label: "後回し" },
};

/** Modal buttons and what the submitted comment does. */
const WITH_COMMENT: Record<string, { action: "go" | "reject"; label: string; title: string }> = {
  sb_go_comment: { action: "go", label: "コメントして進める", title: "コメントして進める" },
  sb_reject_comment: { action: "reject", label: "理由をつけて棄却", title: "理由をつけて棄却" },
};

/** How the handled message reads: a permission is 許可 / 拒否, an answer names the option. */
function labelFor(item: InboxItem, op: Op): string {
  if ("exact" in op && op.exact) return op.label;
  if (item.ask?.kind === "permission" && op.action === "go") return "許可";
  if (item.ask?.kind === "permission" && op.action === "reject") return "拒否";
  if (item.ask && "option" in op && op.option !== undefined) {
    const o = questionOf(item.ask).options[op.option];
    return `答えた: ${o?.label ?? op.option}`;
  }
  return op.label;
}

/** Sync at least this often even when the ledger is quiet. */
const RESYNC_MS = 60_000;

/**
 * Identifies exactly what a message showed. A button carries it, and a click acts only while the item still has
 * the same key: a changed output, definition or ask makes the old message stale.
 */
const itemKey = (i: InboxItem) => `${i.task.id}:${i.kind}:${i.ask?.id ?? ""}:${shownHash(i.task, i.ask)}`;

export function createSlackInbox(opts: SlackInboxOptions) {
  const { store, client } = opts;
  const log = opts.log ?? (() => {});
  const now = opts.now ?? (() => new Date());
  const laterMs = opts.laterMs ?? 3 * 3600_000;
  let dm: string | null = null;
  /** One thing at a time: polling and clicks never interleave. */
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const p = chain.then(f);
    chain = p.catch(() => {});
    return p;
  };

  async function org(): Promise<Org> {
    const o = await store.getOrg(opts.org);
    if (!o) throw new Error(`org not found: ${opts.org}`);
    return o;
  }

  const statePath = (o: Org) => join(opts.stateDir, "slack", `${o.key}.json`);
  function load(o: Org): State {
    try {
      return { ...EMPTY, ...(JSON.parse(readFileSync(statePath(o), "utf8")) as Partial<State>) };
    } catch {
      return EMPTY;
    }
  }
  function save(o: Org, s: State): void {
    mkdirSync(join(opts.stateDir, "slack"), { recursive: true });
    writeFileSync(statePath(o), JSON.stringify(s, null, 2));
  }

  /** The secretary's order (runner state), if it has one. */
  function secretaryOrder(o: Org): string[] {
    try {
      const s = JSON.parse(readFileSync(join(opts.stateDir, "secretary", `${o.key}.json`), "utf8")) as { order?: unknown };
      return Array.isArray(s.order) ? s.order.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  /** The DM with the owner. Refuses anything that is not a direct message channel. */
  async function ownerDm(): Promise<string> {
    if (dm) return dm;
    const r = await client.conversations.open({ users: opts.user });
    const id = r.channel?.id;
    if (!id || !id.startsWith("D")) throw new Error(`not a DM channel: ${id ?? "(none)"}`);
    dm = id;
    return id;
  }

  /** Items to show, in order: the secretary's order first, then core's. Snoozed items wait in the screen. */
  async function queue(o: Org): Promise<InboxItem[]> {
    const items = (await store.inboxQueue(o.id)).filter((i) => !i.snoozed);
    const order = secretaryOrder(o);
    const rank = (i: InboxItem) => {
      const r = order.indexOf(i.task.identifier);
      return r < 0 ? order.length : r;
    };
    return items.map((i, n) => ({ i, n })).sort((a, b) => rank(a.i) - rank(b.i) || a.n - b.n).map((x) => x.i);
  }

  async function show(o: Org, state: State, item: InboxItem): Promise<State> {
    const channel = await ownerDm();
    const key = itemKey(item);
    const r = await client.chat.postMessage({ ...NO_UNFURL, channel, ...itemMessage(item, key, opts.webUrl) });
    const t = item.task;
    log(`[${o.key}] shown ${t.identifier}`);
    return { ...state, shown: { key, taskId: t.id, identifier: t.identifier, title: t.title, channel, ts: r.ts ?? "" } };
  }

  /** Rewrite a message as handled; the newest handled message alone carries 元に戻す. */
  /** Whether the task started or where it waits (null: it does not wait to start, e.g. archived). */
  async function startOf(o: Org, taskId: string): Promise<string | null> {
    const t = await store.getTask(taskId);
    const status = t ? startStatus(t, readStartQueue(opts.stateDir, o.key)) : null;
    return status ? startLine(status) : null;
  }

  async function markDone(o: Org, state: State, m: Msg, label: string, undoable: boolean): Promise<State> {
    const prev = state.lastDone;
    if (undoable && prev) await client.chat.update({ channel: prev.channel, ts: prev.ts, ...doneMessage(prev.identifier, prev.title, `済: ${prev.label}`, null, prev.start ?? null) });
    // Only what now waits to start (a go on a definition, a send-back): an answered ask's agent is already running.
    const now0 = undoable ? await startOf(o, m.taskId) : null;
    const start = now0 && !now0.startsWith("起動しました") ? now0 : null;
    await client.chat.update({ channel: m.channel, ts: m.ts, ...doneMessage(m.identifier, m.title, `済: ${label}`, undoable ? m.key : null, start) });
    return { ...state, shown: null, lastDone: undoable ? { ...m, label, start } : prev };
  }

  async function dropUndo(state: State): Promise<State> {
    const prev = state.lastDone!;
    await client.chat.update({ channel: prev.channel, ts: prev.ts, ...doneMessage(prev.identifier, prev.title, `済: ${prev.label}`, null, prev.start ?? null) });
    return { ...state, lastDone: null };
  }

  /** The last handled message follows the runner: 「起動待ち: N 番目」 → 「起動しました」. */
  async function followStart(o: Org, state: State): Promise<State> {
    const last = state.lastDone;
    if (!last?.start) return state;
    const start = await startOf(o, last.taskId);
    if (!start || start === last.start) return state;
    await client.chat.update({ channel: last.channel, ts: last.ts, ...doneMessage(last.identifier, last.title, `済: ${last.label}`, last.key, start) });
    return { ...state, lastDone: { ...last, start } };
  }

  /** Post the secretary's new lines in the org conversation to the DM (the same lines the screen's chat shows). */
  async function relaySecretary(o: Org, state: State): Promise<State> {
    if (state.secretarySeq === null) {
      // Start watching now: earlier lines are not replayed.
      const last = (await store.listOrgMessages(o.id)).at(-1);
      return { ...state, secretarySeq: last?.seq ?? 0 };
    }
    const lines = await store.listOrgMessages(o.id, { afterSeq: state.secretarySeq });
    if (!lines.length) return state;
    const listening = (state.replyUntil ?? 0) > now().getTime();
    const channel = listening ? await ownerDm() : "";
    for (const m of listening ? lines.filter((l) => l.author === "secretary") : []) {
      await client.chat.postMessage({ ...NO_UNFURL, channel, ...noteMessage(`Chief of Staff: ${m.body}`) });
      log(`[${o.key}] secretary reply relayed (seq ${m.seq})`);
    }
    return { ...state, secretarySeq: lines.at(-1)!.seq };
  }

  /** Show the next item unless one is already waiting on the owner. An item handled elsewhere (the screen) is closed here. */
  async function syncNow(): Promise<void> {
    const o = await org();
    let state = await followStart(o, await relaySecretary(o, load(o)));
    const items = await queue(o);
    if (state.shown) {
      const shown = state.shown;
      if (items.some((i) => itemKey(i) === shown.key)) return save(o, state);
      const changed = items.some((i) => i.task.id === shown.taskId);
      // Handled on the screen, or changed: the ledger's undo may now point elsewhere, so 元に戻す leaves the DM.
      state = await markDone(o, state, shown, changed ? "内容が変わったので出し直します" : "画面で処理済み", false);
      if (state.lastDone) state = await dropUndo(state);
    }
    const item = items[0];
    if (item) state = await show(o, state, item);
    save(o, state);
  }

  const ignore = (who: string, what: string) => log(`ignored ${what} from ${who} (not the owner)`);

  /** Writes the action to the ledger. False when the ledger refused it (the item stays, with a note). */
  async function apply(o: Org, state: State, op: Op, opts2: { comment?: string } = {}): Promise<boolean> {
    const m = state.shown!;
    const current = async () => (await store.inboxQueue(o.id)).find((i) => itemKey(i) === m.key);
    /** What the owner saw is no longer what waits: do nothing, and show what waits now. */
    const stale = async () => {
      log(`[${o.key}] ${m.identifier}: ${op.label} refused (changed since shown)`);
      await syncNow();
      return false;
    };
    const item = await current();
    if (!item) return stale();
    const label = labelFor(item, op);
    try {
      if (op.action === "later") await store.snooze(m.taskId, new Date(now().getTime() + laterMs).toISOString());
      else {
        const [, , askId, expectedHash] = m.key.split(":");
        await store.act(m.taskId, op.action, { comment: opts2.comment, option: "option" in op ? op.option : undefined, askId: askId || undefined, expectedHash });
      }
      // the comment also stays on the task as the person's comment, like on the screen
      const said = opts2.comment?.trim();
      if (said) await store.comment(m.taskId, said, { kind: "human", name: "you" });
    } catch (err) {
      if (!(err instanceof SwarmBoardError)) throw err;
      if (!(await current())) return stale();
      log(`[${o.key}] ${m.identifier}: ${label} refused (${err.code})`);
      const msg = itemMessage(item, m.key, opts.webUrl);
      await client.chat.update({ channel: m.channel, ts: m.ts, text: msg.text, blocks: [...msg.blocks, refusedNote(label, err.message)] });
      return false;
    }
    log(`[${o.key}] ${m.identifier}: ${label}`);
    let next = await markDone(o, state, m, label, true);
    const head = (await queue(o))[0];
    if (head) next = await show(o, next, head);
    save(o, next);
    return true;
  }

  const short = (s: string) => (s.length > 60 ? `${s.slice(0, 60)}…` : s).replace(/\s+/g, " ");

  /** Hands the text to the secretary through the org conversation, like the screen's chat (the runner's secretary picks it up). */
  async function toSecretary(o: Org, state: State, text: string, choice: { id: string; p: Pending } | null): Promise<void> {
    await store.addOrgMessage(o.id, { author: "you", body: text });
    log(`[${o.key}] text sent to the secretary: ${short(text)}`);
    const note = noteMessage(`Chief of Staff に送りました: 「${text}」`);
    if (choice) await client.chat.update({ channel: choice.p.channel, ts: choice.p.ts, ...note });
    else await client.chat.postMessage({ ...NO_UNFURL, channel: await ownerDm(), ...note });
    const { [choice?.id ?? ""]: _, ...pending } = state.pending;
    save(o, { ...state, pending, replyUntil: now().getTime() + REPLY_WINDOW_MS });
  }

  /** A text in the DM: choices for the item shown, else straight to the secretary. */
  async function handleMessageNow(m: MessageInput): Promise<void> {
    if (m.user !== opts.user) return ignore(m.user, "text");
    const text = m.text.trim();
    if (!text) return;
    const o = await org();
    const state = load(o);
    log(`[${o.key}] text received: ${short(text)}`);
    const shown = state.shown;
    const item = shown ? (await store.inboxQueue(o.id)).find((i) => itemKey(i) === shown.key) : undefined;
    if (!shown || !item) return toSecretary(o, state, text, null);
    const channel = await ownerDm();
    const r = await client.chat.postMessage({ ...NO_UNFURL, channel, ...choiceMessage(item, text, m.ts) });
    save(o, { ...state, pending: { ...state.pending, [m.ts]: { text, itemKey: shown.key, channel, ts: r.ts ?? "" } } });
  }

  /** A choice pressed on a DM text's message: the text becomes the comment of the action (same path as the modal). */
  async function choose(o: Org, state: State, a: ActionInput): Promise<void> {
    const p = state.pending[a.value];
    if (!p) return log(`stale choice ${a.action_id} ignored`);
    if (a.action_id === "sb_csecretary") return toSecretary(o, state, p.text, { id: a.value, p });
    const action = CHOICES[a.action_id]!;
    const item = state.shown?.key === p.itemKey ? (await store.inboxQueue(o.id)).find((i) => itemKey(i) === p.itemKey) : undefined;
    if (!item) {
      log(`stale choice ${a.action_id} ignored`);
      return syncNow();
    }
    const label = choiceLabel(item, a.action_id);
    if (!(await apply(o, state, { action, label, exact: true }, { comment: p.text }))) return;
    await client.chat.update({ channel: p.channel, ts: p.ts, ...noteMessage(`済: ${label}「${p.text}」`) });
    const after = load(o);
    const { [a.value]: _, ...pending } = after.pending;
    save(o, { ...after, pending });
  }

  async function undo(o: Org, state: State): Promise<void> {
    const last = state.lastDone!;
    let r: Awaited<ReturnType<Store["undo"]>>;
    try {
      r = await store.undo(o.id);
    } catch (err) {
      if (!(err instanceof SwarmBoardError)) throw err;
      log(`[${o.key}] undo refused (${err.code})`);
      await client.chat.update({ channel: last.channel, ts: last.ts, ...doneMessage(last.identifier, last.title, `済: ${last.label}(元に戻せませんでした: ${err.message})`, null) });
      save(o, { ...state, lastDone: null });
      return;
    }
    log(`[${o.key}] undo ${r.undone.type} (${last.identifier})`);
    await client.chat.update({ channel: last.channel, ts: last.ts, ...doneMessage(last.identifier, last.title, `元に戻しました: ${last.label}`, null) });
    let next: State = { ...state, lastDone: null };
    // The restored item comes back first: the one on screen steps aside.
    if (next.shown) {
      const s = next.shown;
      await client.chat.update({ channel: s.channel, ts: s.ts, ...doneMessage(s.identifier, s.title, "あとで出し直します", null) });
      next = { ...next, shown: null };
    }
    const items = await queue(o);
    const restored = items.find((i) => i.task.id === last.taskId) ?? items[0];
    if (restored) next = await show(o, next, restored);
    save(o, next);
  }

  async function handleActionNow(a: ActionInput): Promise<void> {
    if (a.user !== opts.user) return ignore(a.user, `action ${a.action_id}`);
    const o = await org();
    const state = load(o);
    if (a.action_id === "sb_undo") {
      if (state.lastDone?.key !== a.value) return log(`stale undo ignored`);
      return undo(o, state);
    }
    if (a.action_id in CHOICES || a.action_id === "sb_csecretary") return choose(o, state, a);
    if (state.shown?.key !== a.value) return log(`stale button ${a.action_id} ignored`);
    const modal = WITH_COMMENT[a.action_id];
    if (modal) {
      if (!a.trigger_id) return;
      await client.views.open({ trigger_id: a.trigger_id, view: commentModal(modal.title, JSON.stringify({ key: a.value, action_id: a.action_id })) });
      return;
    }
    const opt = /^sb_opt_(\d+)$/.exec(a.action_id);
    const op: Op | undefined = opt ? { action: "go", label: `答えた`, option: Number(opt[1]) } : OPS[a.action_id];
    if (!op) return log(`unknown action ${a.action_id}`);
    await apply(o, state, op);
  }

  async function handleSubmitNow(s: SubmitInput): Promise<void> {
    if (s.user !== opts.user) return ignore(s.user, "comment");
    const o = await org();
    const state = load(o);
    const meta = JSON.parse(s.metadata) as { key?: string; action_id?: string };
    if (state.shown?.key !== meta.key) return log("stale comment ignored");
    const m = WITH_COMMENT[meta.action_id ?? ""];
    if (!m) return log(`unknown comment action ${meta.action_id}`);
    await apply(o, state, m, { comment: s.comment });
  }

  let seen: { seq: number; at: number } | null = null;
  /** Polling step: sync when the ledger's seq moved, and at least once a minute (snoozes end and the secretary reorders without an event). */
  async function tickNow(): Promise<void> {
    const seq = await store.latestSeq((await org()).id);
    const at = now().getTime();
    if (seen && seen.seq === seq && at - seen.at < RESYNC_MS) return;
    seen = { seq, at };
    await syncNow();
  }

  return {
    tick: () => serial(tickNow),
    sync: () => serial(syncNow),
    handleAction: (a: ActionInput) => serial(() => handleActionNow(a)),
    handleSubmit: (s: SubmitInput) => serial(() => handleSubmitNow(s)),
    handleMessage: (m: MessageInput) => serial(() => handleMessageNow(m)),
  };
}
