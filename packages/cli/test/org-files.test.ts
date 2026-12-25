// `sb org split / export / import / remove` on boards of temporary folders: three orgs, one of them written out.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ALL_ORGS, openSqliteStore, orgFacts, type Store } from "@swarm-board/core";
import type { OrgExport, Split } from "../src/org-files.ts";
import { isOfOrg } from "../src/org-places.ts";
import { addChatFile, addTaskFile, listChatFiles, listTaskFiles, markResident, openStoreFromEnv, readLedgerTable, runCli } from "../src/index.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };
const KEYS = ["EX", "FX", "GX"];
// Made here, so that no scanner takes this file for a leak.
const SECRETS = { slack: `xox${"b"}-${"1".repeat(12)}-abc`, cookie: `xox${"d"}-${"a%2B".repeat(5)}`, gh: `gh${"o"}_${"A1".repeat(18)}`, claude: `sk-${"ant"}-${"x".repeat(30)}`, hook: `https://hooks.slack.com/${"services"}/T0000000/B0000000/${"y1".repeat(12)}` };
/** As they stand in a log: right after a line break, a colour, an escaped "=" — which JSON writes with letters. */
const LOGGED = `done\n${SECRETS.slack}\n\t${SECRETS.cookie}\r\n\u001b[32m${SECRETS.gh}\u001b[0m\n${SECRETS.claude}\n?t%3D${SECRETS.slack}\n${SECRETS.hook}`;

