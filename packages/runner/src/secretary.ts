// The secretary (PRD §4.12): one per org. On each ledger event or message, one model call decides the
// inbox order and where your message goes. It never approves, sends or archives: we apply only
// `order` and `route`, and a route can only comment on a task or file a new Triage task.
// While the secretary's herdr tab is open, your messages are typed into its chat instead and answered there
// (secretary-window.ts); `claude -p` still orders the inbox, and answers when the tab cannot.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inOrder, readChiefOfStaffOrder, writeChiefOfStaffOrder } from "@swarm-board/cli";
import type { InboxItem, Org, OrgMessage, Store } from "@swarm-board/core";
import type { Env } from "./exec.ts";
import { createHerdr, type Herdr } from "./herdr.ts";
import { callModel, parseJsonReply, type ModelChoice, type Provider } from "./llm.ts";
import { initiativeWorkFirst } from "./inbox-order.ts";
import { ensureSbShim } from "./runner.ts";
import { GBRAIN_READ_TOOLS, writeGbrainConfig, type GbrainConfig } from "./secretary-gbrain.ts";
import { readsSlack, SLACK_SERVER } from "./secretary-slack.ts";
import { loadOrgJudgment, secretaryRules } from "./judgment-skill.ts";
import { logDecision } from "./secretary-cases.ts";
import { filesNote, withFiles } from "./secretary-files.ts";
import { replyRefs } from "./secretary-refs.ts";
import { livePane, paneLine, paneState, type Inflight, type LivePane, type PaneItem } from "./secretary-pane.ts";
import { cardNote, inboxView, paneBrief, secretaryPrompt } from "./secretary-prompt.ts";
import { afterActs, applyRoute, parseRoute, type Route } from "./secretary-route.ts";
import { actAccess, lookupAccess, pipelineFacts, rootsText, startFacts } from "./secretary-tools.ts";
import { noteUnbacked, openCall, unbackedClaims, type Act } from "./secretary-claims.ts";
import { takeSaidInWindow } from "./window-said.ts";

export type Trigger =
  | { kind: "event"; note?: string }
  /** `model`: the secretary model picked in the compose box. `seq`: the message's place in the conversation.
   * `files`: what it is told with it apart from your words: the files given with it (secretary-files.ts) and the
   * card the Slack DM showed. */
  | { kind: "message"; text: string; model?: string | null; seq?: number; files?: string };

export { parseRoute, type Route };

export interface SecretaryResult {
  /** Inbox identifiers, in the order to show them (one at a time). */
  order: string[];
  /** What the secretary says in the conversation ("" = nothing). */
  say: string;
  route: Route;
  /** Identifier of the task a message was passed to / created as. */
  routedTo: string | null;
  /** What the secretary wrote through `sb secretary` in this call (as the human asked). */
  acts: Act[];
  /** What `say` claims was done that nothing written in this call backs (noted in `say`). */
  unbacked: string[];
}

export interface SecretaryState {
  date: string;
  sessionId: string | null;
  fingerprint: string;
  order: string[];
  updatedAt: string;
  /** The org conversation up to here is known to the session (lines after it came from the other windows). */
  seenSeq?: number;
  /** The screens follow `order` (see cli/chief-of-staff-order.ts). */
  arranged?: boolean;
  /** Hash of the rules this session was started with. */
  rules?: string;
}

export interface SecretaryOptions {
  store: Store;
  org: string;
  env: Env;
  stateDir: string;
  provider?: Provider;
  model?: string;
  /** Used when the main provider fails (e.g. Claude unavailable). */
  fallback?: ModelChoice | null;
  /** Delivers a routed message to the task's running agent (see deliver.ts). */
  deliverToTask?: (taskId: string, text: string) => Promise<void>;
  /** tools.json `projectRoots`: the folders it may read. */
  projectRoots?: readonly string[];
  /** The screen and the Slack DM show what waits in its order (tools.json `chiefOfStaff.arrangeInbox`). */
  arrangeInbox?: boolean;
  /** Where the secretary's chat tab lives. */
  herdr?: Herdr;
  now?: () => Date;
}

