// What an org has to turn on or fill in tools.json: nothing company- or person-specific is built in.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readStartQueue, startLine, startStatus } from "@swarm-board/cli";
import { chiefOfStaffOf, createRunner, createChiefOfStaff, jobsFor, type OrgConfig } from "../src/index.ts";
import { isLocalTextModel } from "../src/org-config.ts";
import { mkProject, world, type World } from "./support.ts";

async function started(w: World, extra: Partial<Parameters<typeof createRunner>[0]> = {}) {
  const stateDir = `${w.fakes.root}/state`;
  const report = await createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir, now: () => w.clock.now, ...extra }).tick();
  const dir = join(stateDir, "launch");
  const prompt = report.started.length ? readFileSync(join(dir, readdirSync(dir)[0]!), "utf8") : "";
  return { report, prompt, env: (w.fakes.herdr().tabs[0]?.["env"] ?? {}) as Record<string, string> };
}

describe("runner.localTextModel", () => {
  it.each(["example-model", "example-model:4b-q8_0", "example-model:0.1"])("accepts %s as an unqualified Ollama model name", (value) => {
    expect(isLocalTextModel(value)).toBe(true);
  });

  it.each([
    undefined, null, false, 42, "", " example-model", "example-model\n", "--example-model",
    "example-model:", "models.example.com/example-model:4b", "example-model:CLOUD", "example-model:4b-cloud",
  ])("rejects %j as a local Ollama model name", (value) => {
    expect(isLocalTextModel(value)).toBe(false);
  });
});

describe("jobsFor: off unless tools.json turns it on", () => {
  it("runs no auto close, shaping review or decisions proposal by default, whatever the org", () => {
    expect(jobsFor({})).toMatchObject({ autoClose: null, shapingReview: null, decisionsProposal: null });
  });

  it("runs each one that is enabled", () => {
    expect(jobsFor({ shapingReview: { enabled: true, hour: 11 } }).shapingReview).not.toHaveProperty("hour");
    expect(jobsFor({ autoClose: { enabled: true, limit: 3 }, shapingReview: { enabled: true, hour: 11 }, decisionsProposal: { enabled: true, model: "opus" } })).toMatchObject({
      autoClose: { limit: 3 },
      shapingReview: {},
      decisionsProposal: { model: "opus" },
    });
  });

  it("hands the Slack prefix to the Slack intake", () => {
    const jobs = jobsFor({ slack: { prefix: "Bot:" }, slackIntake: { enabled: true, userId: "U1" } });
    expect(jobs.slackIntake).toEqual({ userId: "U1", slackPrefix: "Bot:" });
  });
});

describe("a tools.json that still has the removed oneonone key", () => {
  it("is only told once that it is ignored; the other jobs run", () => {
    const jobs = jobsFor({ oneonone: { enabled: true }, autoClose: { enabled: true } } as OrgConfig);
    expect(jobs.problems).toEqual([expect.stringContaining("oneonone")]);
    expect(jobs.autoClose).not.toBeNull();
    expect(jobs).not.toHaveProperty("oneonone");
  });
});

describe("a tools.json that sets the Chief of Staff to codex", () => {
  it("is told that claude answers instead", () => {
    expect(jobsFor({ chiefOfStaff: { provider: "codex" } }).problems).toEqual([expect.stringContaining("codex")]);
    expect(jobsFor({ chiefOfStaff: { fallback: { provider: "codex" } } }).problems).toEqual([expect.stringContaining("codex")]);
    expect(jobsFor({ chiefOfStaff: { model: "opus" } }).problems).toEqual([]);
  });
});

describe("a tools.json written before the rename, under the old `secretary` key", () => {
  const old = JSON.parse('{ "secretary": { "model": "sonnet", "fallback": null } }') as OrgConfig;

  it("still sets the Chief of Staff's model", async () => {
    const w = await world();
    await createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now, ...chiefOfStaffOf(old) }).run({ kind: "event" });

    const [call] = w.fakes.calls("claude");
    expect(call!.args).toEqual(expect.arrayContaining(["--model", "sonnet"]));
    expect(call!.args).not.toContain("--fallback-model");
  });

  it("gives way to `chiefOfStaff` where both say, and is still held to claude", () => {
    expect(chiefOfStaffOf({ secretary: { model: "sonnet", fallback: null }, chiefOfStaff: { model: "opus", arrangeInbox: true } })).toEqual({ model: "opus", fallback: null, arrangeInbox: true });
    expect(jobsFor({ secretary: { provider: "codex" } }).problems).toEqual([expect.stringContaining("codex")]);
  });
});

