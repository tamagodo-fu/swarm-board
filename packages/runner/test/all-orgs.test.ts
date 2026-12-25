// One Chief of Staff over every org (ALL), the same whether the orgs share a ledger or have one each. What it does for a
// message is written in the ledger of the org it is about. An org's own conversation (its Slack DM) is answered by a run
// that sees that org only.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { addChatFile, chatOrgDir, readChiefOfStaffOrder } from "@swarm-board/cli";
import { ALL_ORGS } from "@swarm-board/core";
import { createChiefOfStaff } from "../src/index.ts";
import { onWindowPrompt, onWindowStop } from "../src/chief-of-staff-window.ts";
import { board, DEF, KEYS, layouts, mkProject, valuesOf, type Board } from "./support.ts";

const SB = join(import.meta.dirname, "../../cli/src/bin.ts");
const RUNNER = join(import.meta.dirname, "../bin/sb-runner.ts");
const SRC = [{ url: "https://example.com/source", title: "source" }];

const chief = (b: Board, org: string = ALL_ORGS, extra: Partial<Parameters<typeof createChiefOfStaff>[0]> = {}) =>
  createChiefOfStaff({ store: b.store, org, env: b.env, stateDir: b.stateDir, fallback: null, ...extra });
/** Every `claude -p` answers this (the quick answer hands the message on). */
const reply = (b: Board, r: object) =>
  b.fakes.reply("claude", "-p", {
    stdout: JSON.stringify({ type: "result", session_id: "s1", result: JSON.stringify({ escalate: true, order: [], say: "", route: { kind: "none" }, ...r }) }),
  });
const said = (b: Board, key: string) => b.inFile(key, async (s) => (await s.listOrgMessages((await s.getOrg(key))!.id)).map((m) => `${m.author}: ${m.body}`));
const comments = (b: Board, id: string) =>
  b.inFile(id.split("-")[0]!, async (s) => (await s.listEvents((await s.getTask(id))!.id)).filter((e) => e.type === "comment").map((e) => e.body));
const titles = (b: Board, key: (typeof KEYS)[number]) => b.inFile(key, async (s) => (await s.listTasks(b.orgs[key].id)).map((t) => t.title));
const lastCall = (b: Board) => b.fakes.calls("claude").at(-1)!;

