import { describe, expect, it } from "vitest";
import type { Task } from "@swarm-board/core";
import { createAutoClose } from "../src/index.ts";
import { world, type World } from "./support.ts";

/** 12:00 / 19:00 in Japan on 2026-11-24, as UTC. */
const NOON = new Date("2026-11-24T03:00:00.000Z");
const EVENING = new Date("2026-11-24T10:00:00.000Z");
const DAY = 24 * 3600_000;

type Verdict = { task: string; result: "done" | "open" | "superseded" | "unknown"; state?: string; evidence?: string; reason?: string };

/** The fake claude answers every auto-close batch with these verdicts (only the batch's tasks are taken). */
function verdicts(w: World, results: Verdict[]) {
  w.fakes.reply("claude", "-p", {
    contains: "前提消滅候補",
    stdout: JSON.stringify({ type: "result", session_id: "ac-1", result: JSON.stringify({ results }) }),
  });
}

function closerFor(w: World) {
  const alerts: string[] = [];
  const closer = createAutoClose({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now, onAlert: (m) => alerts.push(m) });
  return { closer, alerts };
}

/** Task identifiers in the order they were sent to claude. */
function judgedOrder(w: World): string[] {
  return w.fakes.calls("claude").flatMap((c) => [...c.args.at(-1)!.matchAll(/^### (EX-\d+)/gm)].map((m) => m[1]!));
}

const backlog = (w: World, title: string, extra: Partial<Parameters<World["store"]["createTask"]>[1]> = {}) =>
  w.store.createTask(w.org.id, { title, state: "Backlog", ...extra });

const commentsOf = async (w: World, t: Task) => (await w.store.listEvents(t.id)).filter((e) => e.type === "comment");

describe("auto close", () => {
  it("keeps a local text submission for the person to review", async () => {
    const w = await world();
    w.clock.now = NOON;
    const t = await w.todo({ project: null, attachments: [] });
    await w.store.claimTask(t.id, { agent: "local-text", defaultDelegate: null });
    await w.store.submitForReview(t.id, "local-text", { output: { body: "Draft" } });
    verdicts(w, [{ task: t.identifier, result: "done", state: "ready", evidence: "https://example.com/result" }]);
    await closerFor(w).closer.tick();
    expect(judgedOrder(w)).not.toContain(t.identifier);
    expect((await w.store.getTask(t.id))!.state.name).toBe("In Review");
  });

  it("closes what the evidence shows is finished, proposes what lost its premise, and leaves the rest", async () => {
    const w = await world();
    w.clock.now = NOON;
    const deck = await backlog(w, "取締役会の資料", { priority: 2 });
    const reply = await backlog(w, "法務に返信");
    const review = await backlog(w, "開発チームのレビューの準備", { priority: 2 });
    const kintone = await backlog(w, "kintone で承認");
    verdicts(w, [
      { task: deck.identifier, result: "done", state: "資料は取締役会に提出済み", evidence: "https://docs.google.com/presentation/d/board" },
      { task: reply.identifier, result: "open", reason: "返信がまだ無い" },
      { task: review.identifier, result: "superseded", reason: "レビュー会は 11/20 に終わった" },
      { task: kintone.identifier, result: "unknown", reason: "kintone" },
    ]);

    const out = await closerFor(w).closer.tick();

    expect(out).toMatchObject({ closed: [deck.identifier], proposed: [review.identifier] });
    expect((await w.store.getTask(deck.id))!.state.name).toBe("Done");
    const closing = (await w.store.listEvents(deck.id)).at(-1)!;
    expect(closing).toMatchObject({ actor: { kind: "system" }, body: "自動で完了: 資料は取締役会に提出済み / 証拠: https://docs.google.com/presentation/d/board" });

    expect(await w.store.getTask(review.id)).toMatchObject({ state: { name: "Backlog" }, priority: 2 });
    expect((await commentsOf(w, review)).at(-1)!.body).toContain("前提消滅候補: レビュー会は 11/20 に終わった");

    for (const t of [reply, kintone]) {
      expect((await w.store.getTask(t.id))!.state.name).toBe("Backlog");
      expect(await commentsOf(w, t)).toEqual([]);
    }
  });

  it("tells the person in the Inbox what it closed, and z brings it back", async () => {
    const w = await world();
    w.clock.now = NOON;
    const deck = await backlog(w, "取締役会の資料");
    verdicts(w, [{ task: deck.identifier, result: "done", state: "提出済み", evidence: "https://example.com/deck" }]);

    await closerFor(w).closer.tick();

    const said = (await w.store.listOrgMessages(w.org.id)).at(-1)!;
    expect(said).toMatchObject({ author: "chief-of-staff", refs: [deck.identifier] });
    expect(said.body).toContain("自動で完了にした 1 件");
    expect(said.body).toContain("z");

    await w.store.undo(w.org.id);
    expect((await w.store.getTask(deck.id))!.state.name).toBe("Backlog");
  });

  it("does not close without a URL as evidence", async () => {
    const w = await world();
    w.clock.now = NOON;
    const t = await backlog(w, "返信");
    verdicts(w, [{ task: t.identifier, result: "done", state: "返信した" }]);

    await closerFor(w).closer.tick();

    expect((await w.store.getTask(t.id))!.state.name).toBe("Backlog");
  });

  it("judges Triage, Backlog, Todo and In Review, never a task an agent is working on", async () => {
    const w = await world();
    w.clock.now = NOON;
    const triage = await w.store.createTask(w.org.id, { title: "triage" });
    const todo = await w.todo({ title: "todo" });
    const working = await w.todo({ title: "working" });
    await w.store.claimTask(working.id, { agent: "claude-code" });
    const reviewing = await w.todo({ title: "reviewing" });
    await w.store.claimTask(reviewing.id, { agent: "claude-code" });
    await w.store.submitForReview(reviewing.id, "claude-code", { output: { body: "done" } });
    const finished = await backlog(w, "finished");
    await w.store.act(finished.id, "done");
    verdicts(w, [triage, todo, working, reviewing, finished].map((t) => ({ task: t.identifier, result: "done", state: "済んだ", evidence: "https://example.com/e" })));

    await closerFor(w).closer.tick();

    expect(judgedOrder(w).sort()).toEqual([triage, todo, reviewing].map((t) => t.identifier).sort());
    expect((await w.store.getTask(working.id))!.state.name).toBe("In Progress");
    expect((await w.store.getTask(reviewing.id))!.state.name).toBe("Done");
  });

  it("judges at most 30 per run, in batches: overdue first, then the most important, then the oldest", async () => {
    const w = await world();
    w.clock.now = new Date(NOON.getTime() - 40 * 60_000);
    const old: Task[] = [];
    for (let i = 0; i < 31; i++) {
      old.push(await backlog(w, `old ${i}`));
      w.clock.advance(60_000);
    }
    const urgent = await backlog(w, "urgent", { priority: 1 });
    const high = await backlog(w, "high", { priority: 2 });
    const overdue = await backlog(w, "overdue", { dueDate: "2026-11-20" });
    w.clock.now = NOON;
    verdicts(w, []);

    await closerFor(w).closer.tick();

    const expected = [overdue, urgent, high, ...old.slice(0, 27)].map((t) => t.identifier);
    expect(judgedOrder(w)).toEqual(expected);
    expect(w.fakes.calls("claude")).toHaveLength(6);
  });

  it("runs at 12:00 and 19:00 in Japan, and skips what it judged in the last 3 days", async () => {
    const w = await world();
    w.clock.now = new Date(NOON.getTime() - 60_000);
    const { closer } = closerFor(w);
    const open = await backlog(w, "open");
    const unknown = await backlog(w, "unknown");
    verdicts(w, [
      { task: open.identifier, result: "open" },
      { task: unknown.identifier, result: "unknown", reason: "kintone" },
    ]);
    // a run before today's noon already happened (yesterday 19:00)
    await closer.tick();
    const calls = () => w.fakes.calls("claude").length;
    const first = calls();
    expect(await closer.tick()).toBeNull();

    w.clock.now = NOON;
    const fresh = await backlog(w, "fresh");
    verdicts(w, [open, unknown, fresh].map((t) => ({ task: t.identifier, result: "open" as const })));
    await closer.tick();
    expect(judgedOrder(w).slice(-1)).toEqual([fresh.identifier]);
    w.clock.advance(30 * 60_000);
    expect(await closer.tick()).toBeNull();

    w.clock.now = EVENING;
    await closer.tick();
    expect(calls()).toBe(first + 1);

    w.clock.now = new Date(EVENING.getTime() + 3 * DAY);
    await closer.tick();
    expect(judgedOrder(w).slice(-3).sort()).toEqual([open, unknown, fresh].map((t) => t.identifier).sort());
  });

  it("lets claude use only read-only tools, on the subscription login", async () => {
    const w = await world();
    w.clock.now = NOON;
    await backlog(w, "x");
    verdicts(w, []);

    await closerFor(w).closer.tick();

    const { args, env } = w.fakes.calls("claude")[0]!;
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(args).toContain("--restricted");
    expect(args[args.indexOf("--tools") + 1]).toBe("Bash");
    const allowed = args[args.indexOf("--allowedTools") + 1]!.split(",");
    expect(allowed).toContain("Bash(gh pr view:*)");
    expect(allowed).toContain("mcp__claude_ai_Slack__slack_read_thread");
    for (const tool of allowed) expect(tool).toMatch(/^(Bash\(gh (pr|issue) view:\*\)|mcp__claude_ai_\w+__(get|list|read|search)\w*|mcp__claude_ai_Slack__slack_(search|read)\w*)$/);
  });

  it("a reply it cannot read becomes an alert and changes nothing", async () => {
    const w = await world();
    w.clock.now = NOON;
    const t = await backlog(w, "x");
    w.fakes.reply("claude", "-p", { contains: "前提消滅候補", stdout: JSON.stringify({ type: "result", result: "わかりません" }) });
    const { closer, alerts } = closerFor(w);

    await closer.tick();

    expect((await w.store.getTask(t.id))!.state.name).toBe("Backlog");
    expect(alerts.join("\n")).toContain("auto close");
  });
});

describe("auto close and a send still to do", () => {
  it.each([
    [true, "In Review"],
    [false, "Done"],
  ])("approval would send: %s → the review is left %s", async (sends, state) => {
    const w = await world({ sendsOnApproval: () => sends });
    w.clock.now = NOON;
    const t = await w.store.createTask(w.org.id, { title: "返信", state: "Todo" });
    await w.store.claimTask(t.id, { agent: "claude-code" });
    await w.store.submitForReview(t.id, "claude-code", { output: { body: "draft", send: "post it" } });
    verdicts(w, [{ task: t.identifier, result: "done", state: "返信済み", evidence: "https://example.com/thread" }]);

    await closerFor(w).closer.run();

    expect((await w.store.getTask(t.id))!.state.name).toBe(state);
  });
});
