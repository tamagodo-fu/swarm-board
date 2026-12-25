// One org as a folder: written out, read in on another machine (or beside the others), and taken off this one.
//   org.json     what it is, and the counts to check it by
//   README.md    the same for the person: what is in it, the sign-ins to make again, what will not work there
//   board.db     its ledger
//   state/       the files of its tasks and what the runner keeps for it, as in the state folder
//   chat-files/  the files handed to the Chief of Staff
//   config/      orgs/<key>/
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  ALL_ORGS, copyOrg, fileStamp, keptLines, openSqliteStore, orgFacts, orgIds, othersIn, removeLedger, splitLedger, sqliteInUse, sqliteIntegrity, SwarmBoardError, type OrgFacts, type OrgMessage,
} from "@swarm-board/core";
import { defaultStateDir } from "./artifacts.ts";
import { ledgerFromEnv } from "./open.ts";
import { isSsh, ownLedgerPath, readLedgerTable, tablePath, touchLedger, updateLedgerTable, writeLedgerTable, type LedgerTable } from "./ledger-table.ts";
import { chatFiles, cleaner, commandsOf, configDir, copyClean, credentials, isOfOrg, machinePaths, macOnly, readTools, statePaths, withoutValues, type OrgIds } from "./org-places.ts";
import { liveResidents } from "./resident.ts";

type Env = Record<string, string | undefined>;

const refuse = (why: string) => new SwarmBoardError("validation", why);
const MANIFEST = "org.json";
/** What a written-out org holds. */
const CONTENTS = [MANIFEST, "README.md", "board.db", "state", "chat-files", "config"];

export interface OrgExport {
  format: 1;
  exportedAt: string;
  facts: OrgFacts;
  /** Of the conversation over all orgs, only the turns about these. */
  only?: string[];
  /** Files per folder: what lies beside the ledger. */
  files: { state: number; chatFiles: number; config: number };
  credentials: string[];
  warnings: string[];
}

/** The SQLite file SWARM_BOARD_DB names: the table lies beside it. */
function boardFile(env: Env): string {
  const ledger = ledgerFromEnv(env);
  if (ledger.kind === "sqlite") return resolve(ledger.path);
  throw refuse(ledger.kind === "ssh" ? `the ledger is on ${ledger.host}: run this there` : "the ledger is Postgres: an org is moved as a SQLite file only");
}

/** The file an org's ledger is in. */
function ledgerFile(env: Env, key: string): string {
  const db = boardFile(env);
  const table = readLedgerTable(db);
  const place = table ? (key === ALL_ORGS ? table.entry : table.orgs[key]) : db;
  if (!place) throw new SwarmBoardError("not_found", `${key} is not in ${tablePath(db)}`);
  if (isSsh(place)) throw refuse(`the ledger of ${key} is on ${place.slice(6)}: run this there`);
  if (!existsSync(place)) throw refuse(`no ledger at ${place}`);
  return place;
}

/** Opened once by this version, so that its tables are the ones this version makes. */
const bringUpToDate = async (path: string) => (await openSqliteStore(path)).close();

async function conversationLines(path: string): Promise<OrgMessage[]> {
  const store = await openSqliteStore(path);
  try {
    const all = await store.getOrg(ALL_ORGS);
    return all ? await store.listOrgMessages(all.id) : [];
  } finally {
    await store.close();
  }
}

const countFiles = (dir: string): number =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? countFiles(join(dir, e.name)) : 1), 0) : 0;

const countAt = (path: string): number => (statSync(path).isDirectory() ? countFiles(path) : 1);

/** Puts the org's files into `to` as an export holds them. `lines`: only what was handed over with these. Returns what stays behind. */
function copyFiles(env: Env, key: string, ids: OrgIds, to: string, clean: (text: string) => string, lines?: string[]): string[] {
  const stateDir = defaultStateDir(env);
  // The order and place the Chief of Staff keeps over all orgs would name the ones left behind.
  const left = (lines ? [] : statePaths(env, key, ids)).flatMap((p) => copyClean(join(stateDir, p), join(to, "state", p), clean));
  const chat = chatFiles(env, ids.orgId);
  for (const n of existsSync(chat) ? readdirSync(chat) : []) if (!lines || lines.includes(n)) left.push(...copyClean(join(chat, n), join(to, "chat-files", ids.orgId, n), clean));
  const config = configDir(env, key);
  if (existsSync(config)) {
    left.push(...copyClean(config, join(to, "config"), clean));
    const tools = join(to, "config", "tools.json");
    if (existsSync(tools)) writeFileSync(tools, withoutValues(readFileSync(tools, "utf8")));
  }
  return left;
}

