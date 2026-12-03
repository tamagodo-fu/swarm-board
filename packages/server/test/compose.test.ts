// What you send from the screen reaches the ledger or the agent: nothing waits only in the server's memory.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/index.ts";
import { DEF, makeApp, SRC } from "./support.ts";

let t: Awaited<ReturnType<typeof makeApp>>;
const dirs: string[] = [];
afterEach(async () => {
  await t.cleanup();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A `herdr` on PATH that only writes down how it was called (or fails). */
function fakeHerdr(exit = 0) {
  const dir = mkdtempSync(join(tmpdir(), "sb-herdr-"));
  dirs.push(dir);
  mkdirSync(join(dir, "bin"));
  const log = join(dir, "calls");
  // The pane's state is read before anything is typed; only what acts on the pane is written down.
  const state = `if [ "$1 $2" = "pane get" ]; then echo '{"result":{"pane":{"pane_id":"w1:p1","agent":"codex","agent_status":"idle"}}}'; exit ${exit}; fi`;
  writeFileSync(join(dir, "bin/herdr"), `#!/bin/sh\n${state}\necho "$@" >> '${log}'\nexit ${exit}\n`);
  chmodSync(join(dir, "bin/herdr"), 0o755);
  return {
    env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin` },
    stateDir: join(dir, "state"),
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
  };
}

/** An agent at work on a task, in a herdr pane. */
async function working(herdr = fakeHerdr()) {
  t = await makeApp({ env: herdr.env, stateDir: herdr.stateDir });
  const org = await t.store.createOrg({ key: "EX", name: "Example" });
  const a = await t.store.createTask(org.id, { title: "A", attachments: SRC, definition: DEF, initiative: "g/KR1", state: "Todo" });
  const { run } = await t.store.claimTask(a.id, { agent: "codex", herdrPane: "w1:p1" });
  const say = (body: string) => t.call("POST", "/api/messages", { org: "EX", to: a.id, body });
  const comments = async () => (await t.store.listEvents(a.id)).filter((e) => e.type === "comment").map((e) => e.body);
  const ask = (kind: "question" | "permission") =>
    t.store.openAsk(a.id, { agent: "codex", kind, runId: run.id, payload: kind === "question" ? { question: "Which draft?" } : { command: "git push" } });
  return { org, task: a, run, herdr, say, comments, ask };
}

describe("a message from the screen to a task", () => {
  it("answers the open question with it, once, and types nothing into the pane", async () => {
    const w = await working();
    const ask = await w.ask("question");

    const res = await w.say("first draft");

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ delivered: "ask", notice: "止まっていた許可・質問への答えとして渡しました" });
    expect(await t.store.getAsk(ask.id)).toMatchObject({ status: "answered", answer: { text: "first draft" } });
    // The answer is in the history with the ask: no second comment.
    expect(await w.comments()).toEqual([]);
    expect(w.herdr.calls()).toEqual([]);
  });

  it("answers only the oldest of two open questions", async () => {
    const w = await working();
    const first = await w.ask("question");
    await new Promise((r) => setTimeout(r, 5));
    const second = await w.ask("question");

    await w.say("first draft");

    expect((await t.store.getAsk(first.id))!.status).toBe("answered");
    expect((await t.store.getAsk(second.id))!.status).toBe("open");
  });

  it("denies a waiting permission with the message as the reason", async () => {
    const w = await working();
    const ask = await w.ask("permission");

    await w.say("open a PR instead");

    expect(await t.store.getAsk(ask.id)).toMatchObject({ status: "denied", answer: { comment: "open a PR instead" } });
  });

  it("keeps the pane's model choice as a line in the history: it is not an answer to the question", async () => {
    const w = await working();
    const ask = await w.ask("question");

    const res = await w.say("pane のモデル: opus");

    expect(res.body.delivered).toBe("ledger");
    expect((await t.store.getAsk(ask.id))!.status).toBe("open");
    expect(await w.comments()).toEqual(["pane のモデル: opus"]);
    expect(w.herdr.calls()).toEqual([]);
  });

  it("is typed into the running agent's pane and kept in the history", async () => {
    const w = await working();

    const res = await w.say("use three columns");

    expect(res.body.delivered).toBe("pane");
    expect(await w.comments()).toEqual(["use three columns"]);
    expect(w.herdr.calls()).toEqual(["agent prompt w1:p1 use three columns"]);
  });

  it("says so when the pane could not be reached; the history still has it", async () => {
    const w = await working(fakeHerdr(1));

    const res = await w.say("use three columns");

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ delivered: "ledger", notice: expect.stringContaining("届けられませんでした") });
    expect(await w.comments()).toEqual(["use three columns"]);
  });

  it("leaves nothing waiting in the server: a restarted server lists none", async () => {
    const w = await working();
    await w.say("use three columns");

    const fresh = createApp({ store: t.store });
    const res = await fresh.request("/api/orgs/EX/messages");
    fresh.close();

    expect(await res.json()).toEqual([]);
  });
});

describe("止める from the screen", () => {
  it("interrupts the agent in its pane", async () => {
    const w = await working();

    const res = await t.call("POST", `/api/tasks/${w.task.id}/stop`);

    expect(res.body.state.name).toBe("Todo");
    expect(w.herdr.calls()).toEqual(["agent send-keys w1:p1 esc"]);
  });

  it("stands even when the pane could not be reached", async () => {
    const w = await working(fakeHerdr(1));

    const res = await t.call("POST", `/api/tasks/${w.task.id}/stop`);

    expect(res.status).toBe(200);
    expect(res.body.state.name).toBe("Todo");
  });
});

describe("a message to the Chief of Staff", () => {
  it("is kept in the conversation for the runner's Chief of Staff; the server calls nothing itself", async () => {
    const w = await working();

    await t.call("POST", "/api/messages", { org: "EX", to: "chief-of-staff", body: "status?" });

    expect((await t.store.listOrgMessages(w.org.id)).map((m) => m.body)).toEqual(["status?"]);
    expect(w.herdr.calls()).toEqual([]);
  });
});
