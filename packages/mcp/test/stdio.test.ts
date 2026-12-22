// The real MCP process over stdio, against a temporary SQLite file.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { openSqliteStore } from "@swarm-board/core";
import { afterEach, expect, it } from "vitest";

const BIN = join(import.meta.dirname, "../src/bin.ts");
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

it.each([
  ["every org in one file", { orgs: { EX: "board.db", FX: "board.db" }, entry: "board.db" }],
  ["a file per org", { orgs: { EX: "ex.db", FX: "fx.db" }, entry: "all.db" }],
])("reads and writes each org in its own ledger through the table: %s", async (_, table) => {
  const dir = mkdtempSync(join(tmpdir(), "sb-mcp-table-"));
  dirs.push(dir);
  for (const [key, file] of Object.entries(table.orgs)) {
    const seed = await openSqliteStore(join(dir, file));
    const org = await seed.createOrg({ key, name: `Org ${key}` });
    await seed.createTask(org.id, { title: `seeded in ${key}` });
    await seed.close();
  }
  writeFileSync(join(dir, "ledgers.json"), JSON.stringify(table));

  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN], env: { PATH: process.env.PATH!, SWARM_BOARD_DB: join(dir, "board.db"), SWARM_BOARD_STATE_DIR: dir } }));
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> };
    return JSON.parse(r.content[0]!.text) as unknown;
  };
  try {
    expect(await call("tasks_list", { org: "FX" })).toMatchObject([{ identifier: "FX-1", title: "seeded in FX" }]);
    expect(await call("tasks_create", { org: "FX", title: "from MCP" })).toMatchObject({ identifier: "FX-2" });
    expect(await call("tasks_get", { task: "EX-1" })).toMatchObject({ title: "seeded in EX" });
  } finally {
    await client.close();
  }
  const titles = async (file: string, key: string) => {
    const s = await openSqliteStore(join(dir, file));
    const org = await s.getOrg(key);
    const tasks = org ? await s.listTasks(org.id) : [];
    await s.close();
    return tasks.map((t) => t.title).sort();
  };
  expect(await titles(table.orgs.FX, "FX")).toEqual(["from MCP", "seeded in FX"]);
  expect(await titles(table.orgs.EX, "EX")).toEqual(["seeded in EX"]);
});

it("serves tasks_list from the SWARM_BOARD_DB file over stdio", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-mcp-"));
  dirs.push(dir);
  const db = join(dir, "board.db");
  const seed = await openSqliteStore(db);
  const org = await seed.createOrg({ key: "EX", name: "Example" });
  await seed.createTask(org.id, { title: "seeded" });
  await seed.close();

  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN], env: { PATH: process.env.PATH!, SWARM_BOARD_DB: db } }));
  try {
    const r = (await client.callTool({ name: "tasks_list", arguments: {} })) as { content: Array<{ text: string }> };
    expect(JSON.parse(r.content[0]!.text)).toMatchObject([{ identifier: "EX-1", title: "seeded" }]);
  } finally {
    await client.close();
  }
});
