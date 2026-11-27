import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeStartQueue } from "@swarm-board/cli";
import { DEF, SRC, makeApp } from "./support.ts";

const stateDir = mkdtempSync(join(tmpdir(), "sb-server-state-"));
let t: Awaited<ReturnType<typeof makeApp>>;
afterEach(() => t.cleanup());

async function todo(title: string) {
  const org = (await t.store.getOrg("EX")) ?? (await t.store.createOrg({ key: "EX", name: "Example" }));
  return t.store.createTask(org.id, { title, attachments: SRC, definition: DEF, state: "Todo" });
}

const later = () => new Date(Date.now() + 60_000).toISOString();

describe("start status: has the task started, or where does it wait", () => {
  it("serves the runner's line per task: started (with the tab) or waiting N-th (and why)", async () => {
    t = await makeApp({ stateDir });
    const a = await todo("A");
    const b = await todo("B");
    await t.store.claimTask(a.id, { agent: "claude-code" });
    writeStartQueue(stateDir, {
      org: "EX",
      at: later(),
      maxConcurrent: 1,
      running: [{ taskId: a.id, identifier: a.identifier, agent: "claude-code", tab: "w9:t1", workspace: "w9" }],
      waiting: [{ taskId: b.id, identifier: b.identifier, position: 1, reason: "capacity" }],
    });

    const res = await t.call("GET", "/api/orgs/EX/starts");

    expect(res.status).toBe(200);
    expect(res.body[a.id]).toMatchObject({ status: { kind: "started", tab: "w9:t1" }, line: "起動しました(herdr の tab w9:t1 · claude-code)" });
    expect(res.body[b.id]).toMatchObject({ status: { kind: "waiting", position: 1 }, line: `起動待ち: 1 番目(同時 1 本が動作中: ${a.identifier})` });
    expect((await t.call("GET", `/api/tasks/${b.id}`)).body.start.line).toBe(`起動待ち: 1 番目(同時 1 本が動作中: ${a.identifier})`);
  });

  it("says the runner has not looked yet when there is no line file", async () => {
    t = await makeApp({ stateDir: mkdtempSync(join(tmpdir(), "sb-server-empty-")) });
    const a = await todo("A");

    expect((await t.call("GET", "/api/orgs/EX/starts")).body[a.id].status).toEqual({ kind: "pending" });
  });
});

describe("今すぐ進める", () => {
  it("puts 「今すぐ」 and Urgent on a waiting task, as the human, with a line in its history", async () => {
    t = await makeApp({ stateDir });
    const a = await todo("A");

    const res = await t.call("POST", `/api/tasks/${a.id}/now`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ priority: 1, labels: ["今すぐ"] });
    const events = (await t.call("GET", `/api/tasks/${a.id}`)).body.events as Array<{ type: string; body: string; actor: { kind: string } }>;
    expect(events.find((e) => e.type === "comment" && e.body.includes("今すぐ進める"))?.actor.kind).toBe("human");
  });

  it("refuses a task that is not waiting to start", async () => {
    t = await makeApp({ stateDir });
    const org = await t.store.createOrg({ key: "EX", name: "Example" });
    const triage = await t.store.createTask(org.id, { title: "T", attachments: SRC });

    expect((await t.call("POST", `/api/tasks/${triage.id}/now`)).status).toBe(409);
  });
});

describe("live: the runner's line", () => {
  it("pushes a change when the runner rewrites the line file (no ledger change)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-server-live-"));
    t = await makeApp({ stateDir: dir, pollMs: 50 });
    await t.store.createOrg({ key: "EX", name: "Example" });
    const res = await t.app.request("/api/orgs/EX/stream");
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    const readUntil = async (needle: string) => {
      let acc = "";
      while (!acc.includes(needle)) acc += dec.decode((await reader.read()).value);
      return acc;
    };
    await readUntil("event: ready");

    writeStartQueue(dir, { org: "EX", at: later(), maxConcurrent: 4, running: [], waiting: [] });

    expect(await readUntil("event: change")).toContain("event: change");
    await reader.cancel();
  });
});
