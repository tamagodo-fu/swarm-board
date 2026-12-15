// The owner's Inbox in a Slack DM: one item at a time, the head of the screen's Inbox. When another item
// becomes the head, the card is closed and the new head is posted, so the DM does not fall behind the screen.
// The Chief of Staff's reply brings a card again below it, so the conversation does not bury what waits.
// Buttons write to the ledger through core with the server's rules (act / 後回し = snooze / undo).
// Only the owner's clicks count; everyone else's are logged and ignored. Messages go only to the owner's DM.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { arrangedInbox, readStartQueue, startLine, startStatus, wakeRunner } from "@swarm-board/cli";
import { shownHash, SwarmBoardError, type HumanAction, type InboxItem, type Org, type ShownCard, type Store } from "@swarm-board/core";
import type { SlackClient } from "./client.ts";
import { commentModal, doneMessage, itemMessage, noteMessage, selfSendNote, questionOf, refusedNote } from "./view.ts";

/** Slack fetches a link to preview it: a URL an agent wrote must not be fetched just by being shown. */
const NO_UNFURL = { unfurl_links: false, unfurl_media: false } as const;

export interface SlackInboxOptions {
  store: Store;
  /** Org key or id. */
  org: string;
  client: SlackClient;
  /** The only Slack user who may act (U… or W…). Messages go only to the DM with this user. */
  user: string;
  /** Where the bot remembers the message on screen (survives restarts). */
  stateDir: string;
  /** The board's URL, for the 画面で開く link. */
  webUrl: string;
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
  /** When this card took the place of one still waiting (ms): a text typed just then may be about that one. */
  replacedAt?: number;
  /** 元に戻す or the Chief of Staff's reply brought this card over this head (its key): it stays until yet another head comes. */
  over?: string;
}

interface State {
  shown: Msg | null;
  /** The card the open comment modal belongs to: its comment still counts if the card is replaced meanwhile. */
  commenting?: Msg | null;
  /** `start`: the start line it shows (followed while it is the last handled message). */
  lastDone: (Msg & { label: string; start?: string | null }) | null;
  /** The org conversation is relayed to the DM after this seq (null: not watching yet). */
  chiefOfStaffSeq: number | null;
  /** The Chief of Staff's lines reach the DM only until this time (ms), set when the owner writes to it from Slack. */
  replyUntil?: number | null;
}

/** How long after a text from Slack the Chief of Staff's lines are relayed (it also talks on every ledger change). */
const REPLY_WINDOW_MS = 15 * 60_000;

/** A text this soon after a card was replaced goes to the Chief of Staff without a card: which one it means is unclear. */
const REPLACED_GRACE_MS = 2 * 60_000;

const EMPTY: State = { shown: null, lastDone: null, chiefOfStaffSeq: null };

type Op = { action: HumanAction; label: string; option?: number } | { action: "later"; label: string };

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
  if (item.ask?.kind === "permission" && op.action === "go") return "許可";
  if (item.ask?.kind === "permission" && op.action === "reject") return "拒否";
  if (item.ask && "option" in op && op.option !== undefined) {
    const o = questionOf(item.ask).options[op.option];
    return `答えた: ${o?.label ?? op.option}`;
  }
  return op.label;
}

const cardOf = ({ task, kind, ask }: InboxItem): ShownCard => ({
  identifier: task.identifier,
  title: task.title,
  kind: kind === "ask" ? (ask!.kind === "permission" ? "permission" : "question") : kind,
  ...(ask ? { askId: ask.id } : {}),
});

/** Sync at least this often even when the ledger is quiet. */
const RESYNC_MS = 60_000;

/**
 * Identifies exactly what a message showed. A button carries it, and a click acts only while the item still has
 * the same key: a changed output, definition or ask makes the old message stale.
 */
const itemKey = (i: InboxItem) =>
  // a send's button names what approving does, so a changed setting makes the message stale too
  `${i.task.id}:${i.kind}:${i.ask?.id ?? ""}:${shownHash(i.task, i.ask)}${i.task.output?.send ? `:${i.task.sendsOnApproval}` : ""}`;

