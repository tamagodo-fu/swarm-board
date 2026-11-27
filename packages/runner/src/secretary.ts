// The secretary (PRD §4.12): one per org. On each ledger event or message, one model call decides the
// inbox order and where your message goes. It never approves, sends or archives: we apply only
// `order` and `route`, and a route can only comment on a task or file a new Triage task.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxItem, Org, OrgMessage, Store } from "@swarm-board/core";
import type { Env } from "./exec.ts";
import { callModel, parseJsonReply, type ModelChoice, type Provider } from "./llm.ts";
import { goalWorkFirst } from "./inbox-order.ts";
import { ensureSbShim } from "./runner.ts";
import { GBRAIN_READ_TOOLS, writeGbrainConfig, type GbrainConfig } from "./secretary-gbrain.ts";
import { loadOrgJudgment } from "./judgment-skill.ts";
import { logDecision } from "./secretary-cases.ts";
import { inboxView, secretaryPrompt } from "./secretary-prompt.ts";
import { actAccess, lookupAccess, startFacts } from "./secretary-tools.ts";
import { noteUnbacked, openCall, unbackedClaims, type Act } from "./secretary-claims.ts";
import { takeSaidInWindow } from "./window-said.ts";

export type Trigger =
  | { kind: "event"; note?: string }
  /** `model`: the secretary model picked in the compose box. `seq`: the message's place in the conversation. */
  | { kind: "message"; text: string; model?: string | null; seq?: number };

export type Route =
  | { kind: "task"; task: string }
  | { kind: "new_task"; title: string; project?: string }
  | { kind: "none" };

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
  provider: Provider;
  fingerprint: string;
  order: string[];
  updatedAt: string;
  /** The org conversation up to here is known to the session (lines after it came from the other windows). */
  seenSeq?: number;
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
  now?: () => Date;
}

const HUMAN = { kind: "human", name: "you" } as const;
/** The secretary thinks on Fable 5.2; the latest Opus takes over when Fable is busy or at its limit. */
export const SECRETARY_MODEL = "claude-fable-5-2";
const OPUS: ModelChoice = { provider: "claude", model: "opus" };
/** Messages of the org conversation given to a new day's session. */
const RECENT = 30;
export { READ_ONLY_SB } from "./secretary-tools.ts";