describe("projectRoots", () => {
  it("starts a task in a project under ~/src by default", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    expect((await started(w)).report.started).toHaveLength(1);
  });

  it("looks in the folders tools.json lists, in order, instead", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    expect((await started(w, { projectRoots: ["~/work"] })).report.skipped).toEqual([expect.objectContaining({ reason: "no_project_dir" })]);

    const dir = mkProject(w.home, "work", "legal-app");
    await started(w, { projectRoots: [join(w.home, "none"), "~/work"] });
    expect(w.fakes.herdr().tabs.at(-1)).toMatchObject({ cwd: dir });
  });

  it("names the same folders in the Chief of Staff's judgement rules and in why a task waits", async () => {
    const w = await world();
    const t = await w.todo();
    const { report } = await started(w, { projectRoots: ["~/work", "~/oss"] });
    expect(report.skipped).toEqual([expect.objectContaining({ reason: "no_project_dir" })]);
    const queue = readStartQueue(`${w.fakes.root}/state`, "EX");
    expect(startLine(startStatus((await w.store.getTask(t.id))!, queue)!)).toContain("~/work and ~/oss");

    await w.store.addOrgMessage(w.org.id, { author: "you", body: "状況は?" });
    await createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, projectRoots: ["~/work"], fallback: null }).catchUp();
    const prompt = w.fakes.calls("claude").at(-1)!.args.at(-1)!;
    expect(prompt).toContain("~/work の下のファイル");
    expect(prompt).not.toContain("{roots}");
  });

  it("lets the Chief of Staff read the same folders", async () => {
    const w = await world();
    const dir = mkProject(w.home, "work", "legal-app").replace(/\/legal-app$/, "");
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "状況は?" });
    await createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, projectRoots: ["~/work"], fallback: null }).catchUp();
    const call = w.fakes.calls("claude").at(-1)!;
    expect(call.args[call.args.indexOf("--add-dir") + 1]).toBe(dir);
    expect(call.args.at(-1)).toContain("~/work の下のファイル");
  });
});

describe("decisions proposal: gbrain writing rules", () => {
  async function labelled(decisionsProposal?: boolean) {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo({ delegate: "claude-code", labels: ["decisions-proposal"] });
    return (await started(w, { decisionsProposal })).prompt;
  }

  it("are given only in an org that turned the proposal on", async () => {
    expect(await labelled()).not.toContain("gbrain sync");
    expect(await labelled(true)).toContain("gbrain sync --source default");
  });
});

describe("Slack prefix", () => {
  it("is a generic line by default and the org's own line when tools.json gives one", async () => {
    const a = await world();
    mkProject(a.home, "src", "legal-app");
    await a.todo({ delegate: "claude-code" });
    const generic = await started(a, { slackAutoSend: true });
    expect(generic.prompt).toContain("AIアシスタントによる代理の連絡です");
    expect(generic.env).not.toHaveProperty("SWARM_BOARD_SLACK_PREFIX");

    const b = await world();
    mkProject(b.home, "src", "legal-app");
    await b.todo({ delegate: "claude-code" });
    const own = await started(b, { slackAutoSend: true, slackPrefix: "Bot からの連絡です" });
    expect(own.prompt).toContain("Bot からの連絡です");
    expect(own.env).toMatchObject({ SWARM_BOARD_SLACK_PREFIX: "Bot からの連絡です" });
  });
});

describe("without a gbrain server", () => {
  it("the Chief of Staff's acts files no task and gives claude no MCP server", async () => {
    const w = await world();
    const t = await w.todo();
    await w.store.addOrgMessage(w.org.id, { author: "you", body: `${t.identifier} を今すぐ進めて` });
    w.fakes.reply("claude", "-p", {
      stdout: JSON.stringify({ type: "result", session_id: "s", result: JSON.stringify({ order: [], say: "確認しました", route: { kind: "none" } }) }),
    });
    await createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, fallback: null }).catchUp();

    const call = w.fakes.calls("claude").at(-1)!;
    expect(call.args).not.toContain("--mcp-config");
    expect(call.args.join(" ")).not.toContain("gbrain");
    expect((await w.store.listTasks(w.org.id, { includeCanceled: true })).map((x) => x.identifier)).toEqual([t.identifier]);
  });
});

describe("internalDomains", () => {
  it("is put into the scheduling procedure", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo({ delegate: "claude-code", labels: ["kind=schedule"] });
    expect((await started(w, { internalDomains: ["example.com"] })).prompt).toContain("example.com");
  });
});