describe.each(layouts)("one Chief of Staff over every org: %s", (layout) => {
  it("knows every org and what waits in all of them, and answers in the one conversation", async () => {
    const b = await board(layout);
    await b.store.addOrgMessage(b.orgs.FX.id, { author: "chief-of-staff", body: "FX-1 の worker を起こしました" });
    await b.store.addOrgMessage(b.all.id, { author: "you", body: "いま何がある?" });
    reply(b, { say: "EX-1 と GX-1 が待っています" });

    await chief(b).catchUp();

    const call = lastCall(b);
    const prompt = call.args.at(-1)!;
    for (const key of KEYS) expect(prompt).toContain(`${key} (Org ${key})`);
    for (const key of KEYS) expect(prompt).toContain(`${key} secret report`);
    // What an org's own ledger holds of the conversation is part of it.
    expect(prompt).toContain("FX-1 の worker を起こしました");
    expect(call.env.SWARM_BOARD_ORG).toBe(ALL_ORGS);
    expect(await said(b, ALL_ORGS)).toEqual(["you: いま何がある?", "chief-of-staff: EX-1 と GX-1 が待っています"]);
    expect(await said(b, "EX")).toEqual([]);
  });

  it("passes a message to a task of any org, in that org's ledger only", async () => {
    const b = await board(layout);
    await b.store.addOrgMessage(b.all.id, { author: "you", body: "FX の資料は表紙を直して" });
    reply(b, { say: "FX-1 に渡しました", route: { kind: "task", task: "FX-1" } });

    await chief(b).catchUp();

    expect(await comments(b, "FX-1")).toEqual(["FX の資料は表紙を直して"]);
    expect(await comments(b, "EX-1")).toEqual([]);
    expect(await comments(b, "GX-1")).toEqual([]);
  });

  it("files a new task in the org the route names, and none when it names none", async () => {
    const b = await board(layout);
    await b.store.addOrgMessage(b.all.id, { author: "you", body: "GX の請求書を作って" });
    reply(b, { say: "起票します", route: { kind: "new_task", org: "GX", title: "請求書を作る" } });
    await chief(b).catchUp();
    expect(await titles(b, "GX")).toContain("請求書を作る");
    expect(await titles(b, "EX")).toEqual(["EX secret report"]);

    await b.store.addOrgMessage(b.all.id, { author: "you", body: "見積もりを作って" });
    reply(b, { say: "起票します", route: { kind: "new_task", title: "見積もりを作る" } });
    await chief(b).catchUp();
    for (const key of KEYS) expect(await titles(b, key)).not.toContain("見積もりを作る");
    expect((await said(b, ALL_ORGS)).at(-1)).toContain("起票していません");
  });

  it("is told of each org's agents and start line", async () => {
    const b = await board(layout);
    mkdirSync(join(b.stateDir, "queue"));
    writeFileSync(join(b.stateDir, "queue", "GX.json"), JSON.stringify({ org: "GX", at: "2026-11-22T09:00:00.000Z", maxConcurrent: 4, running: [], waiting: [] }));
    await b.store.createTask(b.orgs.GX.id, { title: "GX next", state: "Todo", definition: DEF, attachments: SRC });
    await b.store.addOrgMessage(b.all.id, { author: "you", body: "動いてる?" });
    reply(b, { say: "はい" });

    await chief(b, ALL_ORGS, { arrangeInbox: true }).catchUp();

    const prompt = lastCall(b).args.at(-1)!;
    expect(prompt).toContain("GX-2 GX next");
    expect(prompt).toContain('"GX":{"agents":{"running":0,"max":4},"todo":1}');
  });

  it("orders the Inbox of all orgs in one order", async () => {
    const b = await board(layout);
    reply(b, { order: ["GX-1", "EX-1", "FX-1"] });
    await chief(b, ALL_ORGS, { arrangeInbox: true }).onLedgerChange();
    expect(readChiefOfStaffOrder(b.stateDir, ALL_ORGS)).toMatchObject({ order: ["GX-1", "EX-1", "FX-1"], arranged: true });
  });

  it("gives a later turn what was said since, not what its session already has", async () => {
    const b = await board(layout);
    await b.store.addOrgMessage(b.all.id, { author: "you", body: "最初の話" });
    reply(b, { say: "最初の答え" });
    await chief(b).catchUp();
    await b.store.addOrgMessage(b.orgs.EX.id, { author: "chief-of-staff", body: "EX の runner の知らせ" });
    await onWindowPrompt(b.store, b.stateDir, ALL_ORGS, { prompt: "tab で話したこと" });
    await b.store.addOrgMessage(b.all.id, { author: "you", body: "次の話" });
    await chief(b).catchUp();

    const prompt = lastCall(b).args.at(-1)!;
    expect(prompt).toContain("EX の runner の知らせ");
    expect(prompt).toContain("tab で話したこと");
    expect(prompt).not.toContain("最初の答え");
  });

  it("acts through sb in the ledger of the task's org; what makes a task needs --org", async () => {
    const b = await board(layout);
    const call = join(b.stateDir, "call");
    mkdirSync(call);
    writeFileSync(join(call, "said.txt"), "FX-1 を急ぎにして。GX でページを開いて。これ FX-1 に使って");
    const sb = (...args: string[]) =>
      promisify(execFile)(process.execPath, [SB, "chief-of-staff", ...args], { env: { ...b.env, SWARM_BOARD_ORG: ALL_ORGS, SWARM_BOARD_CHIEF_OF_STAFF_CALL: call } });

    await sb("priority", "FX-1", "urgent", "--said", "FX-1 を急ぎにして");
    expect(await b.inFile("FX", async (s) => (await s.getTask("FX-1"))!.priority)).toBe(1);

    await expect(sb("delegate", "--title", "ページを開く", "--said", "ページを開いて")).rejects.toMatchObject({ stderr: expect.stringContaining("name one org") });
    await sb("delegate", "--org", "GX", "--title", "ページを開く", "--said", "ページを開いて");
    expect(await b.inFile("GX", async (s) => (await s.getTask("GX-2"))?.title)).toBe("ページを開く");

    const line = await b.store.addOrgMessage(b.all.id, { author: "you", body: "これ FX-1 に使って" });
    const file = addChatFile(b.stateDir, b.all.id, line.id, "a.txt", Buffer.from("hello"));
    await sb("attach", "FX-1", join(chatOrgDir(b.stateDir, b.all.id), line.id, file.name), "--said", "これ FX-1 に使って");
    expect((await comments(b, "FX-1")).join()).toContain("ファイルを添付: a.txt");
  });

  it("has one chat tab, in the same conversation, told once what each org's own ledger holds of it", async () => {
    const b = await board(layout);
    await b.store.addOrgMessage(b.orgs.GX.id, { author: "you", body: "GX の Slack で聞いたこと" });
    expect(JSON.stringify(await onWindowPrompt(b.store, b.stateDir, ALL_ORGS, { prompt: "FX-1 はどう?" }))).toContain("GX の Slack で聞いたこと");
    await onWindowStop(b.store, b.stateDir, ALL_ORGS, { last_assistant_message: "FX-1 はレビュー待ちです" });
    expect(await said(b, ALL_ORGS)).toEqual(["you: FX-1 はどう?", "chief-of-staff: FX-1 はレビュー待ちです"]);
    expect(JSON.stringify(await onWindowPrompt(b.store, b.stateDir, ALL_ORGS, { prompt: "わかった" }))).not.toContain("GX の Slack で聞いたこと");
  });
});