const filesUnder = (dir: string): OrgExport["files"] => ({ state: countFiles(join(dir, "state")), chatFiles: countFiles(join(dir, "chat-files")), config: countFiles(join(dir, "config")) });

/**
 * Writes the org into the new folder `out`. Safe while the board runs. For ALL (the conversation over all orgs), `only`
 * names the orgs that go with it: a turn that names another, or none, stays behind.
 */
export async function exportOrg(env: Env, key: string, out: string, only: string[] = [], now = new Date()): Promise<OrgExport> {
  const from = ledgerFile(env, key);
  const dest = resolve(out);
  if (existsSync(dest)) throw refuse(`${dest} is already there: name a new folder`);
  if (only.length && key !== ALL_ORGS) throw refuse("--only goes with ALL");
  await bringUpToDate(from);
  if (!orgFacts(from, key)) throw new SwarmBoardError("not_found", `org ${key}`);

  const { clean, removed } = cleaner();
  const warnings: string[] = [];
  const all = only.length ? await conversationLines(from) : [];
  const lines = only.length ? keptLines(all, (orgs) => orgs.size > 0 && [...orgs].every((o) => only.includes(o))) : undefined;
  if (lines) warnings.push(`会話は ${only.join("・")} だけの ${lines.length} 行を入れた。ほかの Org の話と、どの Org の話か分からない ${all.length - lines.length} 行は入れていない`);

  const partial = `${dest}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true, mode: 0o700 });
  try {
    // The ledger first: a file is written before the ledger names it, so every file the copy names is there.
    const facts = await copyOrg(from, key, join(partial, "board.db"), { clean, ...(lines ? { lines } : {}) });
    const ids = orgIds(join(partial, "board.db"), key);
    const left = copyFiles(env, key, ids, partial, clean, lines);
    const config = configDir(env, key);
    if (!existsSync(config) && key !== ALL_ORGS) warnings.push(`${config} が無いので、設定は入っていない`);
    const tools = readTools(config);
    const working = Object.values(facts.states).filter((s) => s === "In Progress").length;
    if (working) warnings.push(`進行中のタスクが ${working} 件ある。移す先では、確保の期限が切れたところで Todo に戻る`);
    if (removed()) warnings.push(`秘密らしい文字列を ${removed()} か所、[secret removed] に置き換えた`);
    if (left.length) warnings.push(`リンクと秘密のファイルは入れていない: ${left.join("、")}`);
    const manifest: OrgExport = {
      format: 1,
      exportedAt: now.toISOString(),
      facts,
      ...(only.length ? { only } : {}),
      files: filesUnder(partial),
      credentials: credentials(tools, existsSync(join(defaultStateDir(env), "slack", `${key}.json`))),
      warnings: [...macOnly(tools), ...warnings],
    };
    writeFileSync(join(partial, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(partial, "README.md"), readme(manifest));
    renameSync(partial, dest);
    return manifest;
  } catch (e) {
    rmSync(partial, { recursive: true, force: true });
    throw e;
  }
}

/** The files an org read in here has beside its ledger, counted as `OrgExport.files`. */
export function filesOf(env: Env, key: string, orgId: string): OrgExport["files"] {
  const ids = orgIds(ledgerFile(env, key), key);
  return {
    state: statePaths(env, key, ids).reduce((n, p) => n + countAt(join(defaultStateDir(env), p)), 0),
    chatFiles: countFiles(chatFiles(env, orgId)),
    config: countFiles(configDir(env, key)),
  };
}

const bullets = (lines: string[]) => (lines.length ? lines.map((l) => `- ${l}\n`).join("") : "- 無い\n");

function readme(m: OrgExport): string {
  const { key, rows, lastTask } = m.facts;
  return `# ${key} の書き出し

${m.exportedAt} に書き出した、${key} の台帳とファイルです。秘密(token・cookie・サインイン)は入っていません。

移す先の swarm-board で \`sb org import <このフォルダ>\` を実行すると、読み込んで件数を確かめます。

## 中身

| 置き場所 | 中身 |
|---|---|
| \`board.db\` | 台帳: タスク ${rows.tasks ?? 0} 件(最後の番号 ${key}-${lastTask})、経緯 ${rows.events ?? 0} 件、判断ルール ${rows.handoffs ?? 0} 件、Initiative ${rows.initiatives ?? 0} 件 |
| \`state/\` | タスクの成果物と添付、runner が Org ごとに覚えていること: ${m.files.state} ファイル |
| \`chat-files/\` | Chief of Staff に渡したファイル: ${m.files.chatFiles} ファイル |
| \`config/\` | Org の設定(\`orgs/${key.toLowerCase()}/\`): ${m.files.config} ファイル |
| \`org.json\` | 突き合わせに使う件数と、各タスクの状態 |

## 移す先で作り直す認証

${bullets(m.credentials)}
## 移す前に見ること

${bullets(m.warnings)}`;
}

