// The Chief of Staff (PRD §4.12): one, over every org of the board (`org` ALL; a board of one org has that org's). On each ledger event or message, one model call decides the
// inbox order and where your message goes. It never approves, sends or archives: we apply only
// `order` and `route`, and a route can only comment on a task or file a new Triage task.
// While the Chief of Staff's herdr tab is open, your messages are typed into its chat instead and answered there
// (chief-of-staff-window.ts); `claude -p` still orders the inbox, and answers when the tab cannot.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inOrder, readChiefOfStaffOrder, writeChiefOfStaffOrder } from "@swarm-board/cli";
import type { InboxItem, Org, OrgMessage, Store } from "@swarm-board/core";
import { allOrgsNote, hasSlack, orgsOf, withOrgLines, type SeenIn } from "./all-orgs.ts";
import { CommandError, type Env } from "./exec.ts";
import { createHerdr, type Herdr } from "./herdr.ts";
import { callModel, MAX_INLINE_PROMPT_BYTES, parseJsonReply, type ModelChoice, type Provider } from "./llm.ts";
import { initiativeWorkFirst } from "./inbox-order.ts";
import { ensureSbShim } from "./runner.ts";
import { GBRAIN_READ_TOOLS, writeGbrainConfig, type GbrainConfig } from "./chief-of-staff-gbrain.ts";
import { SLACK_SERVER } from "./chief-of-staff-slack.ts";
import { loadOrgJudgment, chiefOfStaffRules } from "./judgment-skill.ts";
import { logDecision, logView } from "./chief-of-staff-cases.ts";
import { filesNote, withFiles } from "./chief-of-staff-files.ts";
import { replyRefs } from "./chief-of-staff-refs.ts";
import { livePane, paneLine, paneState, type Inflight, type LivePane, type PaneItem } from "./chief-of-staff-pane.ts";
import { cardNote, inboxView, paneBrief, chiefOfStaffPrompt } from "./chief-of-staff-prompt.ts";
import { pickedModel, QUICK_MODEL, quickAnswer, quickPrompt } from "./chief-of-staff-quick.ts";
import { afterActs, applyRoute, notFiled, parseRoute, type Route } from "./chief-of-staff-route.ts";
import { actAccess, denyOtherQueues, lookupAccess, pipelineFacts, rootsText, startFacts } from "./chief-of-staff-tools.ts";
import { noteUnbacked, openCall, recordedActsReply, unbackedClaims, type Act } from "./chief-of-staff-claims.ts";
import { CODEX_BOARD_READS, codexChatTurn } from "./chief-of-staff-codex.ts";
import { CHIEF_OF_STAFF_LIMIT, claudeWorkersHeld, heldUntil, holdModel, limitLine, resetTime } from "./model-limits.ts";
import { takeSaidInWindow } from "./window-said.ts";

export type Trigger =
  | { kind: "event"; note?: string }
  /** `model`: the Chief of Staff model picked in the compose box. `seq`: the message's place in the conversation.
   * `files`: what it is told with it apart from your words: the files given with it (chief-of-staff-files.ts) and the
   * card the Slack DM showed. */
  | { kind: "message"; text: string; model?: string | null; seq?: number; files?: string; replay?: boolean };

export { parseRoute, type Route };

export interface ChiefOfStaffResult {
  /** Inbox identifiers, in the order to show them (one at a time). */
  order: string[];
  /** What the Chief of Staff says in the conversation ("" = nothing). */
  say: string;
  route: Route;
  /** Identifier of the task a message was passed to / created as. */
  routedTo: string | null;
  /** What the Chief of Staff wrote through `sb chief-of-staff` in this call (as the human asked). */
  acts: Act[];
  /** What `say` claims was done that nothing written in this call backs (noted in `say`). */
  unbacked: string[];
}