/** A typed line the chat has not reported after this long did not arrive (a dialog, a stuck pane). */
const ARRIVE_MS = 60_000;
/** An Inbox turn whose pane is idle or gone this long ended without its answer (Esc, a failed hook, a closed tab). */
const ABANDON_MS = 60_000;
/** Said once when the answer takes long: the screen gives up after 5 minutes. */
const SLOW_MS = 4 * 60_000;
const WAITS = {
  working: "Chief of Staff の tab が作業中なので、終わってから答えます。",
  blocked: "Chief of Staff の tab が許可待ちなので、tab で許可か拒否を選んだ後に答えます。",
};
const SLOW = "Chief of Staff の tab で処理中です。終わり次第ここに答えます。";
const LOST = (text: string) => `Chief of Staff の tab で答えが出ないまま終わりました。もう一度送ってください: ${text.length > 80 ? `${text.slice(0, 80)}…` : text}`;
/** The secretary thinks on Fable 5.2; the latest Opus takes over when Fable is busy or at its limit. */
export const SECRETARY_MODEL = "claude-fable-5-2";
const OPUS: ModelChoice = { provider: "claude", model: "opus" };
/** Messages of the org conversation given to a new day's session. */
const RECENT = 30;
export { READ_ONLY_SB } from "./secretary-tools.ts";