export function readExport(dir: string): OrgExport {
  const path = join(resolve(dir), MANIFEST);
  if (!existsSync(path)) throw refuse(`${resolve(dir)} is not an org written by sb org export`);
  const m = JSON.parse(readFileSync(path, "utf8")) as OrgExport;
  if (m.format !== 1) throw refuse(`${path}: made by a newer swarm-board`);
  // They name files and folders here, and the folder came from another machine.
  if (!/^[A-Z][A-Z0-9]{0,9}$/.test(m.facts?.key) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(m.facts.orgId)) throw refuse(`${path}: not an org`);
  return m;
}

/** What differs between two looks at an org, as lines; none: they are the same. */
export function differences(a: OrgFacts, b: OrgFacts): string[] {
  const counts = (["seq", "lastTask"] as const).filter((k) => a[k] !== b[k]).map((k) => `${k}: ${a[k]} / ${b[k]}`);
  // A table that only one of them has came with a newer version of swarm-board.
  const rows = Object.keys(a.rows).filter((t) => t in b.rows && a.rows[t] !== b.rows[t]).map((t) => `${t}: ${a.rows[t]} / ${b.rows[t]} rows`);
  const ids = [...new Set([...Object.keys(a.states), ...Object.keys(b.states)])];
  return [...counts, ...rows, ...ids.filter((i) => a.states[i] !== b.states[i]).map((i) => `${i}: ${a.states[i] ?? "none"} / ${b.states[i] ?? "none"}`)];
}

/** Stops on a folder that lost something on its way, or holds more than its org. */
function mustBeWhole(source: string, m: OrgExport): void {
  const others = othersIn(join(source, "board.db"), m.facts.key);
  if (others.length) throw refuse(`the ledger in ${source} also holds ${others.join(", ")}`);
  const files = filesUnder(source);
  const lost = (Object.keys(files) as Array<keyof typeof files>).filter((k) => files[k] !== m.files[k]);
  const finder = leaves(source).filter((p) => basename(p) === ".DS_Store");
  if (lost.length) throw refuse(`${source} is not whole: ${lost.map((k) => `${k}: ${files[k]} of ${m.files[k]} files`).join(", ")}${finder.length ? `. The Finder made ${finder.join(", ")}: delete what was not written out` : ""}`);
}

