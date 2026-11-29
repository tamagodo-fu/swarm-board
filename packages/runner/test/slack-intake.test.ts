import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSlackIntake, jobsFor, run } from "../src/index.ts";
import { ensureSbShim } from "../src/runner.ts";
import { world, type World } from "./support.ts";

const URL1 = "https://example.slack.com/archives/C0AAA/p1795683600000100";
const URL2 = "https://example.slack.com/archives/D0BBB/p1795683700000200";
const ask = (url = URL1, more: object = {}) => ({
  url, status: "action", title: "佐藤さんに 30 分の打ち合わせの日程を返す", quote: "30 分ください", kind: "schedule", to: "person", ...more,
});

const USAGE = { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 5, cache_read_input_tokens: 1000 };

/** The fake claude answers the next intake runs with this. */
function slackHas(w: World, items: unknown[], more: object = {}) {
  w.fakes.reply("claude", "-p", {
    contains: "slack_search_public_and_private",
    stdout: JSON.stringify({ type: "result", result: JSON.stringify({ ok: true, items, ...more }), usage: USAGE, total_cost_usd: 0.01 }),
  });
}

function intakeFor(w: World, env = w.fakes.env, more: object = {}) {
  const alerts: string[] = [];
  const stateDir = `${w.fakes.root}/state`;
  const intake = createSlackIntake({
    store: w.store, org: "EX", env, stateDir, userId: "UTESTME", project: "hub", model: "haiku", now: () => w.clock.now, onAlert: (m) => alerts.push(m), ...more,
  });
  const tasks = () => w.store.listTasks(w.org.id, { includeCanceled: true });
  const records = () =>
    readFileSync(join(stateDir, "slack-intake", "EX.runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const prompts = () => w.fakes.calls("claude").map((c) => c.args.at(-1)!);
  const sinceOf = (prompt: string) => Number(/after "(\d+)"/.exec(prompt)![1]);
  return { intake, alerts, tasks, records, prompts, sinceOf, stateDir };
}

const MIN = 60_000;

describe("Slack intake", () => {
  it("files a message that needs the person as a Triage task with its link, quote and kind", async () => {
    const w = await world();
    slackHas(w, [ask()]);
    const { intake, tasks } = intakeFor(w);

    expect(await intake.tick()).toMatchObject({ messages: 1, filed: 1, resolved: 0 });

    const [t] = await tasks();
    expect(t).toMatchObject({
      title: "佐藤さんに 30 分の打ち合わせの日程を返す", state: { name: "Triage" }, labels: ["kind=schedule"],
      project: "hub", definition: null, drafting: true, priority: 0, initiative: null,
    });
    expect(t!.attachments).toEqual([{ url: URL1, title: "Slack", quote: "30 分ください" }]);
    expect(t!.description).toContain(URL1);
    expect(t!.description).toContain("30 分ください");
  });

  it("labels a reply request kind=reply and anything else with no label", async () => {
    const w = await world();
    slackHas(w, [ask(URL1, { kind: "reply" }), ask(URL2, { kind: null })]);
    const { intake, tasks } = intakeFor(w);

    await intake.tick();

    expect((await tasks()).map((t) => t.labels)).toEqual([["kind=reply"], []]);
  });

  it("asks for the person's mentions and DMs with read-only tools, on the cheap model", async () => {
    const w = await world();
    slackHas(w, []);
    const { intake, prompts } = intakeFor(w);

    await intake.tick();

    expect(prompts()[0]).toContain('["<@UTESTME>"]');
    expect(prompts()[0]).toContain("im,mpim");
    const args = w.fakes.calls("claude")[0]!.args;
    expect(args[args.indexOf("--model") + 1]).toBe("haiku");
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).toContain("--restricted");
    const allowed = args[args.indexOf("--allowedTools") + 1]!.split(",");
    expect(allowed.filter((t) => !/__(slack_(search|read)_|list_events$|get_event$)/.test(t))).toEqual([]);
  });

  it("makes one task however many times the same message comes back, even after it was archived", async () => {
    const w = await world();
    slackHas(w, [ask(), ask()]);
    const { intake, tasks } = intakeFor(w);
    await intake.tick();
    await w.store.act((await tasks())[0]!.id, "archive");

    w.clock.advance(15 * MIN);
    slackHas(w, [ask(`${URL1}?thread_ts=1795683600.000100&cid=C0AAA`)]);
    expect(await intake.tick()).toMatchObject({ filed: 0 });

    expect(await tasks()).toHaveLength(1);
  });

  it("does not file a URL some other task already has", async () => {
    const w = await world();
    await w.store.createTask(w.org.id, { title: "夜の検知が起票した件", attachments: [{ url: URL1, title: "Slack" }] });
    slackHas(w, [ask()]);
    const { intake, tasks } = intakeFor(w);

    await intake.tick();

    expect(await tasks()).toHaveLength(1);
  });

  it("files only a request addressed to the person, not one in a conversation they merely read", async () => {
    const w = await world();
    const url3 = "https://example.slack.com/archives/C0CCC/p1795683800000300";
    slackHas(w, [ask(URL1, { to: "other" }), ask(URL2, { to: "unclear" }), ask(url3)]);
    const { intake, tasks, alerts } = intakeFor(w);

    expect(await intake.tick()).toMatchObject({ filed: 1 });

    expect((await tasks()).map((t) => t.attachments[0]!.url)).toEqual([url3]);
    expect(alerts).toEqual([]);
  });

  it("reports an action item that does not say whom it asks, instead of filing it", async () => {
    const w = await world();
    slackHas(w, [ask(URL1, { to: undefined })]);
    const { intake, tasks, alerts } = intakeFor(w);

    await intake.tick();

    expect(await tasks()).toEqual([]);
    expect(alerts.join("\n")).toContain("unusable item");
  });

  it("tells the judge what the person is called, so a request to someone else is recognised", async () => {
    const w = await world();
    slackHas(w, []);
    const { intake, prompts } = intakeFor(w, w.fakes.env, { person: { name: "架空花子(hanako.kaku)", aliases: ["はなこ"] } });

    await intake.tick();

    expect(prompts()[0]).toContain("はなこ / 架空花子 / hanako / kaku");
  });

  it("gives the judge the addressee rule of the org's own intake.md", async () => {
    const w = await world();
    const orgs = join(w.fakes.root, "orgs");
    mkdirSync(join(orgs, "ex", "judgment"), { recursive: true });
    writeFileSync(join(orgs, "ex", "judgment", "intake.md"), "---\nname: intake\n---\n\nOWN ADDRESSEE RULE\n");
    slackHas(w, []);
    const { intake, prompts } = intakeFor(w, { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: orgs });

    await intake.tick();

    expect(prompts()[0]).toContain("OWN ADDRESSEE RULE");
    // what each "to" means does not depend on the org's file
    expect(prompts()[0]).toMatch(/"other": .*by name/);
    expect(prompts()[0]).toMatch(/"unclear": /);
  });

  it("counts a request already settled and does not file it", async () => {
    const w = await world();
    slackHas(w, [{ url: URL1, status: "resolved" }, { url: URL2, status: "none" }]);
    const { intake, tasks, records } = intakeFor(w);

    expect(await intake.tick()).toMatchObject({ messages: 2, filed: 0, resolved: 1 });

    expect(await tasks()).toEqual([]);
    expect(records()[0]).toMatchObject({ messages: 2, filed: 0, resolved: 1 });
  });

  it("leaves the ledger untouched when nothing is new, and still records the cost", async () => {
    const w = await world();
    slackHas(w, []);
    const { intake, records } = intakeFor(w);
    const before = await w.store.latestSeq(w.org.id);

    expect(await intake.tick()).toMatchObject({ messages: 0, filed: 0, resolved: 0 });

    expect(await w.store.latestSeq(w.org.id)).toBe(before);
    expect(records()).toEqual([
      expect.objectContaining({
        at: w.clock.now.toISOString(), ms: expect.any(Number), ok: true, messages: 0, filed: 0, resolved: 0,
        tokens: { input: 100, output: 20, cacheWrite: 5, cacheRead: 1000 }, costUsd: 0.01,
      }),
    ]);
  });

  it("does not move the time on a failed run, so the next good run picks the message up", async () => {
    const w = await world();
    slackHas(w, []);
    const { intake, alerts, tasks, records, prompts, sinceOf } = intakeFor(w);
    await intake.tick();
    const firstAt = w.clock.now.getTime();

    w.clock.advance(15 * MIN);
    w.fakes.reply("claude", "-p", { contains: "slack_search_public_and_private", stdout: JSON.stringify({ type: "result", result: "Slack につながりません", usage: USAGE }) });
    expect(await intake.tick()).toBeNull();
    expect(alerts.join("\n")).toContain("Slack intake failed");
    expect(records().at(-1)).toMatchObject({ ok: false, tokens: { input: 100 } });

    w.clock.advance(15 * MIN);
    slackHas(w, [ask()]);
    await intake.tick();

    const [, failed, retried] = prompts();
    expect(sinceOf(retried!)).toBe(sinceOf(failed!));
    expect(sinceOf(retried!) * 1000).toBeLessThanOrEqual(firstAt);
    expect(await tasks()).toHaveLength(1);
  });

  it("keeps reading from the same time when even the first runs fail", async () => {
    const w = await world();
    w.fakes.reply("claude", "-p", { contains: "slack_search_public_and_private", exitCode: 1 });
    const { intake, prompts, sinceOf } = intakeFor(w);

    await intake.tick();
    w.clock.advance(48 * 60 * MIN);
    await intake.tick();

    expect(sinceOf(prompts()[1]!)).toBe(sinceOf(prompts()[0]!));
  });

  it("treats a reply that says a read failed as a failed run", async () => {
    const w = await world();
    w.fakes.reply("claude", "-p", { contains: "slack_search_public_and_private", stdout: JSON.stringify({ type: "result", result: '{"ok":false,"items":[],"error":"search denied"}' }) });
    const { intake, alerts } = intakeFor(w);

    expect(await intake.tick()).toBeNull();

    expect(alerts.join("\n")).toContain("search denied");
  });

  it("refuses to call claude when ANTHROPIC_API_KEY is set", async () => {
    const w = await world();
    const { intake, alerts } = intakeFor(w, { ...w.fakes.env, ANTHROPIC_API_KEY: "sk-test" });

    expect(await intake.tick()).toBeNull();

    expect(alerts.join("\n")).toContain("ANTHROPIC_API_KEY");
    expect(w.fakes.calls("claude")).toEqual([]);
  });

  it("calls claude only after 15 minutes, whatever the day or hour", async () => {
    const w = await world();
    slackHas(w, []);
    const { intake } = intakeFor(w);
    w.clock.now = new Date("2026-11-28T18:00:00.000Z"); // Sunday 03:00 in Japan

    await intake.tick();
    w.clock.advance(14 * MIN);
    expect(await intake.tick()).toBeNull();
    w.clock.advance(MIN);
    await intake.tick();

    expect(w.fakes.calls("claude")).toHaveLength(2);
  });

  it("does not count a message again when the overlap between runs returns it", async () => {
    const w = await world();
    slackHas(w, [{ url: URL1, status: "resolved" }]);
    const { intake } = intakeFor(w);
    await intake.tick();
    w.clock.advance(15 * MIN);

    expect(await intake.tick()).toMatchObject({ messages: 0, resolved: 0 });
  });

  it("ignores a link that is not a Slack message", async () => {
    const w = await world();
    slackHas(w, [ask("https://evil.example.com/x")]);
    const { intake, tasks, alerts } = intakeFor(w);

    await intake.tick();

    expect(await tasks()).toEqual([]);
    expect(alerts).toHaveLength(1);
  });

  it("sb intake usage adds the records up by day", async () => {
    const w = await world();
    const { intake, stateDir } = intakeFor(w);
    slackHas(w, []);
    await intake.tick();
    w.clock.advance(15 * MIN);
    slackHas(w, [ask()]);
    await intake.tick();

    const env = { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_STATE_DIR: stateDir };
    const out = JSON.parse(await run(join(ensureSbShim(stateDir), "sb"), ["intake", "usage", "--org", "EX", "--json"], env));

    expect(out).toEqual([
      {
        day: "2026-11-22", source: "slack", runs: 2, failed: 0, empty: 1, messages: 1, filed: 1, resolved: 0,
        tokens: { input: 200, output: 40, cacheWrite: 10, cacheRead: 2000, total: 2250 }, costUsd: 0.02,
      },
    ]);
  });
});

describe("Slack intake: the person's own promises, markers and the old job's state", () => {
  it("also searches the person's own messages for promises (〜します / ToDo:) from the old job's Slack watermark", async () => {
    const w = await world();
    const dir = join(w.fakes.root, "old-job");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "state.json");
    writeFileSync(file, JSON.stringify({ slack_last_run_iso: "2026-11-21T10:15:16Z", processed: { slack_message_ts: ["C0AAA/1795683600.000100"] } }));
    const text = readFileSync(file, "utf8");
    slackHas(w, [ask(), ask(URL2)]);
    const { intake, tasks, prompts } = intakeFor(w, w.fakes.env, { legacyStateFile: file });

    expect(await intake.tick()).toMatchObject({ filed: 1 });

    expect(prompts()[0]).toContain('"from:<@UTESTME>"');
    expect(prompts()[0]).toContain("ToDo:");
    expect(prompts()[0]).toContain(`after "${Date.parse("2026-11-21T10:15:16Z") / 1000 - 300 | 0}"`);
    expect((await tasks()).map((t) => t.attachments[0]!.url)).toEqual([URL2]);
    expect(readFileSync(file, "utf8")).toBe(text);
  });

  it("puts no reaction on the Slack messages it filed (only the ledger remembers them)", async () => {
    const w = await world();
    slackHas(w, [ask(), { url: URL2, status: "none" }]);
    const { intake } = intakeFor(w);

    await intake.tick();

    expect(w.fakes.calls("claude").some((c) => c.args.join(" ").includes("reaction"))).toBe(false);
    expect(await w.store.listTasks(w.org.id)).toHaveLength(1);
  });

  it("does not file a Slack message that a mail task already links to (one dedup for every source)", async () => {
    const w = await world();
    await w.store.createTask(w.org.id, { title: "Gmail の通知から起票", description: `🔍 検知元: Gmail / x\n🔗 source: ${URL1}?thread_ts=1795683600.000100` });
    slackHas(w, [ask()]);
    const { intake } = intakeFor(w);

    expect(await intake.tick()).toMatchObject({ filed: 0 });
  });
});

