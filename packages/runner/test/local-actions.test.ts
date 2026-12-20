import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskInput } from "@swarm-board/core";
import { createRunner, type RunnerOptions } from "../src/runner.ts";
import { fileFound } from "../src/intake-ledger.ts";
import { generate } from "../src/local-text.ts";
import { world, type World } from "./support.ts";

const readLocalBrowserPage = vi.hoisted(() => vi.fn());
const runLocalText = vi.hoisted(() => vi.fn());
vi.mock("../src/local-browser.ts", async (original) => ({
  ...await original<typeof import("../src/local-browser.ts")>(),
  readLocalBrowserPage,
}));
vi.mock("../src/local-text.ts", async (original) => ({
  ...await original<typeof import("../src/local-text.ts")>(),
  runLocalText,
}));

const URL = "https://example.com/brief";
const MAIL = "https://mail.google.com/mail/u/0/#inbox/1a211dc0d2f8ec65";
const SLACK = "https://example.slack.com/archives/C0AAA/p1795683600000100";
const QUOTE = "説明文を修正しました。受領のご連絡をいただけると助かります。";
const DRAFT = "ご連絡ありがとうございます。修正のご連絡を受領しました。";
const PAGE = "製品の受付は９時からです。";
const DEFINITION = { outcome: "短い文面", acceptance: ["要点が分かる"], deliverableForm: "テキスト" };

const runnerFor = (w: World, patch: Partial<RunnerOptions> = {}) => createRunner({
  store: w.store,
  org: w.org.key,
  env: w.fakes.env,
  stateDir: w.fakes.root + "/state",
  localTextModel: "example:small",
  localBrowserUrls: [URL],
  localReplyDrafts: true,
  ...patch,
});

const browserTask = (w: World, patch: Partial<TaskInput> = {}) => w.store.createTask(w.org.id, {
  title: "受付の開始時刻を確認",
  description: "Browser-Read: " + URL + "\n受付は何時からですか？",
  state: "Todo",
  definition: DEFINITION,
  ...patch,
});

beforeEach(() => {
  readLocalBrowserPage.mockReset().mockResolvedValue({ url: URL, text: PAGE });
  runLocalText.mockReset().mockResolvedValue(DRAFT);
});

