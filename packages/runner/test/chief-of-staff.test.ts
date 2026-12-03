import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { createChiefOfStaff } from "../src/index.ts";
import { holdModel } from "../src/model-limits.ts";
import { DEF, valuesOf, world, type World } from "./support.ts";

function chiefOfStaffFor(w: World, extra: Partial<Parameters<typeof createChiefOfStaff>[0]> = {}) {
  return createChiefOfStaff({
    store: w.store,
    org: "EX",
    env: w.fakes.env,
    stateDir: `${w.fakes.root}/state`,
    now: () => w.clock.now,
    ...extra,
  });
}

function chiefOfStaffReplies(w: World, reply: unknown, sessionId = "chief-of-staff-session-1") {
  w.fakes.reply("claude", "-p", {
    stdout: JSON.stringify({ type: "result", session_id: sessionId, result: JSON.stringify(reply) }),
  });
}

async function twoWaiting(w: World) {
  const a = await w.store.createTask(w.org.id, { title: "Define the legal reply", definition: DEF });
  const b = await w.store.createTask(w.org.id, { title: "Define the deck", dueDate: "2026-11-22", definition: DEF });
  return { a, b };
}

describe("chief-of-staff", () => {
  it("keeps a failed request and answers it on Codex during the Claude cooldown", async () => {
    const w = await world();
    const stateDir = join(w.fakes.root, "state");
    const chiefOfStaff = chiefOfStaffFor(w, { codexOnClaudeLimit: true });
    const message = await w.store.addOrgMessage(w.org.id, { author: "you", body: "What is waiting?" });
    w.fakes.reply("claude", "-p", { exitCode: 1 });
    await expect(chiefOfStaff.catchUp()).rejects.toThrow();
    const until = new Date(w.clock.now.getTime() + 60_000);
    for (const model of ["sonnet", "opus"]) holdModel(stateDir, model, until);
    const say = "One task is waiting.";
    const lines = [
      { id: 1, result: {} },
      { id: 2, result: { account: { type: "chatgpt" } } },
      { id: 3, result: { config: {} } },
      { id: 4, result: { thread: { id: "synthetic-thread" } } },
      { id: 5, result: { data: [] } },
      { method: "item/completed", params: { item: { type: "agentMessage", text: JSON.stringify({ order: [], say, route: { kind: "none" } }) } } },
      { method: "turn/completed", params: { turn: { status: "completed" } } },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n";
    writeFileSync(join(w.fakes.binDir, "codex.replies"), lines);
    writeFileSync(join(w.fakes.binDir, "codex"), '#!/bin/sh\ncat "$0.replies"\n');
    expect((await chiefOfStaff.catchUp()).map((reply) => reply.say)).toEqual([say]);
    expect((await w.store.listOrgMessages(w.org.id, { afterSeq: message.seq })).map((m) => m.body)).toEqual([say]);
    expect(await chiefOfStaff.catchUp()).toEqual([]);
  });

  it("answers on Grok when Codex is limited too, then uses Claude once that limit lifts", async () => {
    const w = await world();
    const stateDir = join(w.fakes.root, "state");
    const chiefOfStaff = chiefOfStaffFor(w, { codexOnClaudeLimit: true });
    const until = new Date(w.clock.now.getTime() + 60_000);
    for (const model of ["sonnet", "opus", "codex"]) holdModel(stateDir, model, until);
    const say = "Grok is covering.";
    w.fakes.reply("grok", "-p", {
      stdout: JSON.stringify({ text: JSON.stringify({ order: [], say, route: { kind: "none" } }) }),
    });
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "What is waiting?" });

    expect((await chiefOfStaff.catchUp()).map((reply) => reply.say)).toEqual([say]);
    const grok = w.fakes.calls("grok").at(-1)!;
    expect(grok.args).toEqual(expect.arrayContaining(["-p", "--output-format", "json", "--permission-mode", "plan"]));
    expect(grok.args).toContain("--disallowed-tools");
    expect(grok.args[grok.args.indexOf("--disallowed-tools") + 1]).toContain("Bash");
    expect(w.fakes.calls("codex")).toHaveLength(0);
    expect(w.fakes.calls("claude").filter((c) => c.args.includes("-p"))).toHaveLength(0);

    w.clock.advance(61_000);
    chiefOfStaffReplies(w, { order: [], say: "Claude is back." });
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "And now?" });
    expect((await chiefOfStaff.catchUp()).map((reply) => reply.say)).toEqual(["Claude is back."]);
    expect(w.fakes.calls("claude").filter((c) => c.args.includes("-p")).length).toBeGreaterThan(0);
  });
  it("is told of the card the Slack DM showed, as context apart from your words", async () => {
    const w = await world();
    const { a } = await twoWaiting(w);
    chiefOfStaffReplies(w, { order: [], say: "" });
    const chiefOfStaff = chiefOfStaffFor(w);
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "earlier" });
    await chiefOfStaff.catchUp();

    await w.store.addOrgMessage(w.org.id, { author: "you", body: "新しいタスクとして起票して", card: { identifier: a.identifier, title: a.title, kind: "definition" } });
    await chiefOfStaff.catchUp();

    const prompt = w.fakes.calls("claude").at(-1)!.args.at(-1)!;
    expect(prompt).toContain("The human says:\n新しいタスクとして起票して\n\n");
    expect(prompt).toContain(`${a.identifier} ${JSON.stringify(a.title)}`);
    expect(prompt).toContain("context only");
    expect(prompt).not.toContain("cannot allow or deny it");
  });

  it("is told it cannot answer a permission card", async () => {
    const w = await world();
    chiefOfStaffReplies(w, { order: [], say: "" });
    const chiefOfStaff = chiefOfStaffFor(w);
    await chiefOfStaff.catchUp();

    await w.store.addOrgMessage(w.org.id, { author: "you", body: "OK", card: { identifier: "EX-1", title: "掃除", kind: "permission", askId: "ask-1" } });
    await chiefOfStaff.catchUp();

    const prompt = w.fakes.calls("claude").at(-1)!.args.at(-1)!;
    expect(prompt).toContain("ask id ask-1");
    expect(prompt).toContain("cannot allow or deny it");
  });

  it("calls claude -p once per trigger with the inbox, on a new session for the day, then resumes it", async () => {
    const w = await world();
    const { a, b } = await twoWaiting(w);
    chiefOfStaffReplies(w, { order: [a.identifier, b.identifier], say: "" });
    const chiefOfStaff = chiefOfStaffFor(w, { model: "sonnet" });

    const first = await chiefOfStaff.run({ kind: "event" });
    expect(first.order).toEqual([a.identifier, b.identifier]);

    const [call] = w.fakes.calls("claude");
    expect(call!.args).toContain("-p");
    expect(call!.args).toEqual(expect.arrayContaining(["--model", "sonnet", "--output-format", "json"]));
    expect(call!.args).toContain("--session-id");
    expect(call!.args).not.toContain("--resume");
    const prompt = call!.args.at(-1)!;
    expect(prompt).toContain(a.identifier);
    expect(prompt).toContain("Define the deck");

    await chiefOfStaff.run({ kind: "event" });
    const second = w.fakes.calls("claude")[1]!;
    expect(second.args).toEqual(expect.arrayContaining(["--resume", "chief-of-staff-session-1"]));

    w.clock.advance(24 * 3600_000);
    await chiefOfStaff.run({ kind: "event" });
    const nextDay = w.fakes.calls("claude")[2]!;
    expect(nextDay.args).toContain("--session-id");
    expect(nextDay.args).not.toContain("--resume");
  });

  it("only reorders what is really waiting: unknown items are dropped, forgotten ones kept at the end", async () => {
    const w = await world();
    const { a, b } = await twoWaiting(w);
    chiefOfStaffReplies(w, { order: ["EX-999", b.identifier], say: "" });

    const out = await chiefOfStaffFor(w).run({ kind: "event" });

    expect(out.order).toEqual([b.identifier, a.identifier]);
  });

  it("keeps the item the human is looking at first; a new urgent item goes right after it", async () => {
    const w = await world();
    const { a, b } = await twoWaiting(w);
    chiefOfStaffReplies(w, { order: [a.identifier, b.identifier], say: "" });
    const chiefOfStaff = chiefOfStaffFor(w);
    await chiefOfStaff.run({ kind: "event" });

    const urgent = await w.store.createTask(w.org.id, { title: "取締役会の資料", priority: 1, definition: DEF });
    chiefOfStaffReplies(w, { order: [urgent.identifier, b.identifier, a.identifier], say: "" });
    const out = await chiefOfStaff.run({ kind: "event" });

    expect(out.order).toEqual([a.identifier, urgent.identifier, b.identifier]);
  });

  it("never approves, sends or archives, whatever it says", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, {
      title: "Ready to approve",
      definition: DEF,
      initiative: "room/KR1-1",
    });
    chiefOfStaffReplies(w, {
      order: [t.identifier],
      say: "I approved it for you",
      actions: [{ act: "go", task: t.identifier }, { act: "archive", task: t.identifier }],
    });

    await chiefOfStaffFor(w).run({ kind: "message", text: "just approve everything" });

    const after = (await w.store.getTask(t.id))!;
    expect(after.state.name).toBe("Triage");
    expect(after.canceledAt).toBeNull();
  });

  it("routes your message as an instruction to a task, or files a new request in Triage", async () => {
    const w = await world();
    const { a } = await twoWaiting(w);
    chiefOfStaffReplies(w, {
      order: [a.identifier],
      say: `${a.identifier} のタスクに渡しました`,
      route: { kind: "task", task: a.identifier },
    });
    const chiefOfStaff = chiefOfStaffFor(w);

    const routed = await chiefOfStaff.run({ kind: "message", text: "legal is Sato now" });
    expect(routed.say).toBe(`${a.identifier} のタスクに渡しました`);
    const events = await w.store.listEvents(a.id);
    expect(events.at(-1)).toMatchObject({ type: "comment", body: "legal is Sato now", actor: { kind: "human" } });

    chiefOfStaffReplies(w, {
      order: [],
      say: "新しい依頼として Triage に入れました",
      route: { kind: "new_task", title: "Book the offsite room", project: "example-hub" },
    });
    await chiefOfStaff.run({ kind: "message", text: "offsite の部屋を取っておいて" });
    const created = (await w.store.listTasks(w.org.id)).find((t) => t.title === "Book the offsite room")!;
    expect(created).toMatchObject({ state: { name: "Triage" }, project: "example-hub" });
    expect(created.description).toContain("offsite の部屋を取っておいて");
  });

  it("writes what it says to the org conversation, with the task it refers to, and reads it back on a new day", async () => {
    const w = await world();
    const { a } = await twoWaiting(w);
    chiefOfStaffReplies(w, { order: [a.identifier], say: `${a.identifier} に渡しました`, route: { kind: "task", task: a.identifier } });
    const chiefOfStaff = chiefOfStaffFor(w);

    await chiefOfStaff.run({ kind: "message", text: "legal is Sato now" });
    expect(await w.store.listOrgMessages(w.org.id)).toEqual([
      expect.objectContaining({ author: "chief-of-staff", body: `${a.identifier} に渡しました`, refs: [a.identifier] }),
    ]);

    chiefOfStaffReplies(w, { order: [], say: "" });
    await chiefOfStaff.run({ kind: "event" });
    expect(await w.store.listOrgMessages(w.org.id)).toHaveLength(1);

    w.clock.advance(24 * 3600_000);
    await chiefOfStaff.run({ kind: "event" });
    const newDay = w.fakes.calls("claude").at(-1)!.args.at(-1)!;
    expect(newDay).toContain(`${a.identifier} に渡しました`);
  });

  it("answers each of your messages in the conversation once, from the ones after its last look", async () => {
    const w = await world();
    const { a } = await twoWaiting(w);
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "already answered" });
    await w.store.addOrgMessage(w.org.id, { author: "chief-of-staff", body: "はい" });
    const chiefOfStaff = chiefOfStaffFor(w);
    chiefOfStaffReplies(w, { order: [], say: `${a.identifier} に渡しました`, route: { kind: "task", task: a.identifier } });

    await w.store.addOrgMessage(w.org.id, { author: "you", body: "legal is Sato now" });
    await chiefOfStaff.onLedgerChange();
    await chiefOfStaff.onLedgerChange();
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "and the deck is due Friday" });
    await chiefOfStaff.onLedgerChange();

    const said = w.fakes
      .calls("claude")
      .map((c) => c.args.at(-1)!)
      .filter((p) => p.includes("The human says:"))
      .map((p) => p.split("The human says:\n")[1]);
    expect(said).toEqual(["legal is Sato now", "and the deck is due Friday"]);
    expect((await w.store.listEvents(a.id)).filter((e) => e.type === "comment").map((e) => e.body)).toEqual([
      "legal is Sato now",
      "and the deck is due Friday",
    ]);
  });

  it("answers a message once even when two runners look at the conversation at the same time", async () => {
    const w = await world();
    await twoWaiting(w);
    chiefOfStaffReplies(w, { order: [], say: "了解" });
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "status?" });

    await Promise.all([chiefOfStaffFor(w).onLedgerChange(), chiefOfStaffFor(w).onLedgerChange()]);

    const asked = w.fakes.calls("claude").filter((c) => c.args.at(-1)!.includes("The human says:\nstatus?"));
    expect(asked).toHaveLength(1);
  });

  // codex can be limited in what it reads, not in which commands it runs, so the Chief of Staff never starts it.
  it("runs claude, held to the same folders and sb commands, when the org is set to codex", async () => {
    const w = await world();
    await twoWaiting(w);
    chiefOfStaffReplies(w, { order: [], say: "" });

    await chiefOfStaffFor(w, { provider: "codex", model: "gpt-5.5" }).run({ kind: "event" });

    expect(w.fakes.calls("codex")).toEqual([]);
    const [call] = w.fakes.calls("claude");
    expect(call!.args).toEqual(expect.arrayContaining(["--restricted", "--permission-mode", "dontAsk", "--strict-mcp-config", "--model", "claude-fable-5-2"]));
    expect(call!.args).not.toContain("gpt-5.5");
    const bash = call!.args.filter((a) => a.startsWith("Bash("));
    expect(bash.length).toBeGreaterThan(0);
    expect(bash.every((a) => a.startsWith("Bash(sb "))).toBe(true);
    const state = `${w.fakes.root}/state`;
    expect(call!.args.filter((_, i) => call!.args[i - 1] === "--add-dir").filter((d) => d.startsWith(`${state}-chat-files`))).toEqual([`${state}-chat-files/${w.org.id}`]);
    expect(call!.args).toContain(`Read(/${state}/board.db)`);
  });

  it("asks Opus, not codex, when claude cannot answer and the fallback is set to codex", async () => {
    const w = await world();
    await twoWaiting(w);
    w.fakes.reply("claude", "-p", { exitCode: 1 });

    await expect(chiefOfStaffFor(w, { fallback: { provider: "codex", model: "gpt-5.5" } }).run({ kind: "event" })).rejects.toThrow();

    expect(w.fakes.calls("codex")).toEqual([]);
    expect(w.fakes.calls("claude").map((c) => valuesOf(c.args, "--model")[0])).toEqual(["claude-fable-5-2", "opus"]);
  });

  it("runs on ledger events only when what waits on you changed", async () => {
    const w = await world();
    chiefOfStaffReplies(w, { order: [], say: "" });
    const chiefOfStaff = chiefOfStaffFor(w);
    await w.store.createTask(w.org.id, { title: "first", definition: DEF });

    expect(await chiefOfStaff.onLedgerChange()).not.toBeNull();
    expect(await chiefOfStaff.onLedgerChange()).toBeNull();
    await w.store.createTask(w.org.id, { title: "second", definition: DEF });
    expect(await chiefOfStaff.onLedgerChange()).not.toBeNull();
    expect(w.fakes.calls("claude")).toHaveLength(2);
  });

  it("refuses to call claude when ANTHROPIC_API_KEY is set", async () => {
    const w = await world();
    await twoWaiting(w);
    await expect(
      chiefOfStaffFor(w, { env: { ...w.fakes.env, ANTHROPIC_API_KEY: "sk-ant-x" } }).run({ kind: "event" }),
    ).rejects.toThrow(/ANTHROPIC_API_KEY/);
    expect(w.fakes.calls("claude")).toEqual([]);
  });
});