export function createSecretary(opts: SecretaryOptions) {
  const { store, env } = opts;
  const now = opts.now ?? (() => new Date());

  async function org(): Promise<Org> {
    const o = await store.getOrg(opts.org);
    if (!o) throw new Error(`org not found: ${opts.org}`);
    return o;
  }

  const statePath = (o: Org) => join(opts.stateDir, "secretary", `${o.key}.json`);

  function load(o: Org): SecretaryState | null {
    try {
      return JSON.parse(readFileSync(statePath(o), "utf8")) as SecretaryState;
    } catch {
      return null;
    }
  }

  function save(o: Org, state: SecretaryState): void {
    mkdirSync(join(opts.stateDir, "secretary"), { recursive: true });
    writeFileSync(statePath(o), JSON.stringify(state, null, 2));
  }

  async function ask(o: Org, prompt: string, state: SecretaryState | null, today: string, trigger: Trigger, gbrain: GbrainConfig | null, callVars: Record<string, string>) {
    const picked = trigger.kind === "message" && trigger.model ? trigger.model : undefined;
    const provider = opts.provider ?? "claude";
    const model = picked ?? opts.model ?? (provider === "claude" ? SECRETARY_MODEL : undefined);
    // claude's --fallback-model covers a busy model only; a usage limit is an error, answered by `fallback` below.
    const fallback = opts.fallback === undefined ? (provider === "claude" ? OPUS : null) : opts.fallback;
    const backup = fallback?.provider === "claude" && provider === "claude" && fallback.model !== model ? fallback.model : undefined;
    const primary: ModelChoice = { provider, model, ...(backup ? { fallbackModel: backup } : {}) };
    const resume = state?.date === today && state.provider === primary.provider ? state.sessionId : null;
    // The model runs in the state dir (no repository, nothing to edit).
    mkdirSync(opts.stateDir, { recursive: true });
    // Both resume the same session, so both get the lookups: a session whose tools vanish on a ledger event writes
    // its tool calls as text (2026-11-27). Only your message gets the acts you may ask for in it.
    const access = trigger.kind === "message" ? actAccess(env, gbrain, opts.projectRoots) : lookupAccess(env, null, opts.projectRoots);
    const callEnv = { ...env, ...callVars, SWARM_BOARD_ORG: o.key, SWARM_BOARD_STATE_DIR: opts.stateDir, PATH: [ensureSbShim(opts.stateDir), env.PATH].filter(Boolean).join(":") };
    try {
      return { ...(await callModel(primary, prompt, resume, callEnv, opts.stateDir, access)), provider: primary.provider };
    } catch (err) {
      if (!fallback || /ANTHROPIC_API_KEY/.test(String(err))) throw err;
      return { ...(await callModel(fallback, prompt, null, callEnv, opts.stateDir, access)), provider: fallback.provider };
    }
  }

  async function applyRoute(o: Org, route: Route, trigger: Trigger): Promise<string | null> {
    if (trigger.kind !== "message") return null;
    if (route.kind === "task") {
      const task = await store.getTask(route.task);
      if (!task || task.orgId !== o.id) return null;
      await store.comment(task.id, trigger.text, HUMAN);
      await opts.deliverToTask?.(task.id, trigger.text);
      return task.identifier;
    }
    if (route.kind === "new_task") {
      const task = await store.createTask(o.id, { title: route.title, description: trigger.text, project: route.project ?? null }, HUMAN);
      return task.identifier;
    }
    return null;
  }

  async function run(trigger: Trigger): Promise<SecretaryResult> {
    const o = await org();
    const inbox = await store.inboxQueue(o.id);
    const state = load(o);
    const today = now().toISOString().slice(0, 10);
    const continuing = state?.date === today;
    // A new session (each day) starts from the recent conversation instead of yesterday's session.
    const before = trigger.kind === "message" && trigger.seq !== undefined ? trigger.seq : Infinity;
    // A continuing session gets what was said since its last turn in the other windows (the herdr chat).
    const after = continuing ? state?.seenSeq ?? Infinity : -Infinity;
    const recent = (await store.listOrgMessages(o.id)).filter((m) => m.seq > after && m.seq < before);
    // gbrain only for your message; its config file lives just for this call.
    const gbrain = trigger.kind === "message" ? writeGbrainConfig(env, opts.stateDir) : null;
    // Your message's words are what `sb secretary` checks each write against; it logs what it wrote here.
    const call = trigger.kind === "message" ? openCall(opts.stateDir, trigger.text) : null;
    let reply;
    let acts: Act[] = [];
    try {
      const starts = trigger.kind === "message" ? await startFacts(store, o, opts.stateDir) : "";
      const prompt = secretaryPrompt(o, inbox, trigger, continuing, recent.slice(-RECENT), gbrain !== null, loadOrgJudgment(env, o.key), starts, opts.projectRoots);
      reply = await ask(o, prompt, state, today, trigger, gbrain, call?.vars ?? {});
      acts = call?.acts() ?? [];
    } finally {
      gbrain?.remove();
      call?.close();
    }
    const parsed = parseSecretaryReply(reply.text);
    const order = keepCurrentFirst(goalWorkFirst(reconcileOrder(inbox, parsed.order), inbox), state?.order[0]);
    const route = parseRoute(parsed.route);
    const routedTo = await applyRoute(o, route, trigger);
    const said = typeof parsed.say === "string" ? parsed.say.trim() : "";
    const unbacked = trigger.kind === "message" ? unbackedClaims(said, acts, routedTo) : [];
    const say = noteUnbacked(said, unbacked);
    if (say) await store.addOrgMessage(o.id, { author: "secretary", body: say, refs: routedTo ? [routedTo] : [] });
    logDecision(opts.stateDir, o.key, {
      at: now().toISOString(),
      trigger: trigger.kind === "message" ? { kind: "message", ...(trigger.seq !== undefined ? { seq: trigger.seq } : {}) } : { kind: "event" },
      views: inbox.map(inboxView),
      order,
      route: route.kind === "task" ? { kind: "task", task: route.task } : { kind: route.kind },
      routedTo,
      ...(acts.length ? { acts } : {}),
      ...(unbacked.length ? { unbacked } : {}),
    });
    save(o, {
      date: today,
      sessionId: reply.sessionId,
      provider: reply.provider,
      fingerprint: fingerprint(await store.inboxQueue(o.id)),
      order,
      updatedAt: now().toISOString(),
      seenSeq: await store.latestSeq(o.id),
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

  /** Answers your messages in the org conversation that came after the last look, oldest first. */
  async function catchUp(pick: { model?: string | null } = {}): Promise<SecretaryResult[]> {
    const o = await org();
    const after = await lookedUpTo(o);
    const results: SecretaryResult[] = [];
    for (const m of await store.listOrgMessages(o.id, { afterSeq: after })) {
      // A line typed in the herdr chat was answered there.
      if (m.author !== "you" || !claim(o, m) || takeSaidInWindow(opts.stateDir, o.key, m.body)) continue;
      results.push(await run({ kind: "message", text: m.body, model: pick.model, seq: m.seq }));
    }
    return results;
  }

  /** Call on any ledger change: answers new messages, else runs only when what waits on you changed. */
  async function onLedgerChange(): Promise<SecretaryResult | null> {
    const answered = await catchUp();
    if (answered.length) return answered.at(-1)!;
    const o = await org();
    if (load(o)?.fingerprint === fingerprint(await store.inboxQueue(o.id))) return null;
    return run({ kind: "event" });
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

export function parseRoute(r: unknown): Route {
  const x = (r ?? {}) as Record<string, unknown>;
  if (x.kind === "task" && typeof x.task === "string") return { kind: "task", task: x.task };
  if (x.kind === "new_task" && typeof x.title === "string" && x.title.trim()) {
    return { kind: "new_task", title: x.title, ...(typeof x.project === "string" ? { project: x.project } : {}) };
  }
  return { kind: "none" };
}

function fingerprint(inbox: InboxItem[]): string {
  const key = inbox.map((i) => [i.task.id, i.kind, i.ask?.id ?? "", i.task.version, i.snoozed]);
  return createHash("sha256").update(JSON.stringify(key)).digest("hex");
}