/** Puts an exported org on this board, in a ledger file of its own, and checks it against what was written out. */
export async function importOrg(env: Env, dir: string): Promise<OrgExport> {
  const source = resolve(dir);
  const m = readExport(source);
  leaves(source); // no links anywhere
  // A log beside the ledger would be read with it here, and not be there where it is copied to.
  const extra = readdirSync(source).filter((n) => !CONTENTS.includes(n));
  if (extra.length) throw refuse(`${source} has more than was written out: ${extra.slice(0, 5).join(", ")}`);
  const { key, orgId } = m.facts;
  const verdict = sqliteIntegrity(join(source, "board.db"));
  if (verdict !== "ok") throw refuse(`the ledger in ${source} is damaged: ${verdict}`);

  const db = boardFile(env);
  const table: LedgerTable | null = readLedgerTable(db) ?? (existsSync(db) ? null : { orgs: {} });
  if (!table) throw refuse(`the orgs of this board share ${db}: give each its own ledger first (sb org split)`);
  if (key === ALL_ORGS ? table.entry : table.orgs[key]) throw refuse(`${key} is already on this board`);

  const stateDir = defaultStateDir(env);
  const ledger = ownLedgerPath(db, key);
  const ids = orgIds(join(source, "board.db"), key);
  if (ids.orgId !== orgId) throw refuse(`the ledger in ${source} is not of the org ${MANIFEST} names`);
  const under = (from: string, to: string) => leaves(join(source, from)).map((p) => ({ from: join(source, from, p), to: join(to, p) }));
  const strange = leaves(join(source, "state")).filter((p) => !isOfOrg(p, key, ids));
  if (strange.length) throw refuse(`not files of ${key}, so nothing was read in: ${strange.slice(0, 5).join(", ")}`);
  mustBeWhole(source, m);
  // Files are found by the id of their task, in one folder for every org; the disk may not tell A from a.
  const taskIds = new Set(ids.tasks.map((t) => t.toLowerCase()));
  for (const [other, file] of Object.entries(table.orgs).filter(([, p]) => !isSsh(p) && existsSync(p))) {
    const twice = orgIds(file, other).tasks.find((t) => taskIds.has(t.toLowerCase()));
    if (twice) throw refuse(`${other} has a task with the id ${twice} too, so nothing was read in`);
  }
  const copies = [{ from: join(source, "board.db"), to: ledger }, ...under("state", stateDir), ...under(`chat-files/${orgId}`, chatFiles(env, orgId)), ...under("config", configDir(env, key))];
  const taken = copies.filter((c) => existsSync(c.to));
  if (taken.length) throw refuse(`already there, so nothing was read in: ${taken.map((c) => c.to).slice(0, 5).join(", ")}${taken.length > 5 ? ` and ${taken.length - 5} more` : ""}`);

  // Only what this run made goes again when it fails: another import may be at the same.
  const made: string[] = [];
  try {
    for (const c of copies) {
      mkdirSync(dirname(c.to), { recursive: true, mode: 0o700 });
      if (existsSync(c.to)) throw refuse(`already there: ${c.to}`);
      made.push(c.to);
      copyFileSync(c.from, c.to, constants.COPYFILE_EXCL);
    }
    await bringUpToDate(ledger);
    const wrong = differences(m.facts, orgFacts(ledger, key)!);
    if (wrong.length) throw refuse(`${key} did not come over as it was written out: ${wrong.slice(0, 5).join(", ")}`);
    updateLedgerTable(db, (t) => (key === ALL_ORGS ? { ...t, entry: ledger } : { ...t, orgs: { ...t.orgs, [key]: ledger } }));
  } catch (e) {
    if (made.includes(ledger)) removeLedger(ledger);
    for (const p of made) rmSync(p, { recursive: true, force: true });
    throw e;
  }
  // The other machine of a ledger over ssh fetches from these at once (runner/src/remote-files.ts): one that is missing
  // stops the exchange.
  for (const dir of ["artifacts", "files", "queue"]) mkdirSync(join(stateDir, dir), { recursive: true });
  return { ...m, warnings: [...m.warnings, ...commandsOf(readTools(join(source, "config")))] };
}

/** The files under `dir`, by path from it. An export has no links: one would lead out of the folder. */
function leaves(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return leaves(join(dir, e.name)).map((p) => join(e.name, p));
    if (!e.isFile()) throw refuse(`${join(dir, e.name)} is a link: this is not as it was written out`);
    return [e.name];
  });
}

export interface Removed {
  key: string;
  /** What was deleted. */
  gone: string[];
  /** Files that may still hold the org's rows, for the person to look at. */
  left: string[];
  /** Lines of the conversation over all orgs that name no org: they stay, whatever they are about. */
  unnamed: number;
}

/**
 * Takes the org off this machine, once `exported` holds it as it is now. Where the table already sends the org to
 * another machine, only what is left here goes: the org stays on the board, with its settings and its conversation.
 */
