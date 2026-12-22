// Several ledgers used as one Store. Each org's rows stay in the ledger the table gives it (one file per org, one
// file for all, or another machine), and a call goes to the ledger of the org, task, run, ask … it names.
// ALL is not an org of its own to work in: it stands for every org at once. Reads over it (tasks, Inbox, rules …) put
// the orgs together in one order; the conversation with the Chief of Staff over all of them is the one thing kept
// under it, in the ledger the table calls the entry.
import { fail, SwarmBoardError } from "./errors.ts";
import { inboxOrder } from "./store/inbox.ts";
import { RULES_LIMIT } from "./store/search.ts";
import { ALL_ORGS, type Org, type OrgMessageInput, type Store, type Task, type TaskFilter } from "./types.ts";

/** A ledger in use. `orgs`: the keys it holds for this board; left out: every org it has. */
interface Ledger {
  id: string;
  orgs?: readonly string[];
  /** On another machine. What it says of another org's is not believed: the ledgers here are asked first. */
  remote?: boolean;
}

export interface LedgerShelf {
  /** The same array for as long as the table is the same: what was looked up is forgotten when it changes. */
  ledgers(): Ledger[];
  /** Opens a ledger (once: the shelf's user keeps it). */
  open(id: string): Promise<Store>;
  /** The ledger a new org is made in. */
  placeFor(key: string): string;
  /** Writes a new org into the table. */
  record(key: string, id: string): void;
  /** The ledger of the conversation over all orgs; null: this board has none (one org's machine). */
  entry(): string | null;
}

export interface JoinOptions {
  /** Opened for this org only: the others, and ALL, are not there. */
  only?: string;
  /** The org looked in first for an id that names no org (the caller's own). */
  first?: string;
  now?: () => Date;
  /** A ledger that did not answer while reading over every org: they go on without it. */
  onUnreachable?: (id: string, err: unknown) => void;
}

const BY_ORG = [
  "ensureProject", "listProjects", "registerAgent", "listAgents", "listInitiatives", "getInitiative", "createInitiative", "updateInitiative",
  "importInitiatives", "listInitiativeUpdates", "postInitiativeUpdate", "draftInitiativeUpdate", "listInitiativeDrafts", "createTask", "listTasks",
  "importTask", "resumeDue", "undo", "lastUndoable", "listClaimable", "listOpenAsks", "dueEffects", "addHandoff", "listHandoffs", "searchRules",
  "inboxQueue", "nextInboxItem", "addOrgMessage", "listOrgMessages", "latestSeq",
] as const satisfies ReadonlyArray<keyof Store>;

const BY_ID = [
  "approveInitiativeDraft", "rejectInitiativeDraft", "updateTask", "comment", "listEvents", "removeRelation", "act", "move", "stop", "snooze", "unsnooze",
  "claimTask", "renewLease", "releaseLease", "updateRun", "agentMove", "submitForReview", "openAsk", "closeAskFromPane", "checkGrant", "usePermission",
  "useSendPermission", "recordSlackDraft", "listGrants", "beginEffect", "completeEffect", "failEffect", "retireHandoff",
] as const satisfies ReadonlyArray<keyof Store>;

type OrgCall = (typeof BY_ORG)[number];
type IdCall = (typeof BY_ID)[number];
type Fn = (...args: unknown[]) => Promise<unknown>;

/** A ledger that failed is left alone this long while reading over every org: a dead link must not slow each look. */
const REST_MS = 15_000;
const IDENTIFIER = /^([A-Z][A-Z0-9]{0,9})-\d+$/;

interface Held {
  store: Store;
  org: Org;
}

