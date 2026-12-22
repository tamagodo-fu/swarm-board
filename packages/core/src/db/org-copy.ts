// One org's rows from one SQLite ledger into a ledger file of its own. Rows are copied into a new file and never
// deleted out of an old one: a delete leaves its text in the file's free pages.
import { closeSync, existsSync, openSync, rmSync } from "node:fs";
import Database from "better-sqlite3";
import { fail } from "../errors.ts";
import { ensureSearchIndex } from "../store/search.ts";
import { migrate } from "./migrate.ts";
import { openSqliteDb } from "./sqlite.ts";

/** What two ledgers of the same org are compared by. */
export interface OrgFacts {
  key: string;
  orgId: string;
  /** The org's last event number: any later event makes it larger. */
  seq: number;
  /** The number of the last task made. */
  lastTask: number;
  /** Rows per table. */
  rows: Record<string, number>;
  /** Task identifier → state. */
  states: Record<string, string>;
}

export interface CopyOptions {
  /** Applied to every text on its way into the new file. */
  clean?: (text: string) => string;
  /** The conversation lines to take (their ids); the others stay behind. Default: all. */
  lines?: string[];
}

/** The tables with rows of an org, and the column that says which. */
function orgTables(db: Database.Database, schema = "main"): Array<{ table: string; org: string; columns: string[] }> {
  const tables = db.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>;
  return tables.flatMap(({ name }) => {
    const columns = db.pragma(`${schema}.table_info("${name}")`) as Array<{ name: string }>;
    if (!columns.some((c) => c.name === "org_id")) return [];
    return [{ table: name, org: name === "orgs" ? "id" : "org_id", columns: columns.map((c) => c.name) }];
  });
}

/** An org as the ledger file has it; null when it is not there. */
export function orgFacts(path: string, key: string): OrgFacts | null {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    return factsIn(db, key);
  } finally {
    db.close();
  }
}

/** What else the ledger file holds than the org: the keys of other orgs, and tables with rows of an org it does not have. */
export function othersIn(path: string, key: string): string[] {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const orgs = db.prepare("SELECT key FROM orgs WHERE key <> ? ORDER BY key").all(key) as Array<{ key: string }>;
    const stray = orgTables(db).filter((t) => db.prepare(`SELECT 1 FROM "${t.table}" WHERE "${t.org}" NOT IN (SELECT id FROM orgs) LIMIT 1`).get());
    return [...orgs.map((o) => o.key), ...(stray.length ? [`rows of no org (${stray.map((t) => t.table).join(", ")})`] : [])];
  } finally {
    db.close();
  }
}

/** The ids its files are named by. The ledger may come from another machine: one that is not an id could lead out of its folder. */
export function orgIds(path: string, key: string): { orgId: string; tasks: string[]; runs: string[] } {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const column = (table: string, name: string, shape: RegExp) =>
      (db.prepare(`SELECT r.${name} AS v FROM ${table} r JOIN orgs o ON o.id = r.org_id WHERE o.key = ?`).all(key) as Array<{ v: string }>).map(({ v }) => {
        if (!shape.test(v)) fail("validation", `${path} has a ${name} in ${table} that is not one: ${v}`);
        return v;
      });
    column("tasks", "identifier", new RegExp(`^${key}-\\d+$`));
    const id = /^[\w-]+$/;
    return { orgId: (db.prepare("SELECT id FROM orgs WHERE key = ?").get(key) as { id: string }).id, tasks: column("tasks", "id", id), runs: column("runs", "id", id) };
  } finally {
    db.close();
  }
}

function factsIn(db: Database.Database, key: string): OrgFacts | null {
  const org = db.prepare("SELECT id, event_seq, task_seq FROM main.orgs WHERE key = ?").get(key) as { id: string; event_seq: number; task_seq: number } | undefined;
  if (!org) return null;
  const count = (t: { table: string; org: string }) => (db.prepare(`SELECT count(*) AS n FROM main."${t.table}" WHERE "${t.org}" = ?`).get(org.id) as { n: number }).n;
  const tasks = db.prepare("SELECT identifier, state_name FROM main.tasks WHERE org_id = ? ORDER BY number").all(org.id) as Array<{ identifier: string; state_name: string }>;
  return {
    key,
    orgId: org.id,
    seq: org.event_seq,
    lastTask: org.task_seq,
    rows: Object.fromEntries(orgTables(db).map((t) => [t.table, count(t)])),
    states: Object.fromEntries(tasks.map((t) => [t.identifier, t.state_name])),
  };
}