export async function removeOrg(env: Env, key: string, exported: string): Promise<Removed> {
  const db = boardFile(env);
  const table = readLedgerTable(db);
  if (!table) throw refuse(`the orgs of this board share ${db}: give each its own ledger first (sb org split)`);
  const place = key === ALL_ORGS ? table.entry : table.orgs[key];
  if (!place) throw new SwarmBoardError("not_found", `${key} is not in ${tablePath(db)}`);
  const moved = isSsh(place);
  const ledger = moved ? ownLedgerPath(db, key) : place;
  if (!existsSync(ledger)) throw refuse(`no ledger of ${key} on this machine`);

  const others = othersIn(ledger, key);
  if (others.length) throw refuse(`${ledger} also holds ${others.join(", ")}: only an org with a ledger file to itself can be removed`);

  const source = resolve(exported);
  const m = readExport(source);
  const now = orgFacts(ledger, key)!;
  if (m.facts.orgId !== now.orgId) throw refuse(`${source} holds ${m.facts.key}, not ${key}`);
  if (m.only) throw refuse(`${source} holds only the turns about ${m.only.join(", ")}: export ${key} without --only`);
  if (m.facts.seq !== now.seq) throw refuse(`${key} has changed since ${source} was written (event ${m.facts.seq}, now ${now.seq}): export it again`);
  const verdict = sqliteIntegrity(join(source, "board.db"));
  if (verdict !== "ok") throw refuse(`the ledger in ${source} is damaged: ${verdict}`);
  const running = liveResidents(defaultStateDir(env));
  if (running.length) throw refuse(`stop these first, then remove: ${running.join(", ")}`);
  const written = [ledger, ...(!moved && table.entry && !isSsh(table.entry) ? [table.entry] : [])];
  const inUse = written.filter((file) => existsSync(file) && sqliteInUse(file));
  if (inUse.length) throw refuse(`${inUse.join(", ")} is open: stop what uses it (an agent with the MCP server of swarm-board does), then remove`);

  const ids = orgIds(ledger, key);
  // Of a moved org the files stay here, and what the runner kept for it goes on over there: the folder need only be whole.
  if (moved) mustBeWhole(source, m);
  const missing = [...differences(orgFacts(join(source, "board.db"), key)!, now), ...(moved ? [] : notIn(source, env, key, ids))];
  if (missing.length) throw refuse(`nothing was deleted: ${source} does not hold ${key} as it is now (${missing.slice(0, 5).join(", ")}). Stop the board, then export it again`);
  // The files of a moved org's tasks and conversation stay: this board's Inbox goes on showing them.
  const kept = (p: string) => moved && /^(artifacts|files)\//.test(p);
  const state = [...statePaths(env, key, ids).filter((p) => !kept(p)), ...machinePaths(env, key, ids)].map((p) => join(defaultStateDir(env), p));
  const gone = [...state, ...(moved ? [] : [chatFiles(env, ids.orgId), configDir(env, key)])].filter((p) => existsSync(p));

  let unnamed = 0;
  if (!moved) {
    if (table.entry && key !== ALL_ORGS && !isSsh(table.entry)) unnamed = await forget(env, table.entry, key);
    updateLedgerTable(db, (t) => {
      const { [key]: _, ...orgs } = t.orgs;
      return key === ALL_ORGS ? { orgs } : { ...t, orgs };
    });
  }
  removeLedger(ledger);
  for (const p of gone) rmSync(p, { recursive: true, force: true });
  return { key, gone: [ledger, ...gone], left: leftovers(db, ledger, defaultStateDir(env)), unnamed };
}

/** The org's files that are not in the folder `source` as an export would write them now. */
function notIn(source: string, env: Env, key: string, ids: OrgIds): string[] {
  const again = mkdtempSync(join(tmpdir(), "sb-org-remove-"));
  try {
    copyFiles(env, key, ids, again, cleaner().clean);
    return leaves(again).filter((p) => !existsSync(join(source, p)) || !readFileSync(join(source, p)).equals(readFileSync(join(again, p))));
  } finally {
    rmSync(again, { recursive: true, force: true });
  }
}

