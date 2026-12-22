// `sb backup` / `sb restore` against temporary ledgers and state folders.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteStore, sqliteIntegrity, type Store } from "@swarm-board/core";
import { restoreBackup } from "../src/backup.ts";
import { addChatFile, addTaskFile, listTaskFiles, markResident, openStoreFromEnv, readChatFile, readTaskFile, runCli } from "../src/index.ts";

const run = promisify(execFile);
const BIN = join(import.meta.dirname, "../src/bin.ts");
const MESSAGE = "00000000-0000-4000-8000-000000000001";

const dirs: string[] = [];
const stores: Store[] = [];
const unmarks: Array<() => void> = [];
afterEach(async () => {
  while (unmarks.length) unmarks.pop()!();
  while (stores.length) await stores.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "sb-backup-"));
  dirs.push(dir);
  return dir;
}

/** A state folder as the resident processes use it, and `sb` pointed at it. */
function place(root = temp()) {
  const stateDir = join(root, "state");
  const dbPath = join(stateDir, "board.db");
  const env: Record<string, string> = { SWARM_BOARD_DB: dbPath, SWARM_BOARD_STATE_DIR: stateDir };
  async function sb(argv: string[], extra: Record<string, string> = {}) {
    let stdout = "";
    let stderr = "";
    const code = await runCli(argv, {
      // backup and restore open no store
      store: undefined as unknown as Store,
      env: { ...env, ...extra },
      stdout: (s) => (stdout += s),
      stderr: (s) => (stderr += s),
      readStdin: async () => "",
    });
    return { code, stdout, stderr };
  }
  return { root, stateDir, dbPath, env, sb };
}

async function open(path: string): Promise<Store> {
  const store = await openSqliteStore(path);
  stores.push(store);
  return store;
}

const close = async (store: Store) => {
  stores.splice(stores.indexOf(store), 1);
  await store.close();
};

/** One task with a comment, a task file, an artifact and a chat file. */
async function filled() {
  const at = place();
  mkdirSync(at.stateDir, { recursive: true });
  const store = await open(at.dbPath);
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const task = await store.createTask(org.id, { title: "keep me" });
  await store.comment(task.id, "a note");
  const file = addTaskFile(at.stateDir, task.id, "sheet.csv", Buffer.from("a,b\n"));
  mkdirSync(join(at.stateDir, "artifacts", task.id), { recursive: true });
  writeFileSync(join(at.stateDir, "artifacts", task.id, "r1-report.html"), "<p>done</p>");
  const chat = addChatFile(at.stateDir, org.id, MESSAGE, "shot.png", Buffer.from("png"));
  return { ...at, store, org, task, file, chat };
}

const backupsIn = (dir: string) => readdirSync(dir).map((n) => join(dir, n));

async function backedUp() {
  const from = await filled();
  const out = join(from.root, "out");
  const r = await from.sb(["backup", out]);
  expect(r.stderr).toBe("");
  const [backup] = backupsIn(out);
  return { ...from, out, backup: backup! };
}