export function createSlackInbox(opts: SlackInboxOptions) {
  const { store, client } = opts;
  const log = opts.log ?? (() => {});
  const now = opts.now ?? (() => new Date());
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

  /** The DM with the owner. Refuses anything that is not a direct message channel. */
  async function ownerDm(): Promise<string> {
    if (dm) return dm;
    const r = await client.conversations.open({ users: opts.user });
    const id = r.channel?.id;
    if (!id || !id.startsWith("D")) throw new Error(`not a DM channel: ${id ?? "(none)"}`);
    dm = id;
    return id;
  }

  /** Items to show, in the screen's order. Put-off items (後回し) wait in the screen. */
  async function queue(o: Org): Promise<InboxItem[]> {
    return arrangedInbox(await store.inboxQueue(o.id), opts.stateDir, o.key).filter((i) => !i.snoozed);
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

  /** Post the Chief of Staff's new lines in the org conversation to the DM (the same lines the screen's chat shows).
   * `talked`: null when nothing was posted, else the tasks those lines talk about, the latest line's first. */
  async function relayChiefOfStaff(o: Org, state: State): Promise<{ state: State; talked: string[] | null }> {
    if (state.chiefOfStaffSeq === null) {
      // Start watching now: earlier lines are not replayed.
      const last = (await store.listOrgMessages(o.id)).at(-1);
      return { state: { ...state, chiefOfStaffSeq: last?.seq ?? 0 }, talked: null };
    }
    const lines = await store.listOrgMessages(o.id, { afterSeq: state.chiefOfStaffSeq });
    if (!lines.length) return { state, talked: null };
    const listening = (state.replyUntil ?? 0) > now().getTime();
    const channel = listening ? await ownerDm() : "";
    const replies = listening ? lines.filter((l) => l.author === "chief-of-staff") : [];
    for (const m of replies) {
      await client.chat.postMessage({ ...NO_UNFURL, channel, ...noteMessage(`Chief of Staff: ${m.body}`) });
      log(`[${o.key}] Chief of Staff reply relayed (seq ${m.seq})`);
    }
    const talked = replies.length ? replies.toReversed().flatMap((m) => m.refs) : null;
    return { state: { ...state, chiefOfStaffSeq: lines.at(-1)!.seq }, talked };
  }

  /** Close the card on screen (no buttons stay on it) and post `item` as the card. */
  async function replaceCard(o: Org, state: State, item: InboxItem, why: string): Promise<State> {
    const s = state.shown!;
    await client.chat.update({ channel: s.channel, ts: s.ts, ...doneMessage(s.identifier, s.title, why, null) });
    return show(o, { ...state, shown: null }, item);
  }

  /** Keep the DM on the head of the Inbox. An item handled elsewhere (the screen) or no longer first is closed here.
   * After the Chief of Staff's reply, the card comes again below it, as on the screen's chat: the task the reply talks
   * about if it waits, else the one the DM was on. */
  async function syncNow(): Promise<void> {
    const o = await org();
    const relayed = await relayChiefOfStaff(o, load(o));
    const { talked } = relayed;
    let state = await followStart(o, relayed.state);
    const items = await queue(o);
    const talkedItem = talked?.map((r) => items.find((i) => i.task.identifier === r)).find((i) => i !== undefined);
    if (state.shown) {
      const shown = state.shown;
      if (items.some((i) => itemKey(i) === shown.key)) {
        const head = items[0]!;
        const stays = itemKey(head) === shown.key || itemKey(head) === shown.over;
        if (stays && !talked) return save(o, state);
        const next = talkedItem ?? (stays ? items.find((i) => itemKey(i) === shown.key)! : head);
        const key = itemKey(next);
        const why = talked ? "下に出し直しました" : "Inbox の先頭が変わったので、あとで出し直します";
        state = await replaceCard(o, state, next, why);
        // a card that is not the head stays until yet another head comes
        const over = key === itemKey(head) ? undefined : itemKey(head);
        const replacedAt = key === shown.key ? shown.replacedAt : now().getTime();
        return save(o, { ...state, shown: { ...state.shown!, over, replacedAt } });
      }
      const changed = items.some((i) => i.task.id === shown.taskId);
      const unsent = !changed && (await selfSend(shown));
      // Handled on the screen, or changed: the ledger's undo may now point elsewhere, so 元に戻す leaves the DM.
      state = await markDone(o, state, shown, changed ? "内容が変わったので出し直します" : unsent ? "画面で処理済み(未送信なので自分で送ってください)" : "画面で処理済み", false);
      if (unsent) await client.chat.postMessage({ ...NO_UNFURL, channel: shown.channel, ...unsent });
      if (state.lastDone) state = await dropUndo(state);
    }
    const item = talkedItem ?? items[0];
    if (item) {
      state = await show(o, state, item);
      if (item !== items[0]) state = { ...state, shown: { ...state.shown!, over: itemKey(items[0]!) } };
    }
    save(o, state);
  }

  /** The note for a review approved without sending: the shown item is Done and its output still names the send. */
  async function selfSend(shown: { key: string; taskId: string; identifier: string }) {
    if (shown.key.split(":")[1] !== "review") return null;
    const t = await store.getTask(shown.taskId);
    return t?.state.name === "Done" && t.output?.send ? selfSendNote(t.identifier, t.output) : null;
  }

  const ignore = (who: string, what: string) => log(`ignored ${what} from ${who} (not the owner)`);

  /** Posts why a typed comment did not count, then the comment itself, in pieces short enough not to be cut. */
  async function returnComment(channel: string, why: string, comment: string): Promise<void> {
    for (const text of [why, ...(comment.match(/[\s\S]{1,2000}/g) ?? [])]) await client.chat.postMessage({ ...NO_UNFURL, channel, ...noteMessage(text) });
  }

  /** Writes the action on the card `m` to the ledger. False when the ledger refused it (the item stays, with a note).
   * `m` is the card on screen, or one replaced while its comment was being typed. */
  async function apply(o: Org, state: State, m: Msg, op: Op, opts2: { comment?: string } = {}): Promise<boolean> {
    const replaced = state.shown?.key !== m.key;
    /** A replaced card has no buttons to try again with: hand the typed words back. */
    const back = (why: string) => returnComment(m.channel, `${m.identifier} へのコメントは反映できませんでした(${why})`, opts2.comment ?? "");
    const current = async () => (await store.inboxQueue(o.id)).find((i) => itemKey(i) === m.key);
    /** What the owner saw is no longer what waits: do nothing, and show what waits now. */
    const stale = async () => {
      log(`[${o.key}] ${m.identifier}: ${op.label} refused (changed since shown)`);
      if (replaced) await back("内容が変わりました");
      await syncNow();
      return false;
    };
    const item = await current();
    if (!item) return stale();
    const label = labelFor(item, op);
    try {
      if (op.action === "later") await store.snooze(m.taskId);
      else {
        const [, , askId, expectedHash] = m.key.split(":");
        await store.act(m.taskId, op.action, { comment: opts2.comment, option: "option" in op ? op.option : undefined, askId: askId || undefined, expectedHash });
      }
      // the comment also stays on the task as the person's comment, like on the screen
      const said = opts2.comment?.trim();
      if (said) await store.comment(m.taskId, said, { kind: "human", name: "you" }, { keepSend: true });
    } catch (err) {
      if (!(err instanceof SwarmBoardError)) throw err;
      if (!(await current())) return stale();
      log(`[${o.key}] ${m.identifier}: ${label} refused (${err.code})`);
      if (replaced) {
        await back(err.message);
        return false;
      }
      const msg = itemMessage(item, m.key, opts.webUrl);
      await client.chat.update({ channel: m.channel, ts: m.ts, text: msg.text, blocks: [...msg.blocks, refusedNote(label, err.message)] });
      return false;
    }
    log(`[${o.key}] ${m.identifier}: ${label}`);
    const unsent = op.action === "later" ? null : await selfSend(m);
    let next = await markDone(o, state, m, unsent ? `${label}(未送信なので自分で送ってください)` : label, true);
    if (unsent) await client.chat.postMessage({ ...NO_UNFURL, channel: m.channel, ...unsent });
    const head = (await queue(o))[0];
    // acting on a replaced card leaves the card on screen where it is
    if (replaced) next = { ...next, shown: state.shown };
    else if (head) next = await show(o, next, head);
    save(o, next);
    return true;
  }

  const short = (s: string) => (s.length > 60 ? `${s.slice(0, 60)}…` : s).replace(/\s+/g, " ");

  /** A text in the DM goes to the Chief of Staff through the org conversation, like the screen's chat (the runner's
   * Chief of Staff picks it up). The item shown goes with it as context: the words decide what they are about. */
  async function handleMessageNow(m: MessageInput): Promise<void> {
    if (m.user !== opts.user) return ignore(m.user, "text");
    const text = m.text.trim();
    if (!text) return;
    const o = await org();
    const state = load(o);
    log(`[${o.key}] text received: ${short(text)}`);
    const shown = state.shown;
    const item = shown ? (await store.inboxQueue(o.id)).find((i) => itemKey(i) === shown.key) : undefined;
    const unclear = !!item && !!shown!.replacedAt && now().getTime() - shown!.replacedAt < REPLACED_GRACE_MS;
    const card = item && !unclear ? cardOf(item) : undefined;
    await store.addOrgMessage(o.id, { author: "you", body: text, card });
    wakeRunner(opts.stateDir); // the runner's Chief of Staff (and its quick answer) takes it now, not at its next look
    log(`[${o.key}] text sent to the Chief of Staff${card ? ` (card ${card.identifier})` : ""}: ${short(text)}`);
    // The Chief of Staff cannot allow or deny: that stays the owner's button.
    const hint = unclear
      ? "\nカードを出し直した直後なので、どのカードの話かは付けていません"
      : card?.kind === "permission" ? "\n許可・拒否はカードのボタンで押してください" : "";
    await client.chat.postMessage({ ...NO_UNFURL, channel: await ownerDm(), ...noteMessage(`Chief of Staff に送りました: 「${text}」${hint}`) });
    save(o, { ...state, replyUntil: now().getTime() + REPLY_WINDOW_MS });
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
    if (restored) {
      next = await show(o, next, restored);
      const head = itemKey(items[0]!);
      if (head !== next.shown!.key) next = { ...next, shown: { ...next.shown!, over: head } };
    }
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
    if (state.shown?.key !== a.value) return log(`stale button ${a.action_id} ignored`);
    const modal = WITH_COMMENT[a.action_id];
    if (modal) {
      if (!a.trigger_id) return;
      await client.views.open({ trigger_id: a.trigger_id, view: commentModal(modal.title, JSON.stringify({ key: a.value, action_id: a.action_id })) });
      save(o, { ...state, commenting: state.shown });
      return;
    }
    const opt = /^sb_opt_(\d+)$/.exec(a.action_id);
    const op: Op | undefined = opt ? { action: "go", label: `答えた`, option: Number(opt[1]) } : OPS[a.action_id];
    if (!op) return log(`unknown action ${a.action_id}`);
    await apply(o, state, state.shown, op);
  }

  async function handleSubmitNow(s: SubmitInput): Promise<void> {
    if (s.user !== opts.user) return ignore(s.user, "comment");
    const o = await org();
    const state = load(o);
    const meta = JSON.parse(s.metadata) as { key?: string; action_id?: string };
    const card = [state.shown, state.commenting].find((c) => c && c.key === meta.key);
    if (!card) {
      log("stale comment returned");
      return returnComment(await ownerDm(), "コメントは反映できませんでした(カードが入れ替わりました)", s.comment);
    }
    const m = WITH_COMMENT[meta.action_id ?? ""];
    if (!m) return log(`unknown comment action ${meta.action_id}`);
    await apply(o, state, card, m, { comment: s.comment });
  }

  let seen: { seq: number; at: number } | null = null;
  /** Polling step: sync when the ledger's seq moved, and at least once a minute (a due date moves the head without an event). */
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