describe("runner jobs from tools.json", () => {
  it("runs no Slack intake unless tools.json turns them on", () => {
    expect(jobsFor({})).toMatchObject({ slackIntake: null });
  });

  it("passes the settings of what is turned on", () => {
    const jobs = jobsFor(
      { slackIntake: { enabled: true, everyMs: 5, model: "haiku", userId: "U1", project: "hub" } });
    expect(jobs.slackIntake).toEqual({ everyMs: 5, model: "haiku", userId: "U1", project: "hub" });
  });

  it("turns on one intake per source listed under intake.sources, each with its own interval", () => {
    const person = { name: "本人", email: "me@example.com", github: "me-gh" };
    const jobs = jobsFor(
      {
        intake: {
          person, project: "hub", model: "sonnet", githubRepo: "acme/hub", legacyStateFile: "~/old/state.json",
          sources: { gmail: {}, github: { everyMs: 7 }, calendar: { enabled: false }, drive: { model: "haiku" } },
        },
      });

    expect(jobs.intakes).toEqual([
      { source: "gmail", person, project: "hub", model: "sonnet", githubRepo: "acme/hub", legacyStateFile: "~/old/state.json" },
      { source: "github", person, project: "hub", model: "sonnet", githubRepo: "acme/hub", legacyStateFile: "~/old/state.json", everyMs: 7 },
      { source: "drive", person, project: "hub", model: "haiku", githubRepo: "acme/hub", legacyStateFile: "~/old/state.json" },
    ]);
    expect(jobsFor({}).intakes).toEqual([]);
  });

  it("says what is missing instead of running an intake without the person or the repository", () => {
    const jobs = jobsFor({ intake: { sources: { gmail: {} } } });
    expect(jobs.intakes).toEqual([]);
    expect(jobs.problems.join("\n")).toContain("intake.person.name");

    const gh = jobsFor({ intake: { person: { name: "本人" }, sources: { github: {}, drive: {} } } });
    expect(gh.intakes.map((j) => j.source)).toEqual(["drive"]);
    expect(gh.problems.join("\n")).toContain("intake.githubRepo");
  });

  it("does not read Notion any more, and says so when tools.json still lists it", () => {
    const jobs = jobsFor({ intake: { person: { name: "本人" }, sources: { notion: {}, gmail: {} } as never } });
    expect(jobs.intakes.map((j) => j.source)).toEqual(["gmail"]);
    expect(jobs.problems.join("\n")).toContain("intake.sources.notion");
  });
});