describe("sb backup", () => {
  it("copies the ledger, artifacts, task files and chat files while the ledger is open and being written", async () => {
    const b = await filled();
    const out = join(b.root, "out");
    let writing = true;
    const writer = (async () => {
      while (writing) {
        await b.store.comment(b.task.id, "still running");
        await new Promise((r) => setImmediate(r));
      }
    })();
    const r = await b.sb(["backup", out]);
    writing = false;
    await writer;
    expect(r).toMatchObject({ code: 0, stderr: "" });
    const [backup] = backupsIn(out);
    expect(r.stdout).toContain(backup);
    expect(sqliteIntegrity(join(backup!, "board.db"))).toBe("ok");
    expect(readFileSync(join(backup!, "artifacts", b.task.id, "r1-report.html"), "utf8")).toBe("<p>done</p>");
    expect(readFileSync(join(backup!, "files", b.task.id, b.file.name), "utf8")).toBe("a,b\n");
    expect(existsSync(join(backup!, "chat-files", b.org.id, MESSAGE, b.chat.name))).toBe(true);
    // the owner's only, like the ledger
    expect(statSync(backup!).mode & 0o077).toBe(0);
  });

  it("goes to <state>/backups when no folder is named", async () => {
    const b = await filled();
    expect((await b.sb(["backup"])).code).toBe(0);
    expect(backupsIn(join(b.stateDir, "backups"))).toHaveLength(1);
  });

  it("makes no ledger where there is none", async () => {
    const at = place();
    const r = await at.sb(["backup", join(at.root, "out")]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("no ledger");
    expect(existsSync(at.dbPath)).toBe(false);
  });

  it("says what to do for a Postgres ledger instead", async () => {
    const at = place();
    const r = await at.sb(["backup"], { SWARM_BOARD_DATABASE_URL: "postgres://u:secret@db.example.com/board" });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("pg_dump");
    expect(r.stderr).not.toContain("secret");
  });

  it("sends a ledger on another machine to be backed up there", async () => {
    const at = place();
    const r = await at.sb(["backup"], { SWARM_BOARD_DB: "ssh://board-host" });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("on board-host");
  });

  it("is the person's, not an agent's", async () => {
    const b = await filled();
    for (const argv of [["backup"], ["restore", "x"]]) {
      const r = await b.sb(argv, { SWARM_BOARD_AGENT: "claude-code" });
      expect(r.stderr).toContain("human operation");
    }
  });
});

describe("sb restore", () => {
  it("gives another state folder the same tasks, events and files", async () => {
    const b = await backedUp();
    const events = await b.store.listEvents(b.task.id);
    const tasks = await b.store.listTasks(b.org.id);
    const to = place();
    const r = await to.sb(["restore", b.backup]);
    expect(r).toMatchObject({ code: 0, stderr: "" });

    const store = await open(to.dbPath);
    expect(await store.listTasks(b.org.id)).toEqual(tasks);
    expect(await store.listEvents(b.task.id)).toEqual(events);
    expect(listTaskFiles(to.stateDir, b.task.id).map((f) => f.title)).toEqual(["sheet.csv"]);
    expect(readTaskFile(to.stateDir, b.task.id, b.file.name)?.body.toString()).toBe("a,b\n");
    expect(readFileSync(join(to.stateDir, "artifacts", b.task.id, "r1-report.html"), "utf8")).toBe("<p>done</p>");
    expect(readChatFile(to.stateDir, b.org.id, MESSAGE, b.chat.name)?.body.toString()).toBe("png");
  });

  it("keeps what it replaces beside it", async () => {
    const b = await backedUp();
    await b.store.createTask(b.org.id, { title: "after the backup" });
    addTaskFile(b.stateDir, b.task.id, "later.txt", Buffer.from("later"));
    await close(b.store);
    expect((await b.sb(["restore", b.backup])).code).toBe(0);

    const store = await open(b.dbPath);
    expect((await store.listTasks(b.org.id)).map((t) => t.title)).toEqual(["keep me"]);
    expect(listTaskFiles(b.stateDir, b.task.id).map((f) => f.title)).toEqual(["sheet.csv"]);
    const kept = readdirSync(b.stateDir).find((n) => /^board\.db\.before-restore-[\dT-]+$/.test(n))!;
    const old = await open(join(b.stateDir, kept));
    expect((await old.listTasks(b.org.id)).map((t) => t.title).sort()).toEqual(["after the backup", "keep me"]);
    expect(readdirSync(b.stateDir).some((n) => n.startsWith("files.before-restore-"))).toBe(true);
  });

  async function expectRefused(b: Awaited<ReturnType<typeof backedUp>>, to: ReturnType<typeof place>, why: string) {
    const before = readdirSync(to.stateDir).filter((n) => !n.startsWith("board.db-")).sort();
    const r = await to.sb(["restore", b.backup]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(why);
    expect(readdirSync(to.stateDir).filter((n) => !n.startsWith("board.db-")).sort()).toEqual(before);
  }

  it("refuses while a server or runner of that state folder is alive, and says which", async () => {
    const b = await backedUp();
    const to = place();
    mkdirSync(to.stateDir, { recursive: true });
    unmarks.push(markResident(to.stateDir, "runner"));
    await expectRefused(b, to, `runner (pid ${process.pid})`);
    unmarks.pop()!();
    expect((await to.sb(["restore", b.backup])).code).toBe(0);
  });

  it("names the mark to delete, and clears ended processes' marks on the next start", async () => {
    const b = await backedUp();
    const to = place();
    const gone = spawn(process.execPath, ["-e", ""]);
    await new Promise((ok) => gone.on("exit", ok));
    mkdirSync(join(to.stateDir, "resident"), { recursive: true });
    writeFileSync(join(to.stateDir, "resident", `server.${gone.pid}`), "");
    unmarks.push(markResident(to.stateDir, "runner"));
    expect(readdirSync(join(to.stateDir, "resident"))).toEqual([`runner.${process.pid}`]);
    expect((await to.sb(["restore", b.backup])).stderr).toContain(join(to.stateDir, "resident", `runner.${process.pid}`));
  });

  it("counts no mark older than the program that has its pid now, and clears it on the next start", async () => {
    const b = await backedUp();
    const to = place();
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    unmarks.push(() => void other.kill());
    const mark = join(to.stateDir, "resident", `slack.${other.pid}`);
    mkdirSync(join(to.stateDir, "resident"), { recursive: true });
    writeFileSync(mark, "");
    expect((await to.sb(["restore", b.backup])).stderr).toContain(mark);
    const longAgo = new Date(Date.now() - 24 * 3600_000);
    utimesSync(mark, longAgo, longAgo);
    expect(await to.sb(["restore", b.backup])).toMatchObject({ code: 0, stderr: "" });
    writeFileSync(mark, "");
    utimesSync(mark, longAgo, longAgo);
    unmarks.push(markResident(to.stateDir, "runner"));
    expect(readdirSync(join(to.stateDir, "resident"))).toEqual([`runner.${process.pid}`]);
  });

  it("refuses when only one of the ledger and the state folder is moved: the other would be the everyday one", async () => {
    const b = await backedUp();
    const to = place();
    for (const unset of ["SWARM_BOARD_DB", "SWARM_BOARD_STATE_DIR"]) {
      const r = await to.sb(["restore", b.backup], { [unset]: "" });
      expect(r.stderr).toContain("set both");
    }
    expect(existsSync(to.stateDir)).toBe(false);
  });

  it("takes nothing from what an interrupted restore left", async () => {
    const b = await backedUp();
    const to = place();
    mkdirSync(join(to.stateDir, "files.restoring", "stale"), { recursive: true });
    expect((await to.sb(["restore", b.backup])).code).toBe(0);
    expect(existsSync(join(to.stateDir, "files", "stale"))).toBe(false);
  });

  it("puts everything back when it fails halfway", async () => {
    const b = await backedUp();
    await b.store.createTask(b.org.id, { title: "after the backup" });
    await close(b.store);
    const now = new Date("2026-01-01T00:00:00.000Z");
    // something in the way of keeping the files aside, after the ledger has been moved
    mkdirSync(join(b.stateDir, "files.before-restore-20260101-000000-000", "in-the-way"), { recursive: true });
    expect(() => restoreBackup(b.env, b.backup, now)).toThrow();
    const store = await open(b.dbPath);
    expect(await store.listTasks(b.org.id)).toHaveLength(2);
    expect(listTaskFiles(b.stateDir, b.task.id)).toHaveLength(1);
    expect(existsSync(join(b.stateDir, "artifacts", b.task.id))).toBe(true);
    expect(readdirSync(b.stateDir).filter((n) => n.endsWith(".restoring"))).toEqual([]);
  });

  it("ignores the mark of a process that has ended", async () => {
    const b = await backedUp();
    const to = place();
    mkdirSync(join(to.stateDir, "resident"), { recursive: true });
    const gone = spawn(process.execPath, ["-e", ""]);
    await new Promise((ok) => gone.on("exit", ok));
    writeFileSync(join(to.stateDir, "resident", `server.${gone.pid}`), "");
    expect((await to.sb(["restore", b.backup])).code).toBe(0);
  });

  it("refuses while any connection holds the ledger, marked or not", async () => {
    const b = await backedUp();
    await expectRefused(b, b, "is open");
    // it is untouched: the open connection still writes to it
    await b.store.createTask(b.org.id, { title: "still here" });
    expect(await b.store.listTasks(b.org.id)).toHaveLength(2);
  });

  it("refuses a folder that is not a backup, or whose ledger is broken", async () => {
    const b = await backedUp();
    const to = place();
    expect((await to.sb(["restore", join(b.root, "nowhere")])).stderr).toContain("not a backup");
    writeFileSync(join(b.backup, "board.db"), "garbage".repeat(100));
    expect((await to.sb(["restore", b.backup])).stderr).toContain("damaged");
    expect(existsSync(to.dbPath)).toBe(false);
  });

  it("replaces a ledger too damaged to open", async () => {
    const b = await backedUp();
    await close(b.store);
    writeFileSync(b.dbPath, "garbage".repeat(100));
    rmSync(`${b.dbPath}-wal`, { force: true });
    expect((await b.sb(["restore", b.backup])).code).toBe(0);
    expect(sqliteIntegrity(b.dbPath)).toBe("ok");
  });
});

describe("a board with a ledger per org", () => {
  const keys = async (env: Record<string, string>) => {
    const s = await openStoreFromEnv(env);
    try {
      return (await s.listOrgs()).map((o) => `${o.key} ${o.name}`);
    } finally {
      await s.close();
    }
  };

  async function split() {
    const b = await backedUp();
    await b.store.createOrg({ key: "FX", name: "Second" });
    await close(b.store);
    expect((await b.sb(["org", "split"])).stderr).toBe("");
    return b;
  }

  it("is copied whole, with its table, and comes back on another machine", async () => {
    const b = await split();
    const out = join(b.root, "after");
    expect((await b.sb(["backup", out])).stderr).toBe("");
    const [backup] = backupsIn(out);
    expect(readdirSync(join(backup!, "ledgers")).sort()).toEqual(["all.db", "ex.db", "fx.db"]);
    expect(existsSync(join(backup!, "board.db"))).toBe(false);
    const to = place();
    expect((await to.sb(["restore", backup!])).stderr).toBe("");
    expect(readFileSync(join(to.stateDir, "ledgers.json"))).toEqual(readFileSync(join(b.stateDir, "ledgers.json")));
    expect(await keys(to.env)).toEqual(["EX Example", "FX Second"]);
  });

  it("is not restored from a folder whose table names a ledger outside it", async () => {
    const b = await split();
    const out = join(b.root, "after");
    await b.sb(["backup", out]);
    const [backup] = backupsIn(out);
    const table = join(backup!, "ledgers.json");
    writeFileSync(table, readFileSync(table, "utf8").replace("ledgers/fx.db", "../../elsewhere.db"));
    const to = place();
    expect(await to.sb(["restore", backup!])).toMatchObject({ code: 1, stderr: expect.stringContaining("outside it") });
    expect(existsSync(join(to.stateDir, "ledgers.json"))).toBe(false);
  });

  it("is not restored when a ledger in it is a link", async () => {
    const b = await split();
    const out = join(b.root, "after");
    await b.sb(["backup", out]);
    const [backup] = backupsIn(out);
    const fx = join(backup!, "ledgers/fx.db");
    renameSync(fx, join(b.root, "elsewhere.db"));
    symlinkSync(join(b.root, "elsewhere.db"), fx);
    expect(await place().sb(["restore", backup!])).toMatchObject({ code: 1, stderr: expect.stringContaining("outside it") });
  });

  it("goes back to the shared ledger when a backup of before the split is restored", async () => {
    const b = await split();
    const r = await b.sb(["restore", b.backup]);
    expect(r).toMatchObject({ code: 0, stderr: "" });
    expect(readdirSync(b.stateDir)).not.toContain("ledgers.json");
    expect(readdirSync(join(b.stateDir, "ledgers")).filter((n) => n.endsWith(".db"))).toEqual([]);
    expect(await keys(b.env)).toEqual(["EX Example"]);
    const store = await open(b.dbPath);
    await store.createTask(b.org.id, { title: "takes writes again" });
    await close(store);
    expect((await b.sb(["org", "split"])).stderr).toBe("");
  });
});

describe("sb backup / restore (process)", () => {
  it("neither creates nor migrates a ledger on the way, and sees another process's connection", async () => {
    const b = await backedUp();
    const to = place();
    const env = { ...process.env, ...to.env, SWARM_BOARD_AGENT: "", SWARM_BOARD_DATABASE_URL: "" };
    await expect(run(process.execPath, [BIN, "backup"], { env })).rejects.toMatchObject({ stderr: expect.stringContaining("no ledger") });
    expect(existsSync(to.dbPath)).toBe(false);
    await run(process.execPath, [BIN, "restore", b.backup], { env });
    expect(sqliteIntegrity(to.dbPath)).toBe("ok");

    // this process holds the restored ledger; the `sb` process must notice
    await open(to.dbPath);
    await expect(run(process.execPath, [BIN, "restore", b.backup], { env })).rejects.toMatchObject({ stderr: expect.stringContaining("is open") });
  });
});