describe.each(layouts)("an org's own conversation (its Slack DM): %s", (layout) => {
  const dm = (b: Board) => chief(b, "EX", { ownOnly: true });

  it("is answered in that org's ledger by a run that is shown nothing of the others", async () => {
    const b = await board(layout);
    await b.store.addOrgMessage(b.all.id, { author: "you", body: "FX-1 と GX-1 の件" });
    await b.store.addOrgMessage(b.orgs.EX.id, { author: "you", body: "何が残ってる?" });
    reply(b, { say: "EX-1 です" });

    await dm(b).catchUp();

    expect(await said(b, "EX")).toEqual(["you: 何が残ってる?", "chief-of-staff: EX-1 です"]);
    expect(await said(b, ALL_ORGS)).toEqual(["you: FX-1 と GX-1 の件"]);
    const calls = b.fakes.calls("claude");
    expect(calls).toHaveLength(2); // the quick answer, then the Chief of Staff
    for (const call of calls) {
      expect(call.env.SWARM_BOARD_ONLY_ORG).toBe("EX");
      expect(call.args.at(-1)).not.toMatch(/FX|GX/);
      const denied = valuesOf(call.args, "--disallowedTools");
      for (const other of ["FX", "GX"]) expect(denied).toContain(`Read(/${b.stateDir}/queue/${other}.json)`);
    }
  });

  it("is not typed into a chat tab, and leaves the order of the Inbox alone", async () => {
    const b = await board(layout);
    await b.store.addOrgMessage(b.orgs.EX.id, { author: "you", body: "EX-1 を先に" });
    reply(b, { say: "はい", order: ["EX-1"] });
    await dm(b).catchUp();
    expect(b.fakes.calls("herdr")).toEqual([]);
    expect(readChiefOfStaffOrder(b.stateDir, ALL_ORGS)).toBeNull();
  });

  it("sees one org through sb", async () => {
    const b = await board(layout);
    const sb = (...args: string[]) => promisify(execFile)(process.execPath, [SB, ...args], { env: { ...b.env, SWARM_BOARD_ORG: "EX", SWARM_BOARD_ONLY_ORG: "EX" } });
    expect((await sb("tasks", "list", "--all")).stdout).toMatch(/EX-1/);
    expect((await sb("orgs", "list")).stdout).not.toMatch(/FX|GX/);
    for (const args of [["tasks", "get", "FX-1"], ["tasks", "list", "--org", "FX"], ["tasks", "list", "--org", "ALL"]]) await expect(sb(...args)).rejects.toBeTruthy();
  });
});