/** What beside the board may still hold the org: the ledger all orgs shared, and copies made before a migration, a restore or a split. */
function leftovers(db: string, ledger: string, stateDir: string): string[] {
  const named = (dir: string, is: (name: string) => boolean) => (existsSync(dir) ? readdirSync(dir) : []).filter((n) => is(n) && !/-(wal|shm)$/.test(n)).map((n) => join(dir, n));
  return [...new Set([
    ...named(dirname(db), (n) => n === basename(db) || n.startsWith(`${basename(db)}.`)),
    ...named(join(dirname(db), "ledgers"), (n) => n.startsWith(`${basename(ledger)}.`) || n.startsWith("split-")),
    ...named(stateDir, (n) => n === "backups" || n.includes(".before-restore-")),
  ])];
}

/** Takes the turns that name the org out of the conversation over all orgs. Returns how many lines name none. */
async function forget(env: Env, entry: string, key: string): Promise<number> {
  const lines = await conversationLines(entry);
  if (!lines.length) return 0;
  const kept = keptLines(lines, (orgs) => !orgs.has(key));
  if (kept.length < lines.length) {
    // Made again without them: a delete would leave the text in the file.
    await copyOrg(entry, ALL_ORGS, `${entry}.new`, { lines: kept });
    removeLedger(entry);
    renameSync(`${entry}.new`, entry);
    for (const m of lines) if (!kept.includes(m.id) && /^[\w-]+$/.test(m.id)) rmSync(join(chatFiles(env, m.orgId), m.id), { recursive: true, force: true });
  }
  return keptLines(lines, (orgs) => orgs.size === 0).length;
}

export interface Split {
  /** The ledger all orgs shared: it takes no more writes, and stays until the person deletes it. */
  old: string;
  orgs: Array<{ key: string; ledger: string; before: OrgFacts; after: OrgFacts; differences: string[] }>;
  /** Where this is kept. */
  record: string;
}

/** Gives each org of a shared ledger a file of its own, and the conversation over all orgs another. */
export async function splitBoard(env: Env, now = new Date()): Promise<Split> {
  const db = boardFile(env);
  if (readLedgerTable(db)) throw refuse(`${tablePath(db)} is already there: the orgs have ledgers of their own`);
  if (!existsSync(db)) throw refuse(`no ledger at ${db} (set SWARM_BOARD_DB)`);
  const running = liveResidents(defaultStateDir(env));
  if (running.length) throw refuse(`stop these first, then split: ${running.join(", ")}`);
  const store = await openSqliteStore(db);
  const keys = (await store.listOrgs()).map((o) => o.key);
  await store.close();

  const to = Object.fromEntries([...new Set([...keys, ALL_ORGS])].map((k) => [k, ownLedgerPath(db, k)]));
  const taken = Object.values(to).filter((p) => existsSync(p));
  if (taken.length) throw refuse(`already there: ${taken.join(", ")}`);
  mkdirSync(join(dirname(db), "ledgers"), { recursive: true, mode: 0o700 });

  const { [ALL_ORGS]: entry, ...orgFiles } = to;
  const before = Object.fromEntries(keys.map((k) => [k, orgFacts(db, k)!]));
  let orgs: Split["orgs"] = [];
  let used = false;
  await splitLedger(db, Object.fromEntries(keys.map((k) => [k, to[k]!])), () => {
    orgs = keys.map((key) => {
      const after = orgFacts(to[key]!, key)!;
      return { key, ledger: to[key]!, before: before[key]!, after, differences: differences(before[key]!, after) };
    });
    const wrong = orgs.flatMap((o) => o.differences.map((d) => `${o.key} ${d}`));
    // Something wrote between the look and the lock: the copies are right, but the record would not show it.
    if (wrong.length) throw refuse(`the ledger changed while it was split, so it was left as it is: ${wrong.slice(0, 5).join(", ")}`);
    used = true;
    if (!keys.includes(ALL_ORGS)) touchLedger(entry!);
    writeLedgerTable(db, { orgs: Object.fromEntries(Object.entries(orgFiles)), entry: entry! });
  }).catch((e: unknown) => {
    // The new files went again: a table that names them would leave the board with none.
    if (used) for (const p of [tablePath(db), ...(keys.includes(ALL_ORGS) ? [] : [entry!])]) rmSync(p, { force: true });
    throw e;
  });
  const record = join(dirname(db), "ledgers", `split-${fileStamp(now)}.json`);
  const split: Split = { old: db, orgs, record };
  writeFileSync(record, `${JSON.stringify(split, null, 2)}\n`, { mode: 0o600 });
  return split;
}
