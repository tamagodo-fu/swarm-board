// The port a confined pane's `sb` talks to: one run's token, only that run's own task, nothing of the person's.
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openSqliteStore, type Store, type Task } from "@swarm-board/core";
import { issueAgentToken, rememberTab, tabOfRun } from "@swarm-board/runner";
import { afterEach, describe, expect, it } from "vitest";
import { startAgentServer } from "../src/index.ts";
import { DEF, SRC } from "./support.ts";

const CLIENT = fileURLToPath(new URL("../../runner/src/pane-sb.mjs", import.meta.url));
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

async function world() {
  const stateDir = mkdtempSync(join(tmpdir(), "sb-agent-"));
  const store: Store = await openSqliteStore(join(stateDir, "board.db"));
  const org = await store.createOrg({ key: "EX", name: "Example" });
  const server = await startAgentServer({ store, stateDir, port: 0 });
  cleanups.push(async () => {
    await server.close();
    await store.close();
  });
  const running = async (title = "返信する") => {
    const t = await store.createTask(org.id, { title, definition: DEF, attachments: SRC, state: "Todo" });
    const claim = await store.claimTask(t.id, { agent: "claude-code" });
    const token = issueAgentToken(stateDir, { taskId: t.id, runId: claim.run.id, agent: "claude-code" });
    return { task: claim.task, runId: claim.run.id, token };
  };
  const get = async (id: string): Promise<Task> => (await store.getTask(id))!;
  /** The pane's `sb`, with only what the runner gives the pane. */
  const sb = (token: string, args: string[], stdin = "") =>
    new Promise<{ code: number; out: string; err: string }>((resolve) => {
      const child = execFile(
        process.execPath,
        [CLIENT, ...args],
        { env: { SWARM_BOARD_AGENT_URL: server.url, SWARM_BOARD_AGENT_TOKEN: token, SWARM_BOARD_ASK_POLL_MS: "20" } },
        (error, out, err) => resolve({ code: error ? Number(error.code) : 0, out, err }),
      );
      child.stdin!.end(stdin);
    });
  return { stateDir, store, org, server, running, get, sb };
}

