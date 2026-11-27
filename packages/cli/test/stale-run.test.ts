// A session whose lease lapsed and was taken over may no longer act through `sb`.
import { describe, expect, it } from "vitest";
import { ATT, board, DEF } from "./support.ts";

const AGENT = "codex";

async function takenOver(env: Record<string, string>) {
  let now = Date.parse("2026-11-22T10:00:00.000Z");
  const vars: Record<string, string> = { SWARM_BOARD_AGENT: AGENT, ...env };
  const b = await board(vars, { now: () => new Date(now) });
  const t = await b.store.createTask(b.org.id, { title: "t", goal: "g", definition: DEF, attachments: ATT, state: "Todo" });
  const first = await b.store.claimTask(t.id, { agent: AGENT, herdrPane: "p1" });
  vars.SWARM_BOARD_RUN = first.run.id;
  now += 11 * 60_000;
  await b.store.expireLeases(b.org.id);
  const next = await b.store.claimTask(t.id, { agent: AGENT, herdrPane: "p2" });
  return { ...b, t, vars, next, advance: (ms: number) => (now += ms) };
}

describe("sb from a run that lost the lease", () => {
  it.each([
    ["submit", ["submit", "EX-1", "--body", "old draft"]],
    ["submit with a claim", ["submit", "EX-1", "--body", "old draft", "--file", "/nowhere"]],
    ["heartbeat", ["heartbeat", "EX-1"]],
    ["ask", ["ask", "EX-1", "still me?", "--timeout", "0"]],
    ["tasks redefine", ["tasks", "redefine", "EX-1", "--outcome", "mine"]],
  ])("%s is refused and the new run keeps the task", async (_, argv) => {
    const b = await takenOver({ HERDR_PANE_ID: "p1" });
    const before = (await b.store.getTask(b.t.id))!;
    const r = await b.sb(argv as string[]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/lease_not_held/);
    const after = (await b.store.getTask(b.t.id))!;
    expect(after.lease).toEqual(before.lease);
    expect(after).toMatchObject({ state: { name: "In Progress" }, definition: DEF, output: null, asks: [] });
  });

  it("goes through once the session claimed the task again from its own pane", async () => {
    const b = await takenOver({ HERDR_PANE_ID: "p1" });
    b.advance(11 * 60_000);
    expect((await b.sb(["claim", "EX-1"])).code).toBe(0);
    expect((await b.sb(["heartbeat", "EX-1"])).code).toBe(0);
    expect((await b.sb(["submit", "EX-1", "--body", "mine"])).code).toBe(0);
  });

  it("without herdr, claim says which run to carry from now on", async () => {
    const b = await takenOver({});
    b.advance(11 * 60_000);
    const claim = await b.sb(["claim", "EX-1"]);
    const run = (await b.store.getTask(b.t.id))!.lease!.runId;
    expect(claim.stdout).toContain(`SWARM_BOARD_RUN=${run}`);
    b.vars.SWARM_BOARD_RUN = run;
    expect((await b.sb(["submit", "EX-1", "--body", "mine"])).code).toBe(0);
  });
});

describe("sb ask while waiting", () => {
  it("keeps the lease, so a long wait does not cancel the question", async () => {
    let now = Date.parse("2026-11-22T10:00:00.000Z");
    const b = await board({ SWARM_BOARD_AGENT: AGENT }, { now: () => new Date(now) });
    const t = await b.store.createTask(b.org.id, { title: "t", goal: "g", definition: DEF, attachments: ATT, state: "Todo" });
    await b.store.claimTask(t.id, { agent: AGENT });
    const pending = b.sb(["ask", "EX-1", "Which owner?"]);
    const pause = () => new Promise((r) => setTimeout(r, 40));
    for (let i = 0; i < 4; i++) {
      now += 6 * 60_000;
      await pause();
      await b.store.expireLeases(b.org.id);
    }
    expect((await b.store.getTask(t.id))!.asks[0]!.status).toBe("open");
    await b.store.act(t.id, "go", { comment: "Sato" });
    expect((await pending).code).toBe(0);
  });
});
