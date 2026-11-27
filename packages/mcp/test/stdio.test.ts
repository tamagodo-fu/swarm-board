// The real MCP process over stdio, against a temporary SQLite file.
import { mkdtempSync, rmSync } from "node:fs";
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
