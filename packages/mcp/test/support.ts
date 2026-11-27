// An MCP client wired in-memory to the swarm-board server over an in-memory SQLite store.
import { afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openSqliteStore, type Store } from "@swarm-board/core";
import { createServer } from "../src/index.ts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

export async function connect(env: Record<string, string> = {}) {
  const store = await openSqliteStore(":memory:");
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const server = createServer({ store, env, pollMs: 10 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  cleanups.push(async () => {
    await client.close();
    await store.close();
  });
  /** Call a tool; returns the parsed JSON result, or throws the tool's error text. */
  async function call(name: string, args: Record<string, unknown> = {}) {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ type: string; text: string }> };
    const text = r.content[0]?.text ?? "";
    if (r.isError) throw new Error(text);
    return JSON.parse(text);
  }
  return { store, org, client, call };
}

export const READY = {
  goal: "g",
  definition: { outcome: "a reply", acceptance: ["says yes"], deliverableForm: "slack reply" },
  attachments: [{ url: "https://example.com/thread", title: "the thread" }],
};