describe("local action dispatch", () => {
  it.each([["Gmail", MAIL, "intake-gmail"], ["Slack", SLACK, "slack-intake"]])(
    "routes an approved %s intake reply to board review as text",
    async (source, url, actor) => {
      const w = await world({ sendsOnApproval: () => true });
      const task = await fileFound(w.store, w.org.id, {
        title: "更新連絡への返信", kind: "reply", quote: QUOTE, url, source: url,
      }, { label: source, actor: { kind: "system", name: actor }, project: "no-local-directory", at: w.clock.now.toISOString() });
      await w.store.updateTask(task.id, { definition: DEFINITION }, { kind: "system", name: "triage" });
      await w.store.act(task.id, "go");
      const runner = runnerFor(w, { slackAutoSend: true });

      expect((await runner.tick()).localStarted).toEqual([task.identifier]);
      await runner.settleLocal();

      expect(JSON.parse(runLocalText.mock.calls[0]![0])).toMatchObject({
        text: QUOTE, requirements: expect.stringContaining("要点が分かる"),
      });
      expect(runLocalText.mock.calls[0]![0]).not.toContain(url);
      expect(readLocalBrowserPage).not.toHaveBeenCalled();
      expect(await w.store.getTask(task.id)).toMatchObject({
        state: { name: "In Review" }, output: { body: DRAFT }, effects: [],
      });
      expect((await w.store.getTask(task.id))?.output).toEqual({ body: DRAFT });
      expect(w.fakes.herdr().tabs).toEqual([]);
    },
  );

  it("reads the exact allowlisted page after claiming, then submits an answer and cites its URL", async () => {
    const w = await world();
    const task = await browserTask(w);
    const runner = runnerFor(w);
    readLocalBrowserPage.mockImplementation(async () => {
      expect((await w.store.getTask(task.id))?.state.name).toBe("In Progress");
      return { url: URL, text: PAGE };
    });

    expect((await runner.tick()).localStarted).toEqual([task.identifier]);
    await runner.settleLocal();

    expect(readLocalBrowserPage).toHaveBeenCalledWith(URL, [URL]);
    expect(JSON.parse(runLocalText.mock.calls[0]![0])).toMatchObject({
      operation: "answer-browser-read", question: "受付は何時からですか？", text: PAGE,
    });
    expect(await w.store.getTask(task.id)).toMatchObject({ state: { name: "In Review" }, effects: [] });
    expect((await w.store.listEvents(task.id)).find((event) => event.type === "submitted")?.body).toContain(URL);
    expect(w.fakes.herdr().tabs).toEqual([]);
  });

  it("does not fetch or hand an unallowlisted Browser-Read URL to a pane", async () => {
    const w = await world();
    const task = await browserTask(w, { description: "Browser-Read: https://example.com/other" });
    const runner = runnerFor(w);

    expect((await runner.tick()).skipped).toContainEqual({ task: task.identifier, reason: "launch_failed" });
    expect(readLocalBrowserPage).not.toHaveBeenCalled();
    expect(runLocalText).not.toHaveBeenCalled();
    expect(w.fakes.herdr().tabs).toEqual([]);
  });

  it("uses the task title and bounded plain-text requirements when no question follows the URL", async () => {
    const w = await world();
    const task = await browserTask(w, { description: "Browser-Read: " + URL });
    const runner = runnerFor(w);

    expect((await runner.tick()).localStarted).toEqual([task.identifier]);
    await runner.settleLocal();

    expect(JSON.parse(runLocalText.mock.calls[0]![0])).toMatchObject({
      question: task.title, requirements: expect.stringContaining("要点が分かる"), text: PAGE,
    });
  });

  it("fails closed when the declared allowlist is not an array", async () => {
    const w = await world();
    const task = await browserTask(w);
    const malformedConfig = { localBrowserUrls: URL } as unknown as Partial<RunnerOptions>;
    const runner = runnerFor(w, malformedConfig);

    expect((await runner.tick()).skipped).toContainEqual({ task: task.identifier, reason: "launch_failed" });
    expect(readLocalBrowserPage).not.toHaveBeenCalled();
    expect(runLocalText).not.toHaveBeenCalled();
    expect(w.fakes.herdr().tabs).toEqual([]);
  });

  it("holds a failed read and lets the person deliberately convert it to a pane task", async () => {
    const w = await world();
    const task = await browserTask(w);
    const alerts: string[] = [];
    const runner = runnerFor(w, { onAlert: (message) => alerts.push(message) });
    readLocalBrowserPage.mockRejectedValueOnce(new Error("could not read"));

    await runner.tick();
    await runner.settleLocal();
    expect((await w.store.getTask(task.id))?.state.name).toBe("Backlog");
    expect(alerts.join("\n")).toMatch(/Browser-Read:.*担当/);
    expect(runLocalText).not.toHaveBeenCalled();
    expect(w.fakes.herdr().tabs).toEqual([]);

    await w.store.updateTask(task.id, { description: "受付の時間を確認してください。", delegate: "claude-code" });
    await w.store.move(task.id, "Todo");
    expect((await runner.tick()).started.map((run) => run.task)).toEqual([task.identifier]);
    expect(readLocalBrowserPage).toHaveBeenCalledTimes(1);
  });

  it("keeps Browser-Read on the existing pane route when neither local option is configured", async () => {
    const w = await world();
    const task = await browserTask(w);
    const runner = runnerFor(w, { localBrowserUrls: undefined, localTextModel: undefined, localReplyDrafts: undefined });

    expect((await runner.tick()).started.map((run) => run.task)).toEqual([task.identifier]);
    expect(readLocalBrowserPage).not.toHaveBeenCalled();
    expect(runLocalText).not.toHaveBeenCalled();
  });

  it.each([
    ["draft-email-reply", "To: someone@example.com", "reply draft"],
    ["answer-browser-read", "See https://example.org/other", "untrusted data"],
  ])("keeps the %s model call tool-free and rejects linked or addressed output", async (operation, content, prompt) => {
    const post = vi.fn(async (path: string, _body: object) => {
      if (path === "show") return { capabilities: ["completion"] };
      return { done: true, done_reason: "stop", message: { content } };
    });
    await expect(generate(JSON.stringify({ operation, text: QUOTE }), "example:small", post)).rejects.toThrow("local result contains an address");
    expect(post).toHaveBeenCalledTimes(2);
    const [, request] = post.mock.calls[1]!;
    expect(request).not.toHaveProperty("tools");
    expect(request).toMatchObject({ messages: [
      { role: "system", content: expect.stringContaining(prompt) },
      { role: "user", content: expect.stringContaining(QUOTE) },
    ] });
  });
});