export interface ChiefOfStaffState {
  date: string;
  sessionId: string | null;
  fingerprint: string;
  order: string[];
  updatedAt: string;
  /** The org conversation up to here is known to the session (lines after it came from the other windows). */
  seenSeq?: number;
  /** Over every org: how far the session knows each org's own lines. */
  seenIn?: SeenIn;
  /** The screens follow `order` (see cli/chief-of-staff-order.ts). */
  arranged?: boolean;
  /** Hash of the rules this session was started with. */
  rules?: string;
}

export interface ChiefOfStaffOptions {
  store: Store;
  /** An org's key or id; ALL: the one Chief of Staff over every org. */
  org: string;
  /** Beside the one over every org: answers what is said in this org's own conversation (its Slack DM), seeing no other
   * org. It has no chat tab, and does not order the Inbox. */
  ownOnly?: boolean;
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
  codexOnClaudeLimit?: boolean;
  /** Where the Chief of Staff's chat tab lives. */
  herdr?: Herdr;
  now?: () => Date;
}

/** A typed line the chat has not reported after this long did not arrive (a dialog, a stuck pane). */
const ARRIVE_MS = 60_000;
/** An Inbox turn whose pane is idle or gone this long ended without its answer (Esc, a failed hook, a closed tab). */
const ABANDON_MS = 60_000;
/** Two Claude calls can each run for up to five minutes. */
const HEADLESS_STALE_MS = 12 * 60_000;
/** Said once when the answer takes long: the screen gives up after 5 minutes. */
const SLOW_MS = 4 * 60_000;
const WAITS = {
  working: "Chief of Staff の tab が作業中なので、終わってから答えます。",
  blocked: "Chief of Staff の tab が許可待ちなので、tab で許可か拒否を選んだ後に答えます。",
};
const SLOW = "Chief of Staff の tab で処理中です。終わり次第ここに答えます。";
const LOST = (text: string) => `Chief of Staff の tab で答えが出ないまま終わりました。もう一度送ってください: ${text.length > 80 ? `${text.slice(0, 80)}…` : text}`;
/** The Chief of Staff thinks on Opus 5.6 at low effort; Sonnet takes over when Opus is busy or at its limit. */
export const CHIEF_OF_STAFF_MODEL = "claude-opus-5-6";
export const CHIEF_OF_STAFF_EFFORT = "low";
export const CHIEF_OF_STAFF_FALLBACK = "sonnet";

/** Messages of the org conversation given to a new day's session. */
const RECENT = 30;
/** Messages before yours given to the quick answer. */
const QUICK_RECENT = 10;
export { READ_ONLY_SB } from "./chief-of-staff-tools.ts";