export function joinLedgers(shelf: LedgerShelf, opts: JoinOptions = {}): Store {
  const clock = opts.now ?? (() => new Date());
  const opened = new Map<string, Promise<Store>>();
  const orgsById = new Map<string, Held>();
  /** Task, run, ask … id → the ledger that has it. A row never moves to another ledger while the board is open. */
  const holderOf = new Map<string, Store>();
  const restUntil = new Map<string, number>();
  /** The ledgers on other machines. */
  const remotes = new Set<Store>();
  let shared: Promise<Held | null> | null = null;

  const openLedger = (id: string): Promise<Store> => {
    const known = opened.get(id);
    if (known) return known;
    const store = shelf.open(id);
    opened.set(id, store);
    store.catch(() => opened.delete(id));
    return store;
  };
  const shown = (key: string, orgs?: readonly string[]) => key !== ALL_ORGS && (!opts.only || key === opts.only) && (!orgs || orgs.includes(key));
  /** The ledgers with an org this board shows: those here first, and the caller's own first of each. */
  let lastSeen: Ledger[] | null = null;
  const ledgers = (): Ledger[] => {
    const now = shelf.ledgers();
    if (now !== lastSeen) {
      lastSeen = now;
      orgsById.clear();
      holderOf.clear();
      shared = null;
    }
    const rank = (l: Ledger) => (l.remote ? 2 : 0) + (l.orgs?.includes(opts.first ?? "") ? 0 : 1);
    return now.filter((l) => !l.orgs || l.orgs.some((k) => shown(k, l.orgs))).sort((a, b) => rank(a) - rank(b));
  };

  async function orgsIn(l: Ledger): Promise<Held[]> {
    const store = await openLedger(l.id);
    const held = (await store.listOrgs()).filter((o) => shown(o.key, l.orgs)).map((org) => ({ store, org }));
    if (l.remote) remotes.add(store);
    if (l.remote) await Promise.all(ledgers().filter((x) => !x.remote).map((x) => orgsIn(x).catch(() => [])));
    for (const h of held) {
      const other = orgsById.get(h.org.id)?.org.key;
      if (other && other !== h.org.key) fail("validation", `the ledger gives ${h.org.key} the id of ${other}`);
      orgsById.set(h.org.id, h);
    }
    return held;
  }

  /** `read` on every org; a ledger that cannot be opened or reached is told and left out. A refusal of what is asked is thrown. */
  async function each<T>(read: (h: Held) => Promise<T>): Promise<T[]> {
    const parts = await Promise.all(
      ledgers().map(async (l) => {
        if ((restUntil.get(l.id) ?? 0) > Date.now()) return [];
        let held: Held[] | null = null;
        try {
          held = await orgsIn(l);
          return await Promise.all(held.map(read));
        } catch (err) {
          // A ledger without a list of orgs is the only one: an empty board would hide that it cannot be reached.
          if ((held && err instanceof SwarmBoardError) || !opts.onUnreachable || !l.orgs) throw err;
          restUntil.set(l.id, Date.now() + REST_MS);
          opts.onUnreachable(l.id, err);
          return [];
        }
      }),
    );
    return parts.flat();
  }

  /**
   * Whether a row another machine gives has the id of a row in a ledger here, or for its id the number of a task: what is
   * done to it would be done to that one. An id that is not here is that machine's from then on.
   */
  async function isHere(from: Store, id: string): Promise<boolean> {
    if (IDENTIFIER.test(id)) return true;
    const known = holderOf.get(id);
    if (known) return known !== from;
    let all = true;
    for (const l of ledgers().filter((x) => !x.remote)) {
      const found = await openLedger(l.id).then((s) => s.findOrg(id)).catch(() => (all = false));
      if (found) return true;
    }
    if (all) holderOf.set(id, from);
    return false;
  }
  /** The rows that are the org's own. What is done to one under another org's number or id would be done to that org. */
  async function ownRows<T>(h: Held, rows: T[], ids: (row: T) => Array<string | undefined>, task?: (row: T) => Task): Promise<T[]> {
    const named = rows.filter((r) => !task || (task(r).orgId === h.org.id && task(r).identifier.startsWith(`${h.org.key}-`)));
    if (!remotes.has(h.store)) return named;
    const taken = await Promise.all(named.map(async (r) => (await Promise.all(ids(r).map((id) => id !== undefined && isHere(h.store, id)))).includes(true)));
    return named.filter((_, i) => !taken[i]);
  }
  /** The row `read` gives for an id, from the ledger that has it. */
  async function oneRow<T>(id: string, read: (s: Store) => Promise<T | null>, ids: (row: T) => string[]): Promise<T | null> {
    const store = await byRowId(id);
    const row = store && (await read(store));
    if (!row || !remotes.has(store)) return row;
    const { identifier } = row as { identifier?: string };
    const elsewhere = identifier !== undefined && (await byRowId(identifier)) !== store;
    for (const x of ids(row)) if (elsewhere || (await isHere(store, x))) fail("validation", `the ledger with ${id} gives it the id of a task here`);
    return row;
  }
  const ownTasks = (h: Held, tasks: Task[]) => ownRows(h, tasks, (t) => [t.id], (t) => t);
  /** What waits or is to be worked on in one org. */
  const inOne = {
    listTasks: async (h: Held, filter?: TaskFilter) => ownTasks(h, await h.store.listTasks(h.org.id, filter)),
    listClaimable: async (h: Held) => ownTasks(h, await h.store.listClaimable(h.org.id)),
    listOpenAsks: async (h: Held) => ownRows(h, (await h.store.listOpenAsks(h.org.id)).filter((a) => a.orgId === h.org.id), (a) => [a.id, a.taskId]),
    inboxQueue: async (h: Held) => ownRows(h, await h.store.inboxQueue(h.org.id), (i) => [i.task.id, i.ask?.id], (i) => i.task),
    nextInboxItem: async (h: Held) => (await inOne.inboxQueue(h))[0] ?? null,
  };

  async function byKey(key: string): Promise<Held | null> {
    if (!shown(key)) return null;
    for (const l of ledgers().filter((x) => !x.orgs || x.orgs.includes(key))) {
      const found = (await orgsIn(l)).find((h) => h.org.key === key);
      if (found) return found;
    }
    return null;
  }

  async function openShared(id: string): Promise<Held | null> {
    const store = await openLedger(id);
    const there = await store.getOrg(ALL_ORGS);
    if (there) return { store, org: there };
    // The table's list counts too: an org whose ledger cannot be reached now is still on the board.
    if (ledgers().flatMap((l) => l.orgs ?? []).length < 2 && (await joined.listOrgs()).length < 2) return null;
    try {
      return { store, org: await store.createOrg({ key: ALL_ORGS, name: "全 Org" }) };
    } catch (err) {
      // Two processes may make it at once: the one that lost finds the other's.
      const org = await store.getOrg(ALL_ORGS);
      if (!org) throw err;
      return { store, org };
    }
  }
  /** Where the conversation over all orgs is kept, made once there are two. Null: this board has none. */
  async function sharedOrg(): Promise<Held | null> {
    ledgers();
    const id = opts.only ? null : shelf.entry();
    if (id === null) return null;
    const opening = (shared ??= openShared(id));
    opening.then((held) => held ?? (shared = null), () => (shared = null));
    return opening;
  }

  /**
   * `find` in one ledger after another. One that cannot be reached hides nothing the others here have; another machine
   * is then not asked, as it could claim what is in the one that did not answer.
   */
  async function firstOf<T>(find: (l: Ledger) => Promise<T | null>): Promise<T | null> {
    const failures: unknown[] = [];
    for (const l of ledgers()) {
      if (l.remote && failures.length) break;
      try {
        const found = await find(l);
        if (found !== null) return found;
      } catch (err) {
        failures.push(err);
      }
    }
    if (failures.length) throw failures[0];
    return null;
  }

  async function byOrgId(id: string): Promise<Held | "all" | null> {
    ledgers();
    const known = orgsById.get(id);
    if (known) return known;
    if ((await sharedOrg())?.org.id === id) return "all";
    return firstOf(async (l) => (await orgsIn(l)).find((h) => h.org.id === id) ?? null);
  }

  /** The ledger with the task, run, ask, draft, rule … of this id, or null when no org this board shows has it. */
  async function byRowId(id: string): Promise<Store | null> {
    const key = IDENTIFIER.exec(id)?.[1];
    if (key) return (await byKey(key))?.store ?? null;
    ledgers();
    const known = holderOf.get(id);
    if (known) return known;
    return firstOf(async (l) => {
      const store = await openLedger(l.id);
      const orgId = await store.findOrg(id);
      if (!orgId || !(await orgsIn(l)).some((h) => h.org.id === orgId)) return null;
      holderOf.set(id, store);
      return store;
    });
  }
  const mustHold = async (id: string): Promise<Store> => (await byRowId(id)) ?? fail("not_found", `${id} not found`);

  async function nameOne(): Promise<never> {
    return fail("validation", `name one org for this (${(await joined.listOrgs()).map((o) => o.key).join(", ")}): ${ALL_ORGS} only reads over them`);
  }

  /** Two tasks linked to each other are of one org. */
  async function sameLedger(a: string, b: string): Promise<Store> {
    const [first, second] = [await mustHold(a), await mustHold(b)];
    return first === second ? first : fail("cross_org", "the two tasks belong to different orgs");
  }

  /** The orgs a line of the shared conversation is about, as far as it says: its tasks' and any org it names. */
  async function orgsNamed(i: OrgMessageInput): Promise<string[]> {
    const tasks = [...(i.refs ?? []), ...(i.card ? [i.card.identifier] : [])].map((r) => IDENTIFIER.exec(r)?.[1]);
    const orgs = await joined.listOrgs();
    const word = (w: string, flags = "") => new RegExp(`(?<![A-Za-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`, flags).test(i.body);
    return orgs.filter((o) => tasks.includes(o.key) || i.orgs?.includes(o.key) || word(o.key) || word(o.name, "i")).map((o) => o.key);
  }

  const newest = <T>(at: (x: T) => string) => (a: T, b: T) => at(b).localeCompare(at(a));
  const oldest = <T>(at: (x: T) => string) => (a: T, b: T) => at(a).localeCompare(at(b));

  /** What a read over ALL gives. A call not here needs one org. */
  const overAll: { [K in OrgCall]?: Store[K] } = {
    listTasks: async (_, filter) => (await each((h) => inOne.listTasks(h, filter))).flat(),
    listProjects: async () => (await each((h) => h.store.listProjects(h.org.id))).flat(),
    listAgents: async () => (await each((h) => h.store.listAgents(h.org.id))).flat(),
    listInitiatives: async () => (await each((h) => h.store.listInitiatives(h.org.id))).flat(),
    listInitiativeUpdates: async (_, key) =>
      key === undefined ? (await each((h) => h.store.listInitiativeUpdates(h.org.id))).flat().sort(newest((u) => u.createdAt)) : nameOne(),
    listInitiativeDrafts: async () => (await each((h) => h.store.listInitiativeDrafts(h.org.id))).flat().sort(oldest((u) => u.createdAt)),
    listOpenAsks: async () => (await each(inOne.listOpenAsks)).flat().sort(oldest((a) => a.createdAt)),
    listClaimable: async () => (await each(inOne.listClaimable)).flat(),
    listHandoffs: async (_, project, o) => (await each((h) => h.store.listHandoffs(h.org.id, project, o))).flat(),
    searchRules: async (_, query, o) => {
      const hits = await each(async (h) => (await h.store.searchRules(h.org.id, query, o)).map((hit) => ({ ...hit, org: h.org.key })));
      return hits.flat().sort((a, b) => b.score - a.score).slice(0, o?.limit ?? RULES_LIMIT);
    },
    inboxQueue: async () => (await each(inOne.inboxQueue)).flat().sort(inboxOrder(clock().getTime())),
    nextInboxItem: async (id) => (await overAll.inboxQueue!(id))[0] ?? null,
    latestSeq: async () => {
      const seqs = await each((h) => h.store.latestSeq(h.org.id));
      const own = (await sharedOrg())!;
      return seqs.reduce((a, b) => a + b, await own.store.latestSeq(own.org.id));
    },
    lastUndoable: async () => (await each((h) => h.store.lastUndoable(h.org.id))).filter((at) => at !== null).sort().at(-1) ?? null,
    undo: async (_, actor) => {
      const tops = (await each(async (h) => ({ ...h, at: await h.store.lastUndoable(h.org.id) }))).filter((t) => t.at !== null);
      const top = tops.sort(newest((t) => t.at!))[0] ?? fail("nothing_to_undo", "nothing to undo");
      return top.store.undo(top.org.id, actor);
    },
    addOrgMessage: async (_, input) => {
      for (const ref of input.refs ?? []) if (!(await joined.getTask(ref))) fail("validation", `no task ${ref} in any org`);
      const own = (await sharedOrg())!;
      return own.store.addOrgMessage(own.org.id, { ...input, orgs: await orgsNamed(input) });
    },
    listOrgMessages: async (_, q) => {
      const own = (await sharedOrg())!;
      return own.store.listOrgMessages(own.org.id, q);
    },
  };

  const byOrg = Object.fromEntries(
    BY_ORG.map((call) => [
      call,
      async (orgId: string, ...rest: unknown[]) => {
        const at = (await byOrgId(orgId)) ?? fail("not_found", `org ${orgId}`);
        if (at === "all") return ((overAll[call] ?? nameOne) as Fn)(orgId, ...rest);
        if (call in inOne) return (inOne[call as keyof typeof inOne] as Fn)(at, ...rest);
        return (at.store[call] as Fn)(orgId, ...rest);
      },
    ]),
  ) as unknown as Pick<Store, OrgCall>;
  const byId = Object.fromEntries(
    BY_ID.map((call) => [call, async (id: string, ...rest: unknown[]) => ((await mustHold(id))[call] as Fn)(id, ...rest)]),
  ) as unknown as Pick<Store, IdCall>;

  const own: Omit<Store, OrgCall | IdCall> = {
    backend: "sqlite",
    async close() {
      const all = await Promise.allSettled(opened.values());
      opened.clear();
      await Promise.all(all.map((s) => (s.status === "fulfilled" ? s.value.close() : undefined)));
    },
    async createOrg({ key, name }) {
      if (key === ALL_ORGS) fail("validation", `${ALL_ORGS} stands for every org together: give the org another key`);
      if (opts.only) fail("validation", `this board is open for ${opts.only} only`);
      if (await byKey(key)) fail("validation", `there is an org ${key} already`);
      const place = shelf.placeFor(key);
      const org = await (await openLedger(place)).createOrg({ key, name });
      shelf.record(key, place);
      return org;
    },
    async getOrg(idOrKey) {
      if (idOrKey === ALL_ORGS) return (await sharedOrg())?.org ?? null;
      const found = (await byKey(idOrKey)) ?? (await byOrgId(idOrKey));
      return found === "all" ? (await sharedOrg())!.org : (found?.org ?? null);
    },
    listOrgs: async () => (await each(async (h) => h.org)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key)),
    findOrg: async (id) => (await byRowId(id))?.findOrg(id) ?? null,
    getTask: (id) => oneRow(id, (s) => s.getTask(id), (t) => [t.id]),
    getAsk: (id) => oneRow(id, (s) => s.getAsk(id), (a) => [a.id, a.taskId]),
    getInitiativeUpdate: async (id) => (await byRowId(id))?.getInitiativeUpdate(id) ?? null,
    addRelation: async (from, type, to, actor) => (await sameLedger(from, to)).addRelation(from, type, to, actor),
    block: async (id, predecessor, by) => (await sameLedger(id, predecessor)).block(id, predecessor, by),
    unblock: async (id, predecessor, by) => (await sameLedger(id, predecessor)).unblock(id, predecessor, by),
    async expireLeases(orgId) {
      if (orgId === undefined) return (await each((h) => h.store.expireLeases(h.org.id))).flat();
      const at = (await byOrgId(orgId)) ?? fail("not_found", `org ${orgId}`);
      return at === "all" ? nameOne() : at.store.expireLeases(orgId);
    },
  };
  const joined: Store = {
    ...byOrg,
    ...byId,
    ...own,
    async createTask(orgId, input, actor) {
      const parent = input.parentId ? await joined.getTask(input.parentId) : null;
      if (parent && parent.orgId !== orgId) fail("cross_org", "a sub-task belongs to its parent's org");
      return byOrg.createTask(orgId, input, actor);
    },
  };
  return joined;
}
