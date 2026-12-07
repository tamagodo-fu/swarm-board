// A store used from another machine: every call goes as one line to `serveStore` on the ledger's machine.
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { connectStore, LEDGER_SCHEMA, openSqliteStore, serveStore, SwarmBoardError, type Store } from "../src/index.ts";
import { ATT } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };
const open: Store[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});

/** A link to an in-process server; `links` counts how often the client opened one. */
async function pair(opts: { schema?: string; preamble?: string; silent?: boolean } = {}) {
  const ledger = await openSqliteStore(":memory:");
  open.push(ledger);
  const counts = { links: 0 };
  const cut: Array<() => void> = [];
  const client = connectStore(
    () => {
      counts.links++;
      const up = new PassThrough();
      const down = new PassThrough();
      if (opts.preamble) down.write(opts.preamble);
      if (!opts.silent) void serveStore(ledger, up, down, { schema: opts.schema });
      const end = () => {
        up.end();
        down.end();
      };
      cut.push(end);
      return { readable: down, writable: up, end };
    },
    { timeoutMs: 300, where: "test" },
  );
  open.push(client);
  return { ledger, client, counts, cut: () => cut.at(-1)!() };
}

describe("a store over a line link", () => {
  it("does what the ledger does, with its clock and its rules", async () => {
    const { ledger, client } = await pair();
    const org = await client.createOrg({ key: "EX", name: "Example" });
    const t = await client.createTask(org.id, { title: "x", definition: DEF, attachments: ATT, project: "example-hub", state: "Todo" });
    const claim = await client.claimTask(t.id, { agent: "claude-code" });
    expect(claim.task.state.name).toBe("In Progress");
    expect((await ledger.getTask(t.id))?.lease?.runId).toBe(claim.run.id);
    expect(await client.getOrg("NOPE")).toBeNull();
  });

  it("keeps an argument left out as left out (a default still applies)", async () => {
    const { client } = await pair();
    const org = await client.createOrg({ key: "EX", name: "Example" });
    const t = await client.createTask(org.id, { title: "x", definition: DEF, attachments: ATT, project: "example-hub", state: "Todo" });
    const claim = await client.claimTask(t.id, { agent: "claude-code" });
    await expect(client.renewLease(t.id, "claude-code", undefined, { runId: claim.run.id })).resolves.toBeDefined();
  });

  it("gives the ledger's refusals back as the same errors", async () => {
    const { client } = await pair();
    const org = await client.createOrg({ key: "EX", name: "Example" });
    const t = await client.createTask(org.id, { title: "x", definition: DEF, attachments: ATT, project: "example-hub", state: "Todo" });
    await client.claimTask(t.id, { agent: "claude-code" });
    const err = await client.claimTask(t.id, { agent: "codex" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SwarmBoardError);
    expect(err).toMatchObject({ code: "lease_held" });
  });

  it("is not a promise itself, and opens no link until it is used", async () => {
    const { client, counts } = await pair();
    expect(await Promise.resolve(client)).toBe(client);
    expect(counts.links).toBe(0);
    await client.listOrgs();
    await client.listOrgs();
    expect(counts.links).toBe(1);
  });

  it("skips what a login shell prints before the ledger answers", async () => {
    const { client } = await pair({ preamble: "Welcome\n\n" });
    expect(await client.listOrgs()).toEqual([]);
  });

  it("refuses a ledger of another version, so that it never runs one version's rules on the other's tables", async () => {
    const { client } = await pair({ schema: "000_older.sql" });
    await expect(client.listOrgs()).rejects.toThrow(/000_older\.sql/);
    expect(LEDGER_SCHEMA).toMatch(/\.sql$/);
  });

  it("fails the calls waiting on a link that went away", async () => {
    const { client, cut } = await pair({ silent: true });
    const waiting = client.listOrgs();
    cut();
    await expect(waiting).rejects.toThrow(/ledger at test/);
  });

  it("opens a new link for the next call after one went away", async () => {
    const { client, counts, cut } = await pair();
    await client.listOrgs();
    cut();
    await new Promise((r) => setImmediate(r));
    expect(await client.listOrgs()).toEqual([]);
    expect(counts.links).toBe(2);
  });

  it("gives up on a ledger that does not answer, and does not call again on its own", async () => {
    const { client, counts } = await pair({ silent: true });
    await expect(client.listOrgs()).rejects.toThrow(/did not answer/);
    expect(counts.links).toBe(1);
  });

  it("takes a stray line from the other side as a broken link, without bringing this process down", async () => {
    const hello = JSON.stringify({ ledger: "swarm-board-ledger", schema: LEDGER_SCHEMA });
    const { client } = await pair({ silent: true, preamble: `null\n${hello}\nWarning: not an answer\n` });
    await expect(client.listOrgs()).rejects.toThrow(/ledger at test.*not an answer/);
  });

  it("answers a request line it cannot read, or a call that is not the store's, with an error and goes on", async () => {
    const ledger = await openSqliteStore(":memory:");
    open.push(ledger);
    const up = new PassThrough();
    const down = new PassThrough();
    const served = serveStore(ledger, up, down);
    up.write("not json\n");
    up.write(JSON.stringify({ id: 1, method: "toString", args: [] }) + "\n");
    up.write(JSON.stringify({ id: 2, method: "listOrgs", args: [] }) + "\n");
    up.end();
    await served;
    const lines = down.read().toString().trim().split("\n").map((l: string) => JSON.parse(l));
    expect(lines.slice(1)).toEqual([
      { id: null, error: { code: "validation", message: expect.any(String) } },
      { id: 1, error: { code: "validation", message: "no store call toString" } },
      { id: 2, result: [] },
    ]);
  });
});