export function createSecretary(opts: SecretaryOptions) {
  const { store, env } = opts;
  const now = opts.now ?? (() => new Date());
  const herdr = opts.herdr ?? createHerdr(env);
  /** In memory only: a restarted runner may say "処理中" again or wait a minute longer. */
  const idleSince = new Map<number, number>();
  const slowSaid = new Set<number>();

  async function org(): Promise<Org> {
    const o = await store.getOrg(opts.org);
    if (!o) throw new Error(`org not found: ${opts.org}`);
    return o;
  }

  const load = (o: Org) => readChiefOfStaffOrder<SecretaryState>(opts.stateDir, o.key);
  const save = (o: Org, state: SecretaryState) => writeChiefOfStaffOrder(opts.stateDir, o.key, state);
  const rulesHash = (o: Org) => createHash("sha256").update(secretaryRules(loadOrgJudgment(env, o.key))).digest("hex");
  /** What a new look would be taken of. Arranging, edited rules count too: they are tried at once. */
  const seen = async (o: Org) => `${fingerprint(await store.inboxQueue(o.id))}${opts.arrangeInbox ? `:${rulesHash(o)}` : ""}`;

  async function ask(o: Org, prompt: string, state: SecretaryState | null, today: string, trigger: Trigger, gbrain: GbrainConfig | null, slack: boolean, callVars: Record<string, string>) {
    const picked = trigger.kind === "message" && trigger.model ? trigger.model : undefined;
    // A codex setting (llm.ts) gets claude's defaults: its model names are not claude's.
    const model = picked ?? (opts.provider === "codex" ? undefined : opts.model) ?? SECRETARY_MODEL;
    // claude's --fallback-model covers a busy model only; a usage limit is an error, answered by `fallback` below.
    const fallback = opts.fallback === undefined || opts.fallback?.provider === "codex" ? OPUS : opts.fallback;
    const backup = fallback && fallback.model !== model ? fallback.model : undefined;
    const primary: ModelChoice = { provider: "claude", model, ...(backup ? { fallbackModel: backup } : {}) };
    const resume = state?.date === today ? state.sessionId : null;
    // The model runs in the state dir (no repository, nothing to edit).
    mkdirSync(opts.stateDir, { recursive: true });
    // Both resume the same session, so both get the lookups: a session whose tools vanish on a ledger event writes
    // its tool calls as text (2026-11-27). Only your message gets the acts you may ask for in it.
    const access = trigger.kind === "message" ? actAccess(env, opts.stateDir, o.id, gbrain, opts.projectRoots, slack) : lookupAccess(env, opts.stateDir, o.id, null, opts.projectRoots, slack);
    const callEnv = { ...env, ...callVars, SWARM_BOARD_ORG: o.key, SWARM_BOARD_STATE_DIR: opts.stateDir, PATH: [ensureSbShim(opts.stateDir), env.PATH].filter(Boolean).join(":") };
    try {
      return await callModel(primary, prompt, resume, callEnv, opts.stateDir, access);
    } catch (err) {
      if (!fallback || /ANTHROPIC_API_KEY/.test(String(err))) throw err;
      return await callModel(fallback, prompt, null, callEnv, opts.stateDir, access);
    }
  }

  /** `holdBack`: the first message the chat still has to answer — this call sees nothing from there on. */
  async function run(trigger: Trigger, holdBack = Infinity): Promise<SecretaryResult> {
    const o = await org();
    const inbox = await store.inboxQueue(o.id);
    const initiatives = await store.listInitiatives(o.id);
    const state = load(o);
    const today = now().toISOString().slice(0, 10);
    const rules = rulesHash(o);
    const continuing = state?.date === today && (!opts.arrangeInbox || state.rules === rules);
    // A new session (each day) starts from the recent conversation instead of yesterday's session.
    const before = Math.min(trigger.kind === "message" && trigger.seq !== undefined ? trigger.seq : Infinity, holdBack);
    // A continuing session gets what was said since its last turn in the other windows (the herdr chat).
    const after = continuing ? state?.seenSeq ?? Infinity : -Infinity;
    const recent = (await store.listOrgMessages(o.id)).filter((m) => m.seq > after && m.seq < before);
    // gbrain only for your message; its config file lives just for this call.
    const slack = readsSlack(env, o.key);
    const gbrain = trigger.kind === "message" ? writeGbrainConfig(env, opts.stateDir, slack ? [SLACK_SERVER] : []) : null;
    // Your message's words are what `sb secretary` checks each write against; it logs what it wrote here.
    const call = trigger.kind === "message" ? openCall(opts.stateDir, trigger.text) : null;
    let reply;
    let acts: Act[] = [];
    try {
      const starts = trigger.kind === "message" ? await startFacts(store, o, opts.stateDir) : "";
      const pipeline = opts.arrangeInbox ? await pipelineFacts(store, o, opts.stateDir, inbox, now()) : "";
      const prompt = secretaryPrompt(o, inbox, trigger, continuing, recent.slice(-RECENT).map((m) => withFiles(opts.stateDir, m)), gbrain !== null, loadOrgJudgment(env, o.key), starts, opts.projectRoots, initiatives, slack, pipeline);
      reply = await ask(o, prompt, continuing ? state : null, today, trigger, gbrain, slack, call?.vars ?? {});
      acts = call?.acts() ?? [];
    } catch (err) {
      // An order that is no longer looked after would bury what arrives: back to the ledger's order.
      const last = load(o);
      if (last?.arranged) save(o, { ...last, arranged: false, fingerprint: "" });
      throw err;
    } finally {
      gbrain?.remove();
      call?.close();
    }
    const parsed = parseSecretaryReply(reply.text);
    // Arranging, its order is what the person sees: no tiers over it, and an empty reply keeps the last one.
    const proposed = opts.arrangeInbox && !(Array.isArray(parsed.order) && parsed.order.length) ? state?.order : parsed.order;
    const reconciled = reconcileOrder(inbox, proposed);
    // The card on screen: arranging, the head of the last order that still waits.
    const current = opts.arrangeInbox && state ? inOrder(inbox, state.order)[0]?.task.identifier : state?.order[0];
    const order = keepCurrentFirst(opts.arrangeInbox ? reconciled : initiativeWorkFirst(reconciled, inbox, initiatives), current);
    const { route, filed } = afterActs(parseRoute(parsed.route), acts);
    const routedTo = trigger.kind === "message" ? ((await applyRoute(store, o, route, trigger.text, opts.deliverToTask)) ?? filed) : null;
    const said = typeof parsed.say === "string" ? parsed.say.trim() : "";
    const unbacked = trigger.kind === "message" ? unbackedClaims(said, acts, routedTo) : [];
    const say = noteUnbacked(said, unbacked);
    if (say) await store.addOrgMessage(o.id, { author: "secretary", body: say, refs: trigger.kind === "message" ? replyRefs(said, acts, routedTo, inbox.map((i) => i.task.identifier)) : [] });
    logDecision(opts.stateDir, o.key, {
      at: now().toISOString(),
      trigger: trigger.kind === "message" ? { kind: "message", ...(trigger.seq !== undefined ? { seq: trigger.seq } : {}) } : { kind: "event" },
      views: inbox.map((i) => inboxView(i, initiatives)),
      order,
      route: route.kind === "task" ? { kind: "task", task: route.task } : { kind: route.kind },
      routedTo,
      ...(acts.length ? { acts } : {}),
      ...(unbacked.length ? { unbacked } : {}),
    });
    save(o, {
      date: today,
      sessionId: reply.sessionId,
      fingerprint: await seen(o),
      order,
      arranged: !!opts.arrangeInbox,
      rules,
      updatedAt: now().toISOString(),
      seenSeq: Math.min(await store.latestSeq(o.id), holdBack - 1),
    });
    return { order, say, route, routedTo, acts, unbacked };
  }

  const claimsDir = (o: Org) => join(opts.stateDir, "secretary", "claims", o.key);

  /** Where the last look stopped: the newest claimed message, else the secretary's last line. */
  async function lookedUpTo(o: Org): Promise<number> {
    try {
      return Number(readFileSync(join(claimsDir(o), "cursor"), "utf8")) || 0;
    } catch {
      const said = (await store.listOrgMessages(o.id)).filter((m) => m.author === "secretary");
      return said.at(-1)?.seq ?? 0;
    }
  }

  /** Takes the message for this process. Another runner (server sink, sb-runner) may race for it. */
  function claim(o: Org, m: OrgMessage): boolean {
    mkdirSync(claimsDir(o), { recursive: true });
    try {
      writeFileSync(join(claimsDir(o), String(m.seq)), "", { flag: "wx" });
    } catch {
      return false;
    }
    writeFileSync(join(claimsDir(o), "cursor"), String(m.seq));
    return true;
  }

  const say = (o: Org, body: string) => store.addOrgMessage(o.id, { author: "secretary", body });

  /** Types the oldest waiting message into the free chat. False when herdr refused. */
  async function typeInto(o: Org, pane: string, item: PaneItem): Promise<boolean> {
    const chat = paneState(opts.stateDir, o.key);
    const inbox = await store.inboxQueue(o.id);
    const initiatives = await store.listInitiatives(o.id);
    const views = inbox.map((i) => inboxView(i, initiatives));
    const order = reconcileOrder(inbox, load(o)?.order);
    const rules = secretaryRules(loadOrgJudgment(env, o.key)).replace("{org}", o.name).replace("{roots}", rootsText(opts.projectRoots));
    const brief = paneBrief(rules, views, await startFacts(store, o, opts.stateDir));
    if (!chat.send({ ...item, sentAt: now().toISOString(), received: false, brief, views, order })) return true;
    chat.dequeue(item.seq);
    try {
      await herdr.prompt(pane, paneLine(item.text));
      return true;
    } catch {
      chat.clearInflight();
      chat.enqueue(item);
      return false;
    }
  }

  /** The message in the chat: still on its way, being answered, or lost. False when the chat does not take it. */
  async function lookAfter(o: Org, i: Inflight, target: LivePane | null): Promise<boolean> {
    const chat = paneState(opts.stateDir, o.key);
    const age = now().getTime() - Date.parse(i.sentAt);
    const free = target?.status === "idle" || target?.status === "done";
    if (!i.received) {
      if (target && (target.status === "working" || age < ARRIVE_MS)) return true;
      chat.clearInflight();
      chat.enqueue(i);
      return false;
    }
    const stopped = !target || free;
    if (!stopped) idleSince.delete(i.seq);
    else if (!idleSince.has(i.seq)) idleSince.set(i.seq, now().getTime());
    if (stopped && now().getTime() - idleSince.get(i.seq)! >= ABANDON_MS) {
      // Not answered again: it may already have written something.
      chat.clearInflight();
      await say(o, LOST(i.text));
    } else if (age >= SLOW_MS && !slowSaid.has(i.seq)) {
      slowSaid.add(i.seq);
      await say(o, SLOW);
    }
    return target !== null;
  }

  /** Hands the waiting messages to the chat one at a time, or answers them with `claude -p` when it cannot. */
  async function hand(o: Org): Promise<SecretaryResult[]> {
    const chat = paneState(opts.stateDir, o.key);
    const inflight = chat.inflight();
    if (!inflight && !chat.queued().length) return [];
    let target = await livePane(herdr, opts.stateDir, o.key);
    if (inflight && !(await lookAfter(o, inflight, target))) target = null;
    if (target && !chat.inflight()) {
      const next = chat.queued()[0];
      if (next && (target.status === "idle" || target.status === "done") && !(await typeInto(o, target.pane, next))) target = null;
    }
    if (target) {
      const waiting = chat.queued().filter((q) => !q.noticed);
      if (waiting.length) {
        await say(o, WAITS[target.status === "blocked" ? "blocked" : "working"]);
        for (const q of waiting) chat.enqueue({ ...q, noticed: true });
      }
      return [];
    }
    const results: SecretaryResult[] = [];
    for (const q of chat.queued()) {
      chat.dequeue(q.seq);
      results.push(await run({ kind: "message", text: q.text, model: q.model, seq: q.seq, files: q.files }));
    }
    return results;
  }

  /** Takes your messages in the org conversation that came after the last look, oldest first, and answers them
   * (returned: those `claude -p` answered now). */
  async function catchUp(pick: { model?: string | null } = {}): Promise<SecretaryResult[]> {
    const o = await org();
    const after = await lookedUpTo(o);
    for (const m of await store.listOrgMessages(o.id, { afterSeq: after })) {
      // A line typed in the herdr chat was answered there.
      if (m.author !== "you" || !claim(o, m) || takeSaidInWindow(opts.stateDir, o.key, m.body)) continue;
      paneState(opts.stateDir, o.key).enqueue({ seq: m.seq, text: m.body, model: pick.model ?? null, noticed: false, files: [cardNote(m.card), filesNote(opts.stateDir, m)].filter(Boolean).join("\n\n") });
    }
    return hand(o);
  }

  /** Call on any ledger change: answers new messages, else runs only when what waits on you changed. */
  async function onLedgerChange(): Promise<SecretaryResult | null> {
    const answered = await catchUp();
    if (answered.length) return answered.at(-1)!;
    const o = await org();
    if (load(o)?.fingerprint === (await seen(o))) return null;
    return run({ kind: "event" }, paneState(opts.stateDir, o.key).pendingSeqs()[0]);
  }

  return { run, catchUp, onLedgerChange, state: async () => load(await org()) };
}