/** Makes the ledger file `to` with one org of the ledger `from` and nothing else, and checks it against the original. */
export async function copyOrg(from: string, key: string, to: string, o: CopyOptions = {}): Promise<OrgFacts> {
  closeSync(openSync(to, "ax", 0o600)); // new, and only its owner reads it
  const fresh = openSqliteDb(to);
  try {
    await migrate(fresh);
    await ensureSearchIndex(fresh);
  } finally {
    await fresh.close();
  }
  const db = new Database(to, { fileMustExist: true });
  try {
    db.pragma("foreign_keys = OFF"); // a task's parent may come after it; checked below
    db.prepare("ATTACH ? AS src").run(from);
    const versions = (schema: string) => JSON.stringify(db.prepare(`SELECT version FROM ${schema}.schema_migrations ORDER BY version`).all());
    if (versions("main") !== versions("src")) fail("validation", `${from} was last opened by another version of swarm-board: open it with this one first`);
    const org = db.prepare("SELECT id FROM src.orgs WHERE key = ?").get(key) as { id: string } | undefined;
    if (!org) return fail("not_found", `org ${key} in ${from}`);
    db.function("clean", { deterministic: true }, (v: string) => o.clean!(v));
    const lines = o.lines && JSON.stringify(o.lines);
    const tables = orgTables(db);
    const source = new Map(orgTables(db, "src").map((t) => [t.table, t.columns]));
    const lost = [...source].flatMap(([table, columns]) => {
      const here = tables.find((t) => t.table === table)?.columns;
      return here ? columns.filter((c) => !here.includes(c)).map((c) => `${table}.${c}`) : [table];
    });
    if (lost.length) fail("validation", `${from} has what a new ledger has no place for: ${lost.join(", ")}`);
    db.exec("BEGIN");
    for (const t of tables) {
      // A ledger may lack a column whose migration was changed after it ran there: the copy has it, empty.
      const columns = t.columns.filter((c) => source.get(t.table)?.includes(c));
      const names = columns.map((c) => `"${c}"`).join(", ");
      const values = columns.map((c) => (o.clean ? `CASE typeof("${c}") WHEN 'text' THEN clean("${c}") ELSE "${c}" END` : `"${c}"`)).join(", ");
      const some = lines !== undefined && t.table === "events" ? " AND (type <> 'org_message' OR id IN (SELECT value FROM json_each(?)))" : "";
      db.prepare(`INSERT INTO main."${t.table}" (${names}) SELECT ${values} FROM src."${t.table}" WHERE "${t.org}" = ?${some}`).run(org.id, ...(some ? [lines] : []));
      const wrong = o.clean || some ? 0 : (db.prepare(`SELECT count(*) AS n FROM (SELECT * FROM (SELECT ${names} FROM src."${t.table}" WHERE "${t.org}" = ? EXCEPT SELECT ${names} FROM main."${t.table}"))`).get(org.id) as { n: number }).n;
      const [there, here] = ["src", "main"].map((s) => (db.prepare(`SELECT count(*) AS n FROM ${s}."${t.table}" WHERE "${t.org}" = ?`).get(org.id) as { n: number }).n);
      if (wrong || (!some && there !== here)) fail("validation", `${t.table}: ${here} of ${there} rows copied, ${wrong} not the same`);
    }
    db.exec("COMMIT");
    const broken = db.pragma("main.foreign_key_check") as Array<{ table: string }>;
    if (broken.length) fail("validation", `${broken.length} rows of ${key} point outside it (${[...new Set(broken.map((b) => b.table))].join(", ")})`);
    db.exec("DETACH src");
    db.pragma("journal_mode = DELETE"); // one file; opening it as a ledger turns WAL on again
    return factsIn(db, key)!;
  } finally {
    db.close();
  }
}

/** Removes a ledger file and what SQLite keeps beside it. */
export const removeLedger = (path: string) => ["", "-wal", "-shm", "-journal"].forEach((s) => rmSync(path + s, { force: true }));

const CLOSED = "this ledger was split into one per org (ledgers.json beside it): restart what still writes here";

/**
 * Copies each org of the ledger `from` into the file `to` gives it, while nothing can write to `from`; then `use` puts
 * the new files in its place, and `from` takes no more writes: a program started before would write where nobody looks.
 */
export async function splitLedger(from: string, to: Record<string, string>, use: () => void): Promise<Record<string, OrgFacts>> {
  const old = new Database(from, { fileMustExist: true, timeout: 5000 });
  const made: string[] = [];
  try {
    old.exec("BEGIN IMMEDIATE");
    const facts: Record<string, OrgFacts> = {};
    for (const [key, path] of Object.entries(to)) {
      if (existsSync(path)) fail("validation", `already there: ${path}`); // another split's, and not to be removed below
      made.push(path);
      facts[key] = await copyOrg(from, key, path);
    }
    for (const { table } of orgTables(old)) {
      for (const op of ["INSERT", "UPDATE", "DELETE"]) old.exec(`CREATE TRIGGER "closed_${table}_${op}" BEFORE ${op} ON "${table}" BEGIN SELECT RAISE(ABORT, '${CLOSED}'); END`);
    }
    use();
    old.exec("COMMIT");
    return facts;
  } catch (e) {
    if (old.inTransaction) old.exec("ROLLBACK");
    made.forEach(removeLedger);
    throw e;
  } finally {
    old.close();
  }
}