describe.each(layouts)("the runner of a board with several orgs: %s", (layout) => {
  const once = (b: Board, ...args: string[]) => promisify(execFile)(process.execPath, [RUNNER, "--once", ...args], { env: b.env });

  it("starts each org's tasks, opens one chat tab, and answers both conversations", async () => {
    const b = await board(layout);
    mkProject(b.home, "src", "app");
    for (const key of KEYS) await b.store.createTask(b.orgs[key].id, { title: `${key} work`, project: "app", delegate: "claude-code", state: "Todo", definition: DEF, attachments: SRC });
    await b.store.addOrgMessage(b.all.id, { author: "you", body: "全部の状況は?" });
    await b.store.addOrgMessage(b.orgs.EX.id, { author: "you", body: "EX の状況は?" });
    reply(b, { say: "見ました" });

    await once(b);

    for (const key of KEYS) expect((await b.store.getTask(`${key}-2`))!.state.name).toBe("In Progress");
    const tabs = b.fakes.herdr().tabs;
    expect(tabs.map((t) => t.label).sort()).toEqual(["Chief of Staff", "EX-2", "FX-2", "GX-2"]);
    expect(Object.fromEntries(tabs.map((t) => [t.label, t.env?.SWARM_BOARD_ORG]))).toMatchObject({ "Chief of Staff": ALL_ORGS, "FX-2": "FX" });
    expect(await said(b, ALL_ORGS)).toEqual(["you: 全部の状況は?", "chief-of-staff: 見ました"]);
    expect(await said(b, "EX")).toEqual(["you: EX の状況は?", "chief-of-staff: 見ました"]);
    expect(await said(b, "FX")).toEqual([]);
    expect(readFileSync(join(b.stateDir, "chief-of-staff", "chat", "ALL-rules.md"), "utf8")).toContain("GX (Org GX)");
  });

  it("run for one org by name, it leaves the conversation over all orgs to the runner of all", async () => {
    const b = await board(layout);
    await b.store.addOrgMessage(b.all.id, { author: "you", body: "全部の状況は?" });
    reply(b, { say: "見ました" });
    await once(b, "--org", "FX");
    expect(await said(b, ALL_ORGS)).toEqual(["you: 全部の状況は?"]);
    await once(b, "--org", ALL_ORGS);
    expect(await said(b, ALL_ORGS)).toEqual(["you: 全部の状況は?", "chief-of-staff: 見ました"]);
  });
});

describe("the runner of a machine that holds one org for another machine's board (chiefOfStaff.elsewhere)", () => {
  it("answers the org's own conversation, and opens no chat tab nor orders the Inbox", async () => {
    const b = await board("a ledger per org");
    writeFileSync(join(b.stateDir, "ledgers.json"), JSON.stringify({ orgs: { EX: "ledgers/ex.db" } }));
    b.tools("EX", { chiefOfStaff: { elsewhere: true, arrangeInbox: true } });
    await b.inFile("EX", (s) => s.addOrgMessage(b.orgs.EX.id, { author: "you", body: "EX の状況は?" }));
    reply(b, { say: "見ました", order: ["EX-1"] });
    const once = () => promisify(execFile)(process.execPath, [RUNNER, "--once"], { env: b.env });

    await once();
    await once();

    expect(await said(b, "EX")).toEqual(["you: EX の状況は?", "chief-of-staff: 見ました"]);
    expect(b.fakes.herdr().tabs.map((t) => t.label)).not.toContain("Chief of Staff");
    expect(b.fakes.calls("claude")).toHaveLength(2); // the quick answer, then the Chief of Staff: no look of its own
    expect(readChiefOfStaffOrder(b.stateDir, "EX")?.arranged).not.toBe(true);
  });
});