export function createChiefOfStaff(opts: ChiefOfStaffOptions) {
  const { store, env } = opts;
  const now = opts.now ?? (() => new Date());
  const herdr = opts.herdr ?? createHerdr(env);
  /** In memory only: a restarted runner may say "処理中" again or wait a minute longer. */
  const idleSince = new Map<number, number>();
  const slowSaid = new Set<number>();
  /** Claude when it can run, else Codex. Null means try Claude anyway. */
  const standInFor = (): "codex" | null => {
    if (opts.codexOnClaudeLimit !== true) return null;
    const claudeDown = claudeWorkersHeld(opts.stateDir, now()) || heldUntil(opts.stateDir, CHIEF_OF_STAFF_LIMIT, now()) !== null;
    if (!claudeDown) return null;
    return heldUntil(opts.stateDir, "codex", now()) ? null : "codex";
  };

  function recordRateLimit(err: unknown) {
    if (opts.codexOnClaudeLimit !== true) return;
    const output = err instanceof CommandError ? `${err.stdout}\n${err.stderr}` : String(err);
    const line = limitLine(output) ?? (/rate[_ ]limit(?:_error| reached)/i.test(output) ? output : null);
    if (line) holdModel(opts.stateDir, CHIEF_OF_STAFF_LIMIT, resetTime(line, now()));
  }

  /** What a model call needs to run sb for the org. */
  const sbEnv = (o: Org): Env => ({ ...env, SWARM_BOARD_ORG: o.key, ...(opts.ownOnly ? { SWARM_BOARD_ONLY_ORG: o.key } : {}), SWARM_BOARD_STATE_DIR: opts.stateDir, PATH: [ensureSbShim(opts.stateDir), env.PATH].filter(Boolean).join(":") });

  async function org(): Promise<Org> {
    const o = await store.getOrg(opts.org);
    if (!o) throw new Error(`org not found: ${opts.org}`);
    return o;
  }

  /** What a model call may read and run. */
  async function accessOf(o: Org, act: boolean, gbrain: GbrainConfig | null, slack: boolean) {
    const ids = [...new Set([o, ...(await orgsOf(store, o))].map((x) => x.id))];
    const access = act ? actAccess(env, opts.stateDir, ids, gbrain, opts.projectRoots, slack) : lookupAccess(env, opts.stateDir, ids, null, opts.projectRoots, slack);
    if (!opts.ownOnly) return access;
    return { ...access, deny: [...(access.deny ?? []), ...denyOtherQueues(opts.stateDir, o.key, (await store.listOrgs()).map((x) => x.key))] };
  }

  const load = (o: Org) => readChiefOfStaffOrder<ChiefOfStaffState>(opts.stateDir, o.key);
  const save = (o: Org, state: ChiefOfStaffState) => writeChiefOfStaffOrder(opts.stateDir, o.key, state);
  const rulesHash = (o: Org) => createHash("sha256").update(chiefOfStaffRules(loadOrgJudgment(env, o.key))).digest("hex");
  /** What a new look would be taken of. Arranging, edited rules count too: they are tried at once. */
  const seen = async (o: Org) => `${fingerprint(await store.inboxQueue(o.id))}${opts.arrangeInbox ? `:${rulesHash(o)}` : ""}`;

  async function ask(o: Org, prompt: string, state: ChiefOfStaffState | null, today: string, trigger: Trigger, gbrain: GbrainConfig | null, slack: boolean, call: ReturnType<typeof openCall> | null, standIn: "codex" | null) {
    const picked = trigger.kind === "message" && trigger.model ? trigger.model : undefined;
    // A codex setting (llm.ts) gets claude's defaults: its model names are not claude's.
    const model = picked ?? (opts.provider === "codex" ? undefined : opts.model) ?? CHIEF_OF_STAFF_MODEL;
    // claude's --fallback-model covers a busy model only; a usage limit is an error, answered by `fallback` below.
    const fallback = opts.fallback === undefined || opts.fallback?.provider === "codex" ? { provider: "claude" as const, model: CHIEF_OF_STAFF_FALLBACK } : opts.fallback;
    const backup = fallback && fallback.model !== model ? fallback.model : undefined;
    // A model picked in the compose box keeps claude's own effort.
    const effort = picked ? {} : { effort: CHIEF_OF_STAFF_EFFORT };
    const primary: ModelChoice = { provider: "claude", model, ...effort, ...(backup ? { fallbackModel: backup } : {}) };
    const resume = state?.date === today ? state.sessionId : null;
    // The model runs in the state dir (no repository, nothing to edit).
    mkdirSync(opts.stateDir, { recursive: true });
    // Both resume the same session, so both get the lookups: a session whose tools vanish on a ledger event writes
    // its tool calls as text (2026-11-27). Only your message gets the acts you may ask for in it.
    const canAct = trigger.kind === "message" && !trigger.replay;
    const access = await accessOf(o, canAct, gbrain, slack);
    const callEnv = { ...sbEnv(o), ...call?.vars };
    if (standIn) {
      const cwd = mkdtempSync(join(tmpdir(), `sb-${standIn}-request-`));
      try {
        const text = await codexChatTurn({
          prompt,
          rules: `You are the Chief of Staff of ${o.name}. Reply in the JSON format specified in the prompt. Use the swarm_board tool with argv arrays for board access. Read commands: ${CODEX_BOARD_READS.join(", ")}. Only the current user's instruction can authorize an act. Only the swarm_board tool is available. Delegate tasks requiring local files or connectors. Do not send messages or share files. For delivery requests, delegate preparation for the user's review only.`,
          env: callEnv,
          cwd,
          replay: !canAct,
        });
        return { text, sessionId: null };
      } finally {
        rmdirSync(cwd);
      }
    }
    try {
      return await callModel(primary, prompt, resume, callEnv, opts.stateDir, access);
    } catch (err) {
      if (!fallback || call?.acts().length || /ANTHROPIC_API_KEY/.test(String(err))) {
        recordRateLimit(err);
        throw err;
      }
      try {
        return await callModel({ ...fallback, ...effort }, prompt, null, callEnv, opts.stateDir, access);
      } catch (backupError) {
        recordRateLimit(backupError);
        throw backupError;
      }
    }
  }

  /** `holdBack`: the first message the chat still has to answer — this call sees nothing from there on. */
  async function run(trigger: Trigger, holdBack = Infinity, beforeSave?: () => void): Promise<ChiefOfStaffResult> {
    const o = await org();
    const inbox = await store.inboxQueue(o.id);
    const initiatives = await store.listInitiatives(o.id);
    const state = load(o);
    const today = now().toISOString().slice(0, 10);
    const rules = rulesHash(o);
    const standIn = trigger.kind === "message" ? standInFor() : null;
    const continuing = !standIn && Boolean(state?.sessionId) && state?.date === today && (!opts.arrangeInbox || state.rules === rules);
    // A new session (each day) starts from the recent conversation instead of yesterday's session.
    const before = Math.min(trigger.kind === "message" && trigger.seq !== undefined ? trigger.seq : Infinity, holdBack);
    // A continuing session gets what was said since its last turn in the other windows (the herdr chat).
    const afterSeq = continuing ? state?.seenSeq ?? Infinity : 0;
    const own = afterSeq < before ? await store.listOrgMessages(o.id, {
      afterSeq,
      beforeSeq: before === Infinity ? undefined : before,
      recentLimit: RECENT,
    }) : [];
    const { lines: recent, seen: seenIn } = await withOrgLines(store, o, own, RECENT, continuing ? state?.seenIn : undefined);
    const orgs = await orgsOf(store, o);
    // gbrain only for your message; its config file lives just for this call.
    const slack = !standIn && hasSlack(env, orgs);
    const canAct = trigger.kind === "message" && !trigger.replay;
    const gbrain = !standIn && canAct ? writeGbrainConfig(env, opts.stateDir, slack ? [SLACK_SERVER] : []) : null;
    // Your message's words are what `sb chief-of-staff` checks each write against; it logs what it wrote here.
    const call = canAct && trigger.kind === "message" ? openCall(opts.stateDir, trigger.text) : null;
    let parsed: Record<string, unknown>;
    let sessionId: string | null = null;
    let acts: Act[] = [];
    try {
      const starts = trigger.kind === "message" ? await startFacts(store, o, opts.stateDir) : "";
      const pipeline = opts.arrangeInbox ? await pipelineFacts(store, o, opts.stateDir, inbox, now()) : "";
      const recovery = trigger.kind === "message" && trigger.replay ? "\n\nThe previous attempt may already have acted. Look up the result and explain what the ledger confirms. Do not repeat the operation. Return route none." : "";
      const prompt = chiefOfStaffPrompt(o, inbox, trigger, continuing, recent.map((m) => withFiles(opts.stateDir, m)), gbrain !== null, loadOrgJudgment(env, o.key), starts, opts.projectRoots, initiatives, slack, pipeline, allOrgsNote(env, o, orgs)) + recovery;
      const reply = await ask(o, prompt, continuing ? state : null, today, trigger, gbrain, slack, call, standIn);
      parsed = parseChiefOfStaffReply(reply.text);
      sessionId = reply.sessionId;
      acts = call?.acts() ?? [];
    } catch (err) {
      acts = call?.acts() ?? [];
      // An order that is no longer looked after would bury what arrives: back to the ledger's order.
      const last = load(o);
      if (last?.arranged) save(o, { ...last, arranged: false, fingerprint: "" });
      if (!acts.length) throw err;
      parsed = { say: recordedActsReply(acts) };
    } finally {
      gbrain?.remove();
      call?.close();
    }
    // Arranging, its order is what the person sees: no tiers over it, and an empty reply keeps the last one.
    const proposed = opts.arrangeInbox && !(Array.isArray(parsed.order) && parsed.order.length) ? state?.order : parsed.order;
    const reconciled = reconcileOrder(inbox, proposed);
    // The card on screen: arranging, the head of the last order that still waits.
    const current = opts.arrangeInbox && state ? inOrder(inbox, state.order)[0]?.task.identifier : state?.order[0];
    const order = keepCurrentFirst(opts.arrangeInbox ? reconciled : initiativeWorkFirst(reconciled, inbox, initiatives), current);
    const { route, filed } = afterActs(canAct ? parseRoute(parsed.route) : { kind: "none" }, acts);
    beforeSave?.();
    const routedTo = canAct && trigger.kind === "message" ? ((await applyRoute(store, o, route, trigger.text, opts.deliverToTask)) ?? filed) : null;
    const said = typeof parsed.say === "string" ? parsed.say.trim() : "";
    const unbacked = trigger.kind === "message" ? unbackedClaims(said, acts, routedTo) : [];
    const say = `${noteUnbacked(said, unbacked)}${canAct ? notFiled(route, routedTo) : ""}`.trim();
    if (say) await store.addOrgMessage(o.id, { author: "chief-of-staff", body: say, refs: trigger.kind === "message" ? replyRefs(said, acts, routedTo, inbox.map((i) => i.task.identifier)) : [] });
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
      sessionId,
      fingerprint: await seen(o),
      order,
      arranged: !!opts.arrangeInbox && !standIn,
      rules,
      updatedAt: now().toISOString(),
      seenSeq: Math.min((await store.listOrgMessages(o.id, { recentLimit: 1 })).at(-1)?.seq ?? 0, holdBack - 1),
      seenIn,
    });
    return { order, say, route, routedTo, acts, unbacked };
  }

  const claimsDir = (o: Org) => join(opts.stateDir, "chief-of-staff", "claims", o.key);

  /** Where the last look stopped: the newest claimed message, else the Chief of Staff's last line. */
  async function lookedUpTo(o: Org): Promise<number> {
    try {
      return Number(readFileSync(join(claimsDir(o), "cursor"), "utf8")) || 0;
    } catch {
      const [lastReply] = await store.listOrgMessages(o.id, { author: "chief-of-staff", recentLimit: 1 });
      return lastReply?.seq ?? 0;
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

  const say = (o: Org, body: string) => store.addOrgMessage(o.id, { author: "chief-of-staff", body });

  /** Types the oldest waiting message into the free chat. False when herdr refused. */
  async function typeInto(o: Org, pane: string, item: PaneItem): Promise<boolean> {
    const prompt = paneLine(item.text);
    if (Buffer.byteLength(prompt) > MAX_INLINE_PROMPT_BYTES) return false;
    const chat = paneState(opts.stateDir, o.key);
    const inbox = await store.inboxQueue(o.id);
    const initiatives = await store.listInitiatives(o.id);
    const views = inbox.map((i) => logView(inboxView(i, initiatives)));
    const order = reconcileOrder(inbox, load(o)?.order);
    const rules = chiefOfStaffRules(loadOrgJudgment(env, o.key)).replace("{org}", o.name).replace("{roots}", rootsText(opts.projectRoots));
    const brief = paneBrief(rules, views, await startFacts(store, o, opts.stateDir));
    if (!chat.send({ ...item, sentAt: now().toISOString(), received: false, brief, views, order })) return true;
    const queued = chat.queuedItem(item.seq);
    const paused = chat.paneDeliveryPaused();
    // The inbox may have been paused or this message answered while we were loading the brief.
    if (!queued || paused || queued.replay) {
      chat.clearInflight();
      return !paused && !queued?.replay;
    }
    chat.dequeue(item.seq);
    try {
      await herdr.prompt(pane, prompt);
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
    const current = chat.inflight();
    if (current?.seq !== i.seq || current.sentAt !== i.sentAt || current.received !== i.received || current.headlessPid !== i.headlessPid) return target !== null;
    const age = now().getTime() - Date.parse(i.sentAt);
    const free = target?.status === "idle" || target?.status === "done";
    if (!i.received) {
      if (target && (target.status === "working" || age < ARRIVE_MS)) return true;
      chat.enqueue(i);
      chat.clearInflight();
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
  async function hand(o: Org): Promise<ChiefOfStaffResult[]> {
    const chat = paneState(opts.stateDir, o.key);
    let inflight = chat.inflight();
    if (inflight?.headlessPid) {
      let live = now().getTime() - Date.parse(inflight.sentAt) < HEADLESS_STALE_MS;
      try {
        process.kill(inflight.headlessPid, 0);
      } catch (err) {
        if (!(err instanceof Error) || !("code" in err) || err.code !== "ESRCH") return [];
        live = false;
      }
      if (live) return [];
      const interrupted = chat.queuedItem(inflight.seq);
      if (interrupted) chat.enqueue({ ...interrupted, replay: true });
      chat.clearInflight();
      inflight = null;
    }
    if (!inflight && !chat.queued().length) return [];
    let target = opts.ownOnly ? null : await livePane(herdr, opts.stateDir, o.key);
    if (inflight && !(await lookAfter(o, inflight, target))) target = null;
    if (target && !chat.inflight()) {
      const next = chat.queued()[0];
      if (next?.replay || (next && (target.status === "idle" || target.status === "done") && !(await typeInto(o, target.pane, next)))) target = null;
    }
    if (target) {
      const waiting = chat.queued().filter((q) => !q.noticed);
      if (waiting.length) {
        for (const q of waiting) chat.enqueue({ ...q, noticed: true });
        await say(o, WAITS[target.status === "blocked" ? "blocked" : "working"]);
      }
      return [];
    }
    const results: ChiefOfStaffResult[] = [];
    for (const q of chat.queued()) {
      const sentAt = now().toISOString();
      if (!chat.send({ ...q, headlessPid: process.pid, sentAt, received: false, brief: "", views: [], order: [] })) break;
      try {
        const pending = chat.queuedItem(q.seq);
        if (!pending) continue;
        results.push(await run({ kind: "message", text: pending.text, model: pending.model, seq: pending.seq, files: pending.files, replay: pending.replay },
          Infinity, () => chat.enqueue({ ...pending, replay: true })));
        chat.dequeue(q.seq);
      } catch (err) {
        const pending = chat.queuedItem(q.seq);
        if (!pending) throw err;
        if (!pending.failures) {
          chat.enqueue({ ...pending, failures: 1 });
          throw err;
        }
        await say(o, `CoS の処理が再試行でも止まりました。依頼「${pending.text.slice(0, 80)}」の結果を確認できませんでした。`);
        chat.dequeue(q.seq);
      } finally {
        const active = chat.inflight();
        if (active?.headlessPid === process.pid && active.sentAt === sentAt && active.seq === q.seq) chat.clearInflight();
      }
    }
    return results;
  }

  /** Whether the light model answered the message on the spot (chief-of-staff-quick.ts): then it is written as the
   * Chief of Staff's line and logged, and the Chief of Staff reads it with the rest of the conversation. */
  async function answeredQuickly(o: Org, m: OrgMessage, card: string): Promise<boolean> {
    const own = await store.listOrgMessages(o.id, { beforeSeq: m.seq, recentLimit: QUICK_RECENT });
    const { lines: recent } = await withOrgLines(store, o, own, QUICK_RECENT);
    const access = await accessOf(o, false, null, false);
    mkdirSync(opts.stateDir, { recursive: true });
    const answer = await quickAnswer(quickPrompt(await orgsOf(store, o), m.body, recent, card), sbEnv(o), opts.stateDir, access);
    if (!answer) return false;
    const inbox = await store.inboxQueue(o.id);
    const initiatives = await store.listInitiatives(o.id);
    const waiting = inbox.map((i) => i.task.identifier);
    await store.addOrgMessage(o.id, { author: "chief-of-staff", body: answer, refs: replyRefs(answer, [], null, waiting) });
    logDecision(opts.stateDir, o.key, {
      at: now().toISOString(),
      trigger: { kind: "message", seq: m.seq },
      views: inbox.map((i) => inboxView(i, initiatives)),
      order: reconcileOrder(inbox, load(o)?.order),
      route: { kind: "none" },
      routedTo: null,
      quick: QUICK_MODEL,
    });
    return true;
  }

  /** Takes your messages in the org conversation that came after the last look, oldest first: the quick answer answers
   * one on the spot when no model was picked for it, it has no files, and nothing said before it still waits (its answer
   * would come first); the rest wait for the Chief of Staff (`hand`). */
  async function take(o: Org, pick: { model?: string | null }): Promise<void> {
    const after = await lookedUpTo(o);
    const chat = paneState(opts.stateDir, o.key);
    const model = pickedModel(pick.model);
    for (const m of await store.listOrgMessages(o.id, { afterSeq: after, author: "you" })) {
      // A line typed in the herdr chat was answered there.
      if (!claim(o, m) || takeSaidInWindow(opts.stateDir, o.key, m.body)) continue;
      const card = cardNote(m.card);
      const files = filesNote(opts.stateDir, m);
      const quick = model === null && !files && !chat.inflight() && !chat.queued().length && !standInFor();
      if (quick && (await answeredQuickly(o, m, card))) continue;
      chat.enqueue({ seq: m.seq, text: m.body, model, noticed: false, files: [card, files].filter(Boolean).join("\n\n") });
    }
  }

  /** Takes your new messages and answers them (returned: those `claude -p` answered now). */
  async function catchUp(pick: { model?: string | null } = {}): Promise<ChiefOfStaffResult[]> {
    const o = await org();
    await take(o, pick);
    return hand(o);
  }

  /** Call on any ledger change: answers new messages, else runs only when what waits on you changed. */
  async function onLedgerChange(): Promise<ChiefOfStaffResult | null> {
    const answered = await catchUp();
    if (answered.length) return answered.at(-1)!;
    if (standInFor()) return null;
    const o = await org();
    if (load(o)?.fingerprint === (await seen(o))) return null;
    return run({ kind: "event" }, paneState(opts.stateDir, o.key).pendingSeqs()[0]);
  }

  return {
    run,
    catchUp,
    /** Only the quick answer and the queue: what it hands on waits for the runner's next look (the server's way). */
    take: async (pick: { model?: string | null } = {}) => take(await org(), pick),
    onLedgerChange,
    state: async () => load(await org()),
  };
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
function parseChiefOfStaffReply(text: string): Record<string, unknown> {
  if (!/^\s*\{/.test(text) && /<(invoke|parameter)[\s>]/.test(text)) {
    throw new Error("Chief of Staff reply was a tool call written as text (the tool was not available), not the JSON reply");
  }
  return parseJsonReply(text);
}

function fingerprint(inbox: InboxItem[]): string {
  const key = inbox.map((i) => [i.task.id, i.kind, i.ask?.id ?? "", i.task.version, i.snoozed]);
  return createHash("sha256").update(JSON.stringify(key)).digest("hex");
}