describe("agent port: what a run's token can do", () => {
  it("reads its task, keeps its lease, comments, and hands the output in under its own run", async () => {
    const w = await world();
    const { task, token } = await w.running();

    const read = await w.sb(token, ["tasks", "get", task.identifier, "--json"]);
    expect(JSON.parse(read.out)).toMatchObject({ identifier: task.identifier, title: "返信する" });
    expect((await w.sb(token, ["heartbeat", task.identifier])).code).toBe(0);
    expect((await w.sb(token, ["claim", task.identifier])).code).toBe(0);
    expect((await w.sb(token, ["comment", task.identifier, "--body", "下書きの途中"])).code).toBe(0);
    const submitted = await w.sb(token, ["submit", task.identifier, "--body", "-", "--to", "メール", "--premise", "p", "--note", "n", "--artifact", "https://example.com/a"], "返信の下書き");
    expect(submitted.err).toBe("");

    const after = await w.get(task.id);
    expect(after.state.name).toBe("In Review");
    expect(after.output).toMatchObject({ body: "返信の下書き", to: "メール", artifacts: [{ url: "https://example.com/a" }] });
    const events = await w.store.listEvents(task.id);
    expect(events.find((e) => e.body === "下書きの途中")!.actor).toMatchObject({ kind: "agent", name: "claude-code" });
  });

  it("asks the person and waits for the answer", async () => {
    const w = await world();
    const { task, token } = await w.running();

    const waiting = w.sb(token, ["ask", task.identifier, "どちらにする?", "--option", "A", "--option", "B"]);
    while (!(await w.store.listOpenAsks(w.org.id)).length) await new Promise((r) => setTimeout(r, 20));
    await w.store.act(task.id, "go", { option: 1 });

    expect(await waiting).toMatchObject({ code: 0, out: "B\n" });
  });

  it("gives up waiting with exit 124 and leaves the question open", async () => {
    const w = await world();
    const { task, token } = await w.running();

    const r = await w.sb(token, ["ask", task.identifier, "どちら?", "--timeout", "0"]);

    expect(r.code).toBe(124);
    expect(await w.store.listOpenAsks(w.org.id)).toHaveLength(1);
  });

  it("reaches no other task", async () => {
    const w = await world();
    const mine = await w.running();
    const other = await w.running("ほかの人の件");
    const id = other.task.identifier;

    for (const args of [["tasks", "get", id], ["heartbeat", id], ["claim", id], ["comment", id, "--body", "x"], ["submit", id, "--body", "x"], ["ask", id, "q"]]) {
      expect(await w.sb(mine.token, args), args.join(" ")).toMatchObject({ code: 1, out: "" });
    }

    expect((await w.get(other.task.id)).state.name).toBe("In Progress");
    expect(await w.store.listOpenAsks(w.org.id)).toEqual([]);
  });

  it("has none of the person's operations, none of the other commands and none of the screen's API", async () => {
    const w = await world();
    const { task, token } = await w.running();

    for (const args of [["tasks", "go", task.identifier], ["tasks", "move", task.identifier, "Done"], ["tasks", "list"], ["rules", "search", "x"]]) {
      expect((await w.sb(token, args)).code, args.join(" ")).toBe(1);
    }
    for (const [method, path] of [["POST", `/api/tasks/${task.id}/act`], ["GET", "/api/orgs"], ["POST", `/agent/act`], ["GET", "/"]]) {
      const res = await fetch(`${w.server.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: method === "POST" ? '{"action":"go"}' : undefined });
      expect(res.status, path).toBe(404);
    }
    expect((await w.get(task.id)).state.name).toBe("In Progress");
  });

  it("hands in no file or commit claim: the server reads no file and runs no git for an agent", async () => {
    const w = await world();
    const { task, token } = await w.running();
    const secret = join(w.stateDir, "secret.txt");
    writeFileSync(secret, "TOPSECRET");

    for (const extra of [["--artifact", secret], ["--commit", "HEAD"], ["--file", secret]]) {
      expect((await w.sb(token, ["submit", task.identifier, "--body", "x", ...extra])).code, extra[0]).toBe(1);
    }
    // the same, sent past the client
    for (const body of [{ body: "x", artifacts: [secret] }, { body: "x", artifacts: ["file:///etc/hosts"] }]) {
      const res = await fetch(`${w.server.url}/agent/submit`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ task: task.identifier, ...body }) });
      expect(res.status).toBe(400);
    }
    expect((await w.get(task.id)).state.name).toBe("In Progress");
    expect(readdirSync(w.stateDir)).not.toContain("artifacts");
  });

  it("refuses a request without the token of a run", async () => {
    const w = await world();
    const { task } = await w.running();

    for (const token of ["", "guess", "../board.db"]) {
      const r = await w.sb(token, ["tasks", "get", task.identifier]);
      expect(r.code, token).toBe(1);
      expect(r.out).toBe("");
    }
    const kept = readdirSync(join(w.stateDir, "agent-tokens")).map((f) => f + readFileSync(join(w.stateDir, "agent-tokens", f), "utf8"));
    expect(kept.join("")).not.toContain((await w.running()).token);
  });

  it("stops working for a run once another run has the task", async () => {
    const w = await world();
    const { task, token } = await w.running();
    await w.store.releaseLease(task.id, "claude-code", "stopped");
    await w.store.claimTask(task.id, { agent: "claude-code" });

    for (const args of [["tasks", "get", task.identifier], ["heartbeat", task.identifier], ["claim", task.identifier], ["comment", task.identifier, "--body", "x"], ["submit", task.identifier, "--body", "x"]]) {
      expect((await w.sb(token, args)).code, args.join(" ")).toBe(1);
    }
  });

  it("claims its task again only when its lease lapsed, not after it gave the task back", async () => {
    const w = await world();
    const given = await w.running();
    await w.store.releaseLease(given.task.id, "claude-code", "stopped");
    expect((await w.sb(given.token, ["claim", given.task.identifier])).code).toBe(1);

    const lapsed = await w.running();
    await w.store.renewLease(lapsed.task.id, "claude-code", -1000);
    await w.store.expireLeases(w.org.id);

    expect(await w.sb(lapsed.token, ["claim", lapsed.task.identifier])).toMatchObject({ err: "", code: 0 });
    expect((await w.sb(lapsed.token, ["submit", lapsed.task.identifier, "--body", "done"])).code).toBe(0);
  });

  it("takes a lease that has run out but was not yet taken away back into the same run", async () => {
    const w = await world();
    const { task, token, runId } = await w.running();
    await w.store.renewLease(task.id, "claude-code", -1000);

    expect(await w.sb(token, ["claim", task.identifier])).toMatchObject({ err: "", code: 0 });

    expect((await w.get(task.id)).lease?.runId).toBe(runId);
    expect((await w.sb(token, ["comment", task.identifier, "--body", "x"])).code).toBe(0);
  });

  it("keeps the pane with the new run when a lapsed task is claimed again", async () => {
    const w = await world();
    const { task, token, runId } = await w.running();
    await w.store.updateRun(runId, { herdrWorkspace: "w1", herdrPane: "w1:p2", sessionId: "s1" });
    rememberTab(w.stateDir, { tab: "w1:t2", taskId: task.id, runId });
    await w.store.renewLease(task.id, "claude-code", -1000);
    await w.store.expireLeases(w.org.id);

    expect((await w.sb(token, ["claim", task.identifier])).code).toBe(0);

    const run = (await w.get(task.id)).runs.at(-1)!;
    expect(run).toMatchObject({ herdrWorkspace: "w1", herdrPane: "w1:p2", sessionId: "s1" });
    expect(tabOfRun(w.stateDir, run.id)).toBe("w1:t2");
    expect(tabOfRun(w.stateDir, runId)).toBeNull();
  });

  it("fails to start, without taking the process down, when its port is in use", async () => {
    const w = await world();

    await expect(startAgentServer({ store: w.store, stateDir: w.stateDir, port: w.server.port })).rejects.toThrow(/EADDRINUSE/);
  });

  it("says it is the agent port, to anyone", async () => {
    const w = await world();

    expect(await (await fetch(`${w.server.url}/agent/health`)).json()).toEqual({ swarmBoardAgent: true });
    expect(w.server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });
});