const dirs: string[] = [];
const stores: Store[] = [];
const unmarks: Array<() => void> = [];
afterEach(async () => {
  while (unmarks.length) unmarks.pop()!();
  while (stores.length) await stores.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function place() {
  const root = mkdtempSync(join(tmpdir(), "sb-org-"));
  dirs.push(root);
  const stateDir = join(root, "state");
  const env = { SWARM_BOARD_DB: join(stateDir, "board.db"), SWARM_BOARD_STATE_DIR: stateDir, SWARM_BOARD_ORGS_DIR: join(root, "orgs") };
  async function sb(argv: string[], extra: Record<string, string> = {}, ask?: (q: string) => Promise<string>) {
    let stdout = "";
    let stderr = "";
    const io = { store: undefined as unknown as Store, env: { ...env, ...extra }, stdout: (s: string) => (stdout += s), stderr: (s: string) => (stderr += s), readStdin: async () => "" };
    const code = await runCli(argv, ask ? { ...io, ask } : io);
    return { code, stdout, stderr };
  }
  const ok = async <T>(argv: string[]): Promise<T> => {
    const r = await sb([...argv, "--json"]);
    expect(r.stderr).toBe("");
    return JSON.parse(r.stdout) as T;
  };
  return { root, stateDir, env, sb, ok, dir: (n: string) => join(root, n) };
}

const opened = async (env: Record<string, string>) => {
  const s = await openStoreFromEnv(env);
  stores.push(s);
  return s;
};

/** Three orgs in one ledger, each with work, files, settings and secrets where they tend to end up. */
async function board() {
  const at = place();
  mkdirSync(at.stateDir, { recursive: true });
  const s = await opened(at.env);
  const files: Record<string, { taskId: string; orgId: string; messageId: string }> = {};
  for (const key of KEYS) {
    const org = await s.createOrg({ key, name: `Org ${key}` });
    const done = await s.createTask(org.id, { title: `${key} first`, project: "notes", definition: DEF, attachments: [{ url: "https://example.com/source", title: "source" }] });
    const todo = await s.createTask(org.id, { title: `${key} second`, project: "notes", state: "Todo", definition: DEF, parentId: done.id });
    await s.claimTask(todo.id, { agent: "codex" });
    await s.comment(done.id, `${key}-marker note with ${SECRETS.slack} and ${SECRETS.gh}: ${LOGGED}`);
    await s.addHandoff(org.id, { project: "notes", text: `${key}-marker rule` });
    await s.createInitiative(org.id, { name: `${key}-marker initiative` });
    const line = await s.addOrgMessage(org.id, { author: "you", body: `${key}-marker hello` });
    addTaskFile(at.stateDir, done.id, "sheet.csv", Buffer.from(`${key}-marker,b\n`));
    mkdirSync(join(at.stateDir, "artifacts", done.id), { recursive: true });
    writeFileSync(join(at.stateDir, "artifacts", done.id, "r1-report.html"), `<p>${key}-marker ${SECRETS.claude}</p>`);
    writeFileSync(join(at.stateDir, "artifacts", done.id, "log.jsonl"), `${JSON.stringify({ text: LOGGED })}\n${JSON.stringify({ line: JSON.stringify({ text: LOGGED }) })}\n`);
    addChatFile(at.stateDir, org.id, line.id, "shot.png", Buffer.from([0x89, 0x50, 0xff, 0x00, 0xfe]));
    for (const [folder, name] of [["intake", `${key}.gmail.json`], ["queue", `${key}.json`], ["shaping", `bundles-${key}.json`], ["chief-of-staff", `${key}.json`]] as const) {
      mkdirSync(join(at.stateDir, folder), { recursive: true });
      writeFileSync(join(at.stateDir, folder, name), JSON.stringify({ of: `${key}-marker`, cookie: SECRETS.cookie }));
    }
    const config = join(at.root, "orgs", key.toLowerCase());
    mkdirSync(join(config, "context"), { recursive: true });
    writeFileSync(join(config, "context", "about.md"), `${key}-marker`);
    writeFileSync(join(config, "context", ".env"), `TOKEN=${key}-marker`);
    symlinkSync(at.stateDir, join(config, "context", "link"));
    writeFileSync(join(config, "tools.json"), JSON.stringify({
      accounts: { github: `someone-${key.toLowerCase()}`, slackBot: "~/.config/board/slack.env" },
      runner: { agents: ["claude-code", "codex"], localTextModel: "some-model" },
      slackIntake: { enabled: true, userId: "U1" },
      intake: { sources: { gmail: {}, appleNotes: {}, drive: { enabled: false } } },
      browser: { profile: "signed-in" },
      mcpServers: { docs: { type: "http", url: "https://plain-words@mcp.example.com/plain-words?key=plain-words", args: ["--key", "plain-words"], headers: { Authorization: "Bearer plain-words", "X-Key": "${DOCS_KEY}" } } },
    }));
    files[key] = { taskId: done.id, orgId: org.id, messageId: line.id };
  }
  // What only this machine has.
  mkdirSync(join(at.stateDir, "agent-tokens"));
  writeFileSync(join(at.stateDir, "agent-tokens", "a.json"), SECRETS.gh);
  return { ...at, s, files };
}

/** Every file under `dir`: its path from there and its bytes. */
const filesIn = (dir: string, under = ""): Array<{ path: string; body: Buffer }> =>
  readdirSync(join(dir, under), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesIn(dir, join(under, e.name)) : [{ path: join(under, e.name), body: e.isFile() ? readFileSync(join(dir, under, e.name)) : Buffer.alloc(0) }]));
/** Changes the ledger of the exported folder `out`. */
function sql(out: string, statement: string) {
  const db = new DatabaseSync(join(out, "board.db"));
  db.exec(`PRAGMA foreign_keys = OFF; ${statement}`);
  db.close();
}
const holding = (dir: string, text: string) => filesIn(dir).filter((f) => f.path.includes(text) || f.body.includes(text)).map((f) => f.path);

/** The three orgs with a ledger each, and FX written out to `out`. */
async function exported() {
  const at = await board();
  await stores.pop()!.close();
  const split = await at.ok<Split>(["org", "split"]);
  const out = at.dir("fx-out");
  const manifest = await at.ok<OrgExport>(["org", "export", "FX", out]);
  return { ...at, split, out, manifest };
}

describe("sb org split", () => {
  it("gives each org a ledger of its own with everything as it was, keeps the record, and closes the shared one", async () => {
    const at = await board();
    const before = Object.fromEntries(KEYS.map((k) => [k, orgFacts(at.env.SWARM_BOARD_DB, k)]));
    const split = await at.ok<Split>(["org", "split"]);
    expect(split.orgs.filter((o) => o.key !== ALL_ORGS).map((o) => [o.key, o.after, o.differences])).toEqual(KEYS.map((k) => [k, before[k], []]));
    expect(JSON.parse(readFileSync(split.record, "utf8"))).toEqual(split);
    for (const key of KEYS) {
      const ledger = join(at.stateDir, "ledgers", `${key.toLowerCase()}.db`);
      expect(statSync(ledger).mode & 0o777).toBe(0o600);
      expect(KEYS.filter((k) => readFileSync(ledger).includes(`${k}-marker`))).toEqual([key]);
    }
    // The program that had the board open goes on, on the new ledgers.
    const made = await at.s.createTask(at.files.FX!.orgId, { title: "after the split" });
    expect(made.identifier).toBe("FX-3");
    expect(orgFacts(join(at.stateDir, "ledgers/fx.db"), "FX")!.lastTask).toBe(3);
    expect(orgFacts(at.env.SWARM_BOARD_DB, "FX")!.lastTask).toBe(2);
    expect(await at.sb(["org", "split"])).toMatchObject({ code: 1, stderr: expect.stringContaining("already there") });
  });

  it("fills in a column the shared ledger never got, as its migration was changed after it ran there", async () => {
    const at = await board();
    await stores.pop()!.close();
    const old = new DatabaseSync(at.env.SWARM_BOARD_DB);
    old.exec(`ALTER TABLE initiative_updates DROP COLUMN comment;
      INSERT INTO initiative_updates (id, org_id, initiative_key, health, body, state, author_kind, author_name, changes, created_at)
      SELECT 'u-' || org_id, org_id, key, 'on_track', 'going well', 'posted', 'human', 'you', '[]', created_at FROM initiatives`);
    old.close();
    const split = await at.ok<Split>(["org", "split"]);
    expect(split.orgs.flatMap((o) => o.differences)).toEqual([]);
    const fx = new DatabaseSync(join(at.stateDir, "ledgers/fx.db"));
    expect(fx.prepare("SELECT body, comment FROM initiative_updates").all()).toEqual([{ body: "going well", comment: null }]);
    fx.close();
  });

  it.each([
    ["column", "ALTER TABLE tasks ADD COLUMN mood TEXT", "tasks.mood"],
    ["table", "CREATE TABLE moods (org_id TEXT, mood TEXT)", "moods"],
  ])("leaves a ledger alone that has a %s a new one has not: it would be lost", async (_, change, named) => {
    const at = await board();
    await stores.pop()!.close();
    const old = new DatabaseSync(at.env.SWARM_BOARD_DB);
    old.exec(change);
    old.close();
    expect(await at.sb(["org", "split"])).toMatchObject({ code: 1, stderr: expect.stringContaining(named) });
    expect(readLedgerTable(at.env.SWARM_BOARD_DB)).toBeNull();
    expect(readdirSync(join(at.stateDir, "ledgers"))).toEqual([]);
  });

  it("refuses while the server or the runner is up, and where an agent runs", async () => {
    const at = await board();
    unmarks.push(markResident(at.stateDir, "server"));
    expect(await at.sb(["org", "split"])).toMatchObject({ code: 1, stderr: expect.stringContaining("stop these first") });
    expect(readLedgerTable(at.env.SWARM_BOARD_DB)).toBeNull();
    for (const argv of [["org", "split"], ["org", "export", "EX", at.dir("x")], ["org", "import", at.dir("x")], ["org", "remove", "EX", "--exported", at.dir("x"), "--yes"]]) {
      expect(await at.sb(argv, { SWARM_BOARD_AGENT: "codex" }), argv.join(" ")).toMatchObject({ code: 1, stderr: expect.stringContaining("human operation") });
    }
  });
});

describe("sb org export", () => {
  it("writes one org and nothing of another, without a secret", async () => {
    const { out, manifest } = await exported();
    for (const key of ["EX", "GX"]) expect(holding(out, `${key}-marker`), key).toEqual([]);
    expect(holding(out, "FX-marker").length).toBeGreaterThan(5);
    for (const [name, secret] of Object.entries(SECRETS)) expect(holding(out, secret), name).toEqual([]);
    expect(holding(out, "plain-words")).toEqual([]);
    expect(filesIn(out).map((f) => f.path).filter((p) => /\.env|link|agent-tokens|queue/.test(p))).toEqual([]);
    expect(readFileSync(join(out, "config/tools.json"), "utf8")).toMatch(/"https:\/\/mcp\.example\.com"[^]*\$\{DOCS_KEY\}/);
    expect(statSync(out).mode & 0o777).toBe(0o700);
    expect(manifest.warnings.join("\n")).toMatch(/\[secret removed\]/);
  });

  it("lists the sign-ins to make again, and warns about what only this Mac has", async () => {
    const { out, manifest } = await exported();
    const list = manifest.credentials.join("\n");
    for (const what of ["Claude Code", "Codex", "someone-fx", "Slack bot の token(今の置き場所: ~/.config/board/slack.env)", "claude.ai のコネクタ: Gmail、Slack", "signed-in", "MCP サーバー docs"]) expect(list).toContain(what);
    expect(list).not.toContain("Google Drive");
    for (const what of ["localTextModel", "appleNotes", "進行中のタスクが 1 件"]) expect(manifest.warnings.join("\n")).toContain(what);
    const readme = readFileSync(join(out, "README.md"), "utf8");
    for (const line of [...manifest.credentials, ...manifest.warnings]) expect(readme).toContain(line);
  });

  it("works on a shared ledger too, and never writes over a folder", async () => {
    const at = await board();
    const out = at.dir("ex-out");
    await at.ok(["org", "export", "EX", out]);
    expect(holding(out, "FX-marker")).toEqual([]);
    expect(await at.sb(["org", "export", "FX", out])).toMatchObject({ code: 1, stderr: expect.stringContaining("already there") });
    expect(await at.sb(["org", "export", "NO", at.dir("no")])).toMatchObject({ code: 1, stderr: expect.stringContaining("org NO") });
    expect(existsSync(at.dir("no"))).toBe(false);
  });
});

describe("sb org import", () => {
  it("leaves the folders the machine beside it exchanges files with, for an org that has no files yet", async () => {
    const from = place();
    mkdirSync(from.stateDir, { recursive: true });
    await (await opened(from.env)).createOrg({ key: "EX", name: "Example" });
    await from.ok(["org", "export", "EX", from.dir("out")]);
    const to = place();
    await to.ok(["org", "import", from.dir("out")]);
    expect(["artifacts", "files", "queue"].filter((d) => !existsSync(join(to.stateDir, d)))).toEqual([]);
  });

  it("brings the org up on another machine with the same counts, states, attachments and artifacts", async () => {
    const from = await exported();
    const to = place();
    await to.ok(["org", "import", from.out]);
    const there = orgFacts(join(to.stateDir, "ledgers/fx.db"), "FX")!;
    expect(there).toEqual(from.split.orgs.find((o) => o.key === "FX")!.after);
    expect(statSync(join(to.stateDir, "ledgers/fx.db")).mode & 0o777).toBe(0o600);
    expect(there.rows).toMatchObject({ tasks: 2, handoffs: 1, initiatives: 1 });

    const s = await opened(to.env);
    expect((await s.listOrgs()).map((o) => o.key)).toEqual(["FX"]);
    const { taskId, orgId, messageId } = from.files.FX!;
    expect((await s.getTask("FX-1"))!.attachments).toEqual([{ url: "https://example.com/source", title: "source" }]);
    const taskFiles = (dir: string) => listTaskFiles(dir, taskId).map(({ path, ...f }) => ({ ...f, body: readFileSync(path, "utf8") }));
    expect(taskFiles(to.stateDir)).toEqual(taskFiles(from.stateDir));
    expect(taskFiles(to.stateDir)).toHaveLength(1);
    expect(listChatFiles(to.stateDir, orgId, messageId).map((f) => [f.title, f.size])).toEqual([["shot.png", 5]]);
    expect(readFileSync(listChatFiles(to.stateDir, orgId, messageId)[0]!.path)).toEqual(Buffer.from([0x89, 0x50, 0xff, 0x00, 0xfe]));
    expect(readFileSync(join(to.stateDir, "artifacts", taskId, "r1-report.html"), "utf8")).toBe("<p>FX-marker [secret removed]</p>");
    expect(existsSync(join(to.stateDir, "intake/FX.gmail.json"))).toBe(true);
    expect(readFileSync(join(to.root, "orgs/fx/context/about.md"), "utf8")).toBe("FX-marker");
    expect((await s.createTask(orgId, { title: "goes on there" })).identifier).toBe("FX-3");
  });

  it("refuses an org the board has, a shared ledger, and a folder changed since it was written", async () => {
    const from = await exported();
    expect(await from.sb(["org", "import", from.out])).toMatchObject({ code: 1, stderr: expect.stringContaining("already on this board") });
    const shared = place();
    mkdirSync(shared.stateDir);
    await (await openSqliteStore(shared.env.SWARM_BOARD_DB)).close();
    expect(await shared.sb(["org", "import", from.out])).toMatchObject({ code: 1, stderr: expect.stringContaining("sb org split") });

    const manifest = JSON.parse(readFileSync(join(from.out, "org.json"), "utf8")) as OrgExport;
    writeFileSync(join(from.out, "org.json"), JSON.stringify({ ...manifest, facts: { ...manifest.facts, states: { ...manifest.facts.states, "FX-1": "Done" } } }));
    const to = place();
    expect(await to.sb(["org", "import", from.out])).toMatchObject({ code: 1, stderr: expect.stringContaining("FX-1: Done / Triage") });
    expect(readLedgerTable(to.env.SWARM_BOARD_DB)).toBeNull();
    expect(filesIn(to.root)).toEqual([]);
  });
});

describe("a folder that was changed on the way", () => {
  const changed = async (change: (out: string, m: OrgExport) => void) => {
    const from = await exported();
    change(from.out, JSON.parse(readFileSync(join(from.out, "org.json"), "utf8")) as OrgExport);
    const to = place();
    const r = await to.sb(["org", "import", from.out]);
    expect(filesIn(to.root)).toEqual([]);
    return r;
  };
  const rewrite = (out: string, m: OrgExport, facts: Partial<OrgExport["facts"]>) => writeFileSync(join(out, "org.json"), JSON.stringify({ ...m, facts: { ...m.facts, ...facts } }));

  it.each([
    ["a key that is a path", (out: string, m: OrgExport) => rewrite(out, m, { key: "../../X" }), "not an org"],
    ["an org id that is a path", (out: string, m: OrgExport) => rewrite(out, m, { orgId: "../../x" }), "not an org"],
    ["another org's id", (out: string, m: OrgExport) => rewrite(out, m, { orgId: "00000000-0000-4000-8000-000000000001" }), "is not of the org"],
    ["the guard's settings", (out: string) => writeFileSync(join(out, "state", "claude-settings.json"), "{}"), "not files of FX"],
    ["another org's file", (out: string) => writeFileSync(join(out, "state", "intake", "EX.gmail.json"), "{}"), "not files of FX"],
    ["a file of a task it does not have", (out: string) => (mkdirSync(join(out, "state/files/other")), writeFileSync(join(out, "state/files/other/a"), "")), "not files of FX"],
    ["a log beside the ledger", (out: string) => writeFileSync(join(out, "board.db-wal"), ""), "more than was written out"],
    ["a link", (out: string) => symlinkSync("/etc", join(out, "config", "etc")), "is a link"],
    ["a file that got lost", (out: string) => rmSync(join(out, "config", "context", "about.md")), "not whole"],
    ["another org in the ledger", (out: string) => sql(out, "INSERT INTO orgs (id, org_id, key, name, created_at) VALUES ('x', 'x', 'EX', 'Org EX', '2026-01-01')"), "also holds EX"],
    ["rows of an org that is not in it", (out: string) => sql(out, "UPDATE handoffs SET org_id = 'x'"), "also holds rows of no org (handoffs)"],
  ])("is refused, and nothing is read in: %s", async (_, change, why) => {
    expect(await changed(change)).toMatchObject({ code: 1, stderr: expect.stringContaining(why) });
  });
});

describe("two at once", () => {
  it("reads in two orgs side by side, and both are on the board", async () => {
    const from = await exported();
    const gx = from.dir("gx-out");
    await from.ok(["org", "export", "GX", gx]);
    const to = place();
    const both = await Promise.all([from.out, gx].map((dir) => to.sb(["org", "import", dir])));
    expect(both.map((r) => [r.code, r.stderr])).toEqual([[0, ""], [0, ""]]);
    expect(Object.keys(readLedgerTable(to.env.SWARM_BOARD_DB)!.orgs).sort()).toEqual(["FX", "GX"]);
  });

  it("waits while another process changes the table, and keeps what that one wrote", async () => {
    const from = await exported();
    const to = place();
    await to.ok(["org", "import", from.out]);
    const gx = from.dir("gx-out");
    await from.ok(["org", "export", "GX", gx]);
    const table = join(to.stateDir, "ledgers.json");
    writeFileSync(`${table}.lock`, "");
    const next = JSON.stringify({ orgs: { ...(JSON.parse(readFileSync(table, "utf8")) as { orgs: object }).orgs, HX: "ssh://board-host" } });
    const other = spawn("/bin/sh", ["-c", `sleep 0.7; printf '%s' '${next}' > '${table}'; rm '${table}.lock'`]);
    const done = new Promise((r) => other.on("exit", r));
    await to.ok(["org", "import", gx]);
    await done;
    expect(Object.keys(readLedgerTable(to.env.SWARM_BOARD_DB)!.orgs).sort()).toEqual(["FX", "GX", "HX"]);
    expect(existsSync(`${table}.lock`)).toBe(false);
  });

  it("reads the same org in once, and the one that is refused takes nothing away", async () => {
    const from = await exported();
    const to = place();
    const both = await Promise.all([from.out, from.out].map((dir) => to.sb(["org", "import", dir])));
    expect(both.map((r) => r.code).sort()).toEqual([0, 1]);
    const s = await opened(to.env);
    expect((await s.getTask("FX-1"))!.title).toBe("FX first");
    expect(listTaskFiles(to.stateDir, from.files.FX!.taskId)).toHaveLength(1);
  });
});

it("refuses an org whose task has the id of a task that is on the board: its files would go among that one's", async () => {
  const from = await exported();
  const ex = from.dir("ex-out");
  await from.ok(["org", "export", "EX", ex]);
  const to = place();
  await to.ok(["org", "import", ex]);
  const [mine, theirs] = [from.files.FX!.taskId, from.files.EX!.taskId];
  sql(from.out, `UPDATE tasks SET id = '${theirs.toUpperCase()}' WHERE id = '${mine}'`);
  for (const f of ["artifacts", "files"]) renameSync(join(from.out, "state", f, mine), join(from.out, "state", f, theirs.toUpperCase()));
  expect(await to.sb(["org", "import", from.out])).toMatchObject({ code: 1, stderr: expect.stringContaining("EX has a task with the id") });
  expect(holding(to.root, "FX-marker")).toEqual([]);
});

it("says which commands the settings it read in will run here", async () => {
  const from = await exported();
  const tools = join(from.out, "config/tools.json");
  writeFileSync(tools, JSON.stringify({ ...(JSON.parse(readFileSync(tools, "utf8")) as object), initiatives: { import: { command: "node pull-goals.mjs" } } }));
  const r = await place().sb(["org", "import", from.out]);
  expect(r).toMatchObject({ code: 0, stdout: expect.stringContaining("node pull-goals.mjs") });
});

it("the folders every org shares are not one org's, however the disk spells them", () => {
  const ids = { orgId: "o", tasks: [], runs: [] };
  expect(isOfOrg("chief-of-staff/CHAT/other.json", "CHAT", ids)).toBe(false);
  expect(isOfOrg("chief-of-staff/CHAT.json", "CHAT", ids)).toBe(true);
});

describe("sb org remove", () => {
  it("takes the org off this machine, and leaves the others as they are", async () => {
    const from = await exported();
    const removed = await from.ok<{ left: string[] }>(["org", "remove", "FX", "--exported", from.out, "--yes"]);
    expect(Object.keys(readLedgerTable(from.env.SWARM_BOARD_DB)!.orgs)).toEqual(["EX", "GX"]);
    // The shared ledger of before the split still has it, and the record its task numbers: said, not deleted.
    expect(removed.left).toEqual([from.env.SWARM_BOARD_DB, from.split.record]);
    rmSync(from.env.SWARM_BOARD_DB);
    rmSync(from.split.record);
    expect([...holding(from.stateDir, "FX-marker"), ...holding(join(from.root, "orgs"), "FX-marker")]).toEqual([]);
    const s = await opened(from.env);
    expect((await s.listOrgs()).map((o) => o.key)).toEqual(["EX", "GX"]);
    expect(listTaskFiles(from.stateDir, from.files.EX!.taskId)).toHaveLength(1);
    expect(orgFacts(join(from.stateDir, "ledgers/ex.db"), "EX")).toEqual(from.split.orgs.find((o) => o.key === "EX")!.after);
  });

  it("refuses without an export of the org as it is now, while the board is up, and without the person's word", async () => {
    const from = await exported();
    const remove = ["org", "remove", "FX", "--exported", from.out];
    expect(await from.sb(remove)).toMatchObject({ code: 1, stderr: expect.stringContaining("--yes") });
    expect(await from.sb(remove, {}, async () => "no")).toMatchObject({ code: 1, stderr: expect.stringContaining("nothing was deleted") });
    expect(await from.sb(["org", "remove", "EX", "--exported", from.out, "--yes"])).toMatchObject({ code: 1, stderr: expect.stringContaining("holds FX, not EX") });
    const unmark = markResident(from.stateDir, "runner");
    expect(await from.sb([...remove, "--yes"])).toMatchObject({ code: 1, stderr: expect.stringContaining("stop these first") });
    unmark();
    const s = await opened(from.env);
    await s.comment(from.files.FX!.taskId, "one more");
    expect(await from.sb([...remove, "--yes"])).toMatchObject({ code: 1, stderr: expect.stringContaining("export it again") });
    expect(existsSync(join(from.stateDir, "ledgers/fx.db"))).toBe(true);
  });

  it.each([
    ["the files of its tasks are not in the folder", (at) => rmSync(join(at.out, "state"), { recursive: true })],
    ["what was handed to the Chief of Staff is not in it", (at) => rmSync(join(at.out, "chat-files"), { recursive: true })],
    ["its settings are not in it", (at) => rmSync(join(at.out, "config"), { recursive: true })],
    ["its ledger there has lost its events", (at) => sql(at.out, "DELETE FROM events")],
    ["a file there is cut short", (at) => writeFileSync(join(at.out, "config/context/about.md"), "FX-")],
    ["an output came after it was written", (at) => writeFileSync(join(at.stateDir, "artifacts", at.files.FX!.taskId, "r2.html"), "new")],
    ["a setting changed after it was written", (at) => writeFileSync(join(at.root, "orgs/fx/context/about.md"), "FX-marker, and more")],
  ] satisfies Array<[string, (at: Awaited<ReturnType<typeof exported>>) => void]>)("refuses, and deletes nothing, when %s", async (_name, change) => {
    const from = await exported();
    change(from);
    const here = () => [from.stateDir, `${from.stateDir}-chat-files`, join(from.root, "orgs")].map((d) => filesIn(d).map((f) => f.path).filter((p) => !/-(wal|shm)$/.test(p)));
    const before = here();
    expect(await from.sb(["org", "remove", "FX", "--exported", from.out, "--yes"])).toMatchObject({ code: 1, stderr: expect.stringContaining("nothing was deleted") });
    expect(here()).toEqual(before);
  });

  it("refuses while a program has the ledger or the conversation open: what it writes would be lost without a word", async () => {
    const from = await exported();
    const s = await opened(from.env);
    for (const org of ["FX", ALL_ORGS]) {
      await s.getOrg(org);
      expect(await from.sb(["org", "remove", "FX", "--exported", from.out, "--yes"]), org).toMatchObject({ code: 1, stderr: expect.stringMatching(org === "FX" ? /fx\.db is open/ : /all\.db is open/) });
      await s.close();
    }
    await from.ok(["org", "remove", "FX", "--exported", from.out, "--yes"]);
  });

  it("refuses where the org shares its file with others: they would go with it", async () => {
    const at = await board();
    await stores.pop()!.close();
    const out = at.dir("fx-out");
    await at.ok(["org", "export", "FX", out]);
    writeFileSync(join(at.stateDir, "ledgers.json"), JSON.stringify({ orgs: { EX: "board.db", FX: "board.db", GX: "board.db" }, entry: "board.db" }));
    expect(await at.sb(["org", "remove", "FX", "--exported", out, "--yes"])).toMatchObject({ code: 1, stderr: expect.stringContaining("also holds ALL, EX, GX") });
    expect((await (await opened(at.env)).getTask("EX-1"))!.title).toBe("EX first");
  });

  it("names every file beside the board that may still hold the org", async () => {
    const from = await exported();
    const db = join(from.stateDir, "mine.db");
    renameSync(from.env.SWARM_BOARD_DB, db);
    const kept = ["mine.db.bak-before-007-x", "ledgers/fx.db.before-restore-x", "ledgers/fx.db.bak-before-010-x", "files.before-restore-x"].map((n) => join(from.stateDir, n));
    for (const p of [...kept, join(from.stateDir, "ledgers/ex.db.before-restore-x")]) writeFileSync(p, "");
    const r = await from.sb(["org", "remove", "FX", "--exported", from.out, "--yes", "--json"], { SWARM_BOARD_DB: db });
    expect((JSON.parse(r.stdout) as { left: string[] }).left.sort()).toEqual([db, ...kept, from.split.record].sort());
  });

  it("where the table sends the org to another machine, deletes only what that machine now has", async () => {
    const from = await exported();
    const path = join(from.stateDir, "ledgers.json");
    writeFileSync(path, readFileSync(path, "utf8").replace("ledgers/fx.db", "ssh://board-host"));
    renameSync(join(from.out, "state"), from.dir("lost"));
    expect(await from.sb(["org", "remove", "FX", "--exported", from.out, "--yes"])).toMatchObject({ code: 1, stderr: expect.stringContaining("not whole") });
    renameSync(from.dir("lost"), join(from.out, "state"));
    await from.ok(["org", "remove", "FX", "--exported", from.out, "--yes"]);
    expect(existsSync(join(from.stateDir, "ledgers/fx.db"))).toBe(false);
    expect(existsSync(join(from.stateDir, "intake/FX.gmail.json"))).toBe(false);
    expect(readLedgerTable(from.env.SWARM_BOARD_DB)!.orgs.FX).toBe("ssh://board-host");
    expect(listTaskFiles(from.stateDir, from.files.FX!.taskId)).toHaveLength(1);
    expect(existsSync(join(from.root, "orgs/fx/tools.json"))).toBe(true);
  });
});

describe("the conversation over all orgs", () => {
  /** Turns about FX, about EX and FX, about EX, and one that names no org. */
  async function talked() {
    const from = await exported();
    const s = await opened(from.env);
    const all = (await s.getOrg(ALL_ORGS))!;
    const say = async (body: string, orgs: string[]) => {
      const line = await s.addOrgMessage(all.id, { author: "you", body: `ask ${body}` });
      addChatFile(from.stateDir, all.id, line.id, "a.txt", Buffer.from(body));
      await s.addOrgMessage(all.id, { author: "chief-of-staff", body: `answer ${body}`, orgs });
    };
    await say("only-fx", ["FX"]);
    await say("ex-and-fx", ["EX", "FX"]);
    await say("only-ex", ["EX"]);
    await say("no-org", []);
    await stores.pop()!.close();
    return { ...from, all };
  }

  it("goes with the orgs that are named, turn by turn", async () => {
    const from = await talked();
    const out = from.dir("all-out");
    const m = await from.ok<OrgExport>(["org", "export", "ALL", out, "--only", "FX", "--only", "GX"]);
    expect(m.warnings.join("\n")).toContain("2 行を入れた");
    for (const gone of ["ex-and-fx", "only-ex", "no-org"]) expect(holding(out, gone), gone).toEqual([]);
    const to = place();
    await to.ok(["org", "import", from.out]);
    await to.ok(["org", "import", out]);
    const s = await opened(to.env);
    expect((await s.listOrgMessages(from.all.id)).map((l) => l.body)).toEqual(["ask only-fx", "answer only-fx"]);
    expect(filesIn(join(`${to.stateDir}-chat-files`, from.all.id)).filter((f) => f.path.endsWith("a.txt")).map((f) => f.body.toString())).toEqual(["only-fx"]);
  });

  it("is not removed for a folder that holds only the turns about some orgs", async () => {
    const from = await talked();
    const out = from.dir("all-out");
    await from.ok(["org", "export", "ALL", out, "--only", "FX"]);
    expect(await from.sb(["org", "remove", "ALL", "--exported", out, "--yes"])).toMatchObject({ code: 1, stderr: expect.stringContaining("only the turns about FX") });
    expect(holding(join(from.stateDir, "ledgers"), "only-ex")).toEqual([join("all.db")]);
  });

  it("loses the turns about an org that is removed, and says how many name none", async () => {
    const from = await talked();
    const r = await from.sb(["org", "remove", "FX", "--exported", from.out, "--yes"]);
    expect(r.stdout).toContain("2 lines of the conversation over all orgs name no org");
    const s = await opened(from.env);
    expect((await s.listOrgMessages(from.all.id)).map((l) => l.body)).toEqual(["ask only-ex", "answer only-ex", "ask no-org", "answer no-org"]);
    expect(holding(join(from.stateDir, "ledgers"), "only-fx")).toEqual([]);
    expect(holding(`${from.stateDir}-chat-files`, "ex-and-fx")).toEqual([]);
  });
});
