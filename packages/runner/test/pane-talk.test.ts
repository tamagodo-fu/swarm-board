// What the person and the agent say to each other directly in a task's pane ends up in the task's comments.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createRunner } from "../src/index.ts";
import { lateAnswerText } from "../src/late-answers.ts";
import { NUDGE } from "../src/pane-watch.ts";
import { createPaneTalk } from "../src/pane-talk.ts";
import { feedbackSinceSubmission } from "../src/prompt.ts";
import { resumePrompt } from "../src/resume-prompt.ts";
import { world, type World } from "./support.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});

const SESSION = "00000000-0000-4000-8000-0000000000a1";

/** Appends to a Claude Code transcript (~/.claude/projects/<dir>/<session>.jsonl). */
function write(w: World, lines: unknown[], sessionId = SESSION) {
  const dir = join(w.home, ".claude", "projects", "-Users-me-src-legal-app");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${sessionId}.jsonl`);
  appendFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return path;
}

let n = 0;
const at = (w: World) => new Date(w.clock.now.getTime() + ++n).toISOString();
const HUMAN = { origin: { kind: "human" }, promptSource: "typed" };
const typed = (w: World, content: unknown, extra: object = {}) => ({ type: "user", timestamp: at(w), ...HUMAN, message: { role: "user", content }, ...extra });
const queued = (w: World, prompt: string, origin = "human") => ({ type: "attachment", timestamp: at(w), attachment: { type: "queued_command", commandMode: "prompt", prompt, origin: { kind: origin } } });
const said = (w: World, text: string, stop = "end_turn", id = `m${++n}`) => ({ type: "assistant", timestamp: at(w), message: { id, role: "assistant", stop_reason: stop, content: [{ type: "text", text }] } });
const toolResult = (w: World) => ({ type: "user", timestamp: at(w), message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } });
const notification = (w: World) => ({ type: "user", timestamp: at(w), origin: { kind: "task-notification" }, promptSource: "system", message: { role: "user", content: "<task-notification>done</task-notification>" } });
const interrupted = (w: World) => ({ type: "user", timestamp: at(w), message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } });

async function claimed(w: World) {
  const t = await w.todo();
  await w.store.claimTask(t.id, { agent: "claude-code", sessionId: SESSION });
  return t;
}

const talkOf = (w: World) => createPaneTalk(w.store, { claudeProjectsDir: join(w.home, ".claude", "projects"), now: () => w.clock.now });
const comments = async (w: World, id: string) =>
  (await w.store.listEvents(id)).filter((e) => e.type === "comment").map((e) => [e.actor.kind === "human" ? "human" : e.actor.name, e.body]);

describe("talk in a task's pane is copied to the task's comments", () => {
  it("copies what the person typed and the agent's final answer to it, once", async () => {
    const w = await world();
    const t = await claimed(w);
    write(w, [
      typed(w, "You are working on swarm-board task EX-1: Reply to legal.\nRead it first"),
      said(w, "読みます"),
      typed(w, "まだ配信しないで。中身を見せて"),
      said(w, "確かめます", "tool_use"),
      toolResult(w),
      said(w, "配信を止めました"),
    ]);
    const talk = talkOf(w);
    expect(await talk.tick(w.org.id)).toEqual([t.identifier]);
    expect(await talk.tick(w.org.id)).toEqual([]);
    // A restarted runner reads the whole file again and adds nothing.
    expect(await talkOf(w).tick(w.org.id)).toEqual([]);
    expect(await comments(w, t.id)).toEqual([
      ["human", "pane での発言\nまだ配信しないで。中身を見せて"],
      ["claude-code", "pane での返答\n配信を止めました"],
    ]);
  });

  it("shows the person's words at once, and the answer when the turn is over", async () => {
    const w = await world();
    const t = await claimed(w);
    const talk = talkOf(w);
    write(w, [typed(w, "要約して"), said(w, "読んでいます", "tool_use")]);
    await talk.tick(w.org.id);
    expect(await comments(w, t.id)).toEqual([["human", "pane での発言\n要約して"]]);
    const transcript = write(w, [
      { ...toolResult(w), message: { role: "user", content: [{ type: "tool_result", content: "収集結果".repeat(20_000) }] } },
      said(w, "要約です"),
    ]);
    const synchronousReads = vi.mocked(readFileSync).mockClear();
    await talk.tick(w.org.id);
    expect((await comments(w, t.id)).at(-1)).toEqual(["claude-code", "pane での返答\n要約です"]);
    expect(synchronousReads.mock.calls.some(([path]) => path === transcript)).toBe(false);
  });

  it("keeps the words' own time, and goes on after the run has ended", async () => {
    const w = await world();
    const t = await claimed(w);
    await w.store.submitForReview(t.id, "claude-code", { output: { body: "v1" } });
    const line = typed(w, "あと 1 点直して");
    write(w, [line, said(w, "直しました")]);
    w.clock.advance(60_000);
    await talkOf(w).tick(w.org.id);
    const mine = (await w.store.listEvents(t.id)).find((e) => e.type === "comment" && e.body.includes("あと 1 点直して"))!;
    expect(mine.createdAt).toBe(line.timestamp);
    expect((await comments(w, t.id)).at(-1)![1]).toContain("直しました");
  });

  it("takes messages queued while the agent works, pasted text and images", async () => {
    const w = await world();
    const t = await claimed(w);
    write(w, [
      typed(w, "You are working on swarm-board task EX-1: Reply to legal."),
      said(w, "始めます", "tool_use"),
      queued(w, "途中だけど、表も足して"),
      toolResult(w),
      said(w, "表を足しました"),
      typed(w, [{ type: "text", text: '\n\n<pasted_content id="8e58">\n貼った指摘\n</pasted_content id="8e58">\n[Image #1]' }, { type: "image", source: {} }]),
      said(w, "見ました"),
    ]);
    await talkOf(w).tick(w.org.id);
    expect(await comments(w, t.id)).toEqual([
      ["human", "pane での発言\n途中だけど、表も足して"],
      ["claude-code", "pane での返答\n表を足しました"],
      ["human", "pane での発言\n貼った指摘\n\n[Image #1]"],
      ["claude-code", "pane での返答\n見ました"],
    ]);
  });

  it("leaves out what swarm-board typed, other agents' messages, and turns nobody asked for", async () => {
    const w = await world();
    const t = await claimed(w);
    const late = lateAnswerText({ kind: "question", status: "answered", payload: { question: "Who?" }, answer: { text: "Sato" } } as never);
    await w.store.comment(t.id, "Inbox から送った指示", { kind: "human", name: "you" });
    write(w, [
      typed(w, "You are working on swarm-board task EX-1: Reply to legal."),
      said(w, "始めます"),
      typed(w, "swarm-board task EX-1 was started again, as a new run, and this is your earlier session on it."),
      said(w, "続けます"),
      typed(w, late),
      said(w, "続けます"),
      typed(w, `\n\n<pasted_content id="1a">\n${NUDGE}\n</pasted_content id="1a">\n`),
      said(w, "提出します"),
      typed(w, "Inbox から送った指示"),
      said(w, "受けました"),
      queued(w, "<agent-message>報告</agent-message>", "peer"),
      notification(w),
      said(w, "監視の知らせを受けました"),
      typed(w, "メタの行", { isMeta: true }),
      typed(w, "sdk の問い", { promptSource: "sdk", origin: undefined }),
      typed(w, "<local-command-stdout>ok</local-command-stdout>"),
      said(w, "はい"),
    ]);
    expect(await talkOf(w).tick(w.org.id)).toEqual([]);
    expect(await comments(w, t.id)).toEqual([["human", "Inbox から送った指示"]]);
  });

  it("does not take an answer from a later turn after an interrupt", async () => {
    const w = await world();
    const t = await claimed(w);
    write(w, [typed(w, "やめて"), interrupted(w), notification(w), said(w, "知らせを受けました")]);
    await talkOf(w).tick(w.org.id);
    expect(await comments(w, t.id)).toEqual([["human", "pane での発言\nやめて"]]);
  });

  it("leaves old talk alone and still copies a recent answer to an old question", async () => {
    const w = await world();
    const t = await claimed(w);
    write(w, [typed(w, "昔の話"), said(w, "昔の返事"), typed(w, "返事を後でください")]);
    w.clock.advance(25 * 3600_000);
    write(w, [said(w, "遅くなりました")]);
    expect(await talkOf(w).tick(w.org.id)).toEqual([t.identifier]);
    expect(await comments(w, t.id)).toEqual([["claude-code", "pane での返答\n遅くなりました"]]);
  });

  it("is done by the runner's tick", async () => {
    const w = await world();
    const t = await claimed(w);
    write(w, [typed(w, "pane で話しかけた"), said(w, "答えた")]);
    const report = await createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now }).tick();
    expect(report.talk).toEqual([t.identifier]);
    expect((await comments(w, t.id)).map(([, body]) => body)).toContain("pane での返答\n答えた");
  });

  it("is not handed back to the agent as new feedback: it already heard it", async () => {
    const w = await world();
    const t = await claimed(w);
    await w.store.submitForReview(t.id, "claude-code", { output: { body: "v1" } });
    write(w, [typed(w, "pane で直した件"), said(w, "直した")]);
    await talkOf(w).tick(w.org.id);
    const events = await w.store.listEvents(t.id);
    expect(feedbackSinceSubmission(events)).toEqual([]);
    const task = (await w.store.getTask(t.id))!;
    expect(resumePrompt({ task, events, since: "2026-01-01T00:00:00.000Z", files: [] })).not.toContain("pane で直した件");
  });
});