/** Keep only identifiers that are really in the inbox; append the ones the model left out, in core order. */
function reconcileOrder(inbox: InboxItem[], proposed: unknown): string[] {
  const waiting = inbox.map((i) => i.task.identifier);
  const picked = Array.isArray(proposed) ? proposed.filter((x): x is string => typeof x === "string" && waiting.includes(x)) : [];
  const unique = [...new Set(picked)];
  return [...unique, ...waiting.filter((id) => !unique.includes(id))];
}

/** The item the human is looking at (the previous first) stays first while it still waits; the rest follow in the new order. */
function keepCurrentFirst(order: string[], current: string | undefined): string[] {
  if (!current || !order.includes(current)) return order;
  return [current, ...order.filter((id) => id !== current)];
}

/** The reply's JSON. A model that lost its tools writes the tool call as text: name it, and do not show it. */
function parseSecretaryReply(text: string): Record<string, unknown> {
  if (!/^\s*\{/.test(text) && /<(invoke|parameter)[\s>]/.test(text)) {
    throw new Error("secretary reply was a tool call written as text (the tool was not available), not the JSON reply");
  }
  return parseJsonReply(text);
}

function fingerprint(inbox: InboxItem[]): string {
  const key = inbox.map((i) => [i.task.id, i.kind, i.ask?.id ?? "", i.task.version, i.snoozed]);
  return createHash("sha256").update(JSON.stringify(key)).digest("hex");
}
