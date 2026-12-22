// While the Chief of Staff's herdr tab is open, what you say in the Inbox or on Slack is typed into its chat and answered
// there (one conversation, answered once). Busy: it waits and says so. No tab: `claude -p` answers as before.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createRunner, createChiefOfStaff } from "../src/index.ts";
import { loadDecisions } from "../src/chief-of-staff-cases.ts";
import { onWindowPermission, onWindowPrompt, onWindowSession, onWindowStop, onWindowTool, chiefOfStaffHookCommand } from "../src/chief-of-staff-window.ts";
import type { AgentStatus } from "./fakes.ts";
import { mkProject, world, type World } from "./support.ts";

const MIN = 60_000;
const stateDir = (w: World) => `${w.fakes.root}/state`;
const env = (w: World) => ({ ...w.fakes.env, SWARM_BOARD_DB: w.dbPath });
const chiefOfStaff = (w: World) => createChiefOfStaff({ store: w.store, org: "EX", env: env(w), stateDir: stateDir(w), now: () => w.clock.now });
const headless = (w: World) => w.fakes.calls("claude").filter((c) => c.args.includes("-p") && c.args.at(-1)!.includes("The human says"));
const typed = (w: World) => w.fakes.calls("herdr").filter((c) => c.args[0] === "agent" && c.args[1] === "prompt");
const said = async (w: World) => (await w.store.listOrgMessages(w.org.id)).map((m) => `${m.author}: ${m.body}`);
const youSay = (w: World, body: string) => w.store.addOrgMessage(w.org.id, { author: "you", body });
const stop = (w: World, text: string) => onWindowStop(w.store, stateDir(w), "EX", { last_assistant_message: text }, { env: env(w), now: () => w.clock.now });

/** The Chief of Staff's tab as the runner opens it, with its chat up. Returns its pane. */
async function openTab(w: World, status: AgentStatus = "idle", started = true): Promise<string> {
  mkProject(w.home, "src", "legal-app");
  w.fakes.seedHerdr({ workspaces: [{ workspace_id: "w3", label: "swarm-board" }], tabs: [{ tab_id: "w3:t1", workspace_id: "w3", label: "mine" }] });
  await createRunner({ store: w.store, org: "EX", env: env(w), stateDir: stateDir(w), now: () => w.clock.now, chiefOfStaffTab: true }).tick();
  const { pane } = JSON.parse(readFileSync(`${stateDir(w)}/chief-of-staff/chat/EX-tab.json`, "utf8")) as { pane: string };
  w.fakes.setAgent(pane, "claude", status);
  w.fakes.setProcess(pane, ["claude", ...w.fakes.calls("claude").find((c) => c.args.includes("Chief of Staff EX"))!.args]);
  if (started) onWindowSession(stateDir(w), "EX", "start", { session_id: "chat-1" });
  return pane;
}

/** What the chat's UserPromptSubmit hook gets for the line the runner typed. */
const receive = (w: World, i = -1) => onWindowPrompt(w.store, stateDir(w), "EX", { prompt: typed(w).at(i)!.args[3]! });
const context = (out: Awaited<ReturnType<typeof receive>>) => (out && !("decision" in out) ? out.hookSpecificOutput.additionalContext : "");

describe("the Chief of Staff's tab is open: it answers the Inbox and Slack", () => {
  it("types the message into the chat instead of calling claude -p, and the answer joins the conversation once", async () => {
    const w = await world();
    const pane = await openTab(w);
    await youSay(w, "EX-1 はどうなってる?");

    await chiefOfStaff(w).catchUp();
    expect(typed(w).map((c) => c.args.slice(2))).toEqual([[pane, "[Inbox/Slack] EX-1 はどうなってる?"]]);

    await receive(w);
    await stop(w, "EX-1 は In Review です。");
    await chiefOfStaff(w).catchUp();

    expect(await said(w)).toEqual(["you: EX-1 はどうなってる?", "chief-of-staff: EX-1 は In Review です。"]);
    expect(headless(w)).toEqual([]);
    expect(typed(w)).toHaveLength(1);
  });

  it("gives the chat the other windows' lines as context, without the message itself or the ones still queued", async () => {
    const w = await world();
    await openTab(w);
    await w.store.addOrgMessage(w.org.id, { author: "chief-of-staff", body: "朝の報告" });
    await youSay(w, "一つ目の依頼");
    await youSay(w, "二つ目の依頼");
    await chiefOfStaff(w).catchUp();

    const ctx = context(await receive(w));

    expect(ctx).toContain("朝の報告");
    expect(ctx).not.toContain("一つ目の依頼");
    expect(ctx).not.toContain("二つ目の依頼");
    expect(ctx).toContain("ROUTE:");
  });

  it("accepts an Inbox message Claude Code wraps as pasted content", async () => {
    const w = await world();
    await openTab(w);
    const s = chiefOfStaff(w);
    await youSay(w, "見てください");
    await s.catchUp();

    const prompt = `<pasted_content id="1234">\n${typed(w)[0]!.args[3]}\n</pasted_content id="1234">`;
    expect(context(await onWindowPrompt(w.store, stateDir(w), "EX", { prompt }))).toContain("ROUTE:");
    await stop(w, "見ました。");
    expect(await onWindowPrompt(w.store, stateDir(w), "EX", { prompt })).toMatchObject({ decision: "block" });
    expect(await said(w)).toEqual(["you: 見てください", "chief-of-staff: 見ました。"]);
  });

  it("does not let a claude -p run on a ledger change see the message the chat is answering", async () => {
    const w = await world();
    await openTab(w);
    await youSay(w, "これは pane が答える");
    await chiefOfStaff(w).catchUp();
    await w.store.createTask(w.org.id, { title: "x" });

    await chiefOfStaff(w).onLedgerChange();

    // The quick answer saw it first, before handing it to the chat; the ledger change's run does not.
    const calls = w.fakes.calls("claude").filter((c) => c.args.includes("-p") && !c.args.includes("claude-haiku-5-5"));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.args.at(-1)!.includes("これは pane が答える"))).toEqual([]);
  });

  it("files the new request the chat routes (a Triage task with your words) and logs the decision", async () => {
    const w = await world();
    await openTab(w);
    const m = await youSay(w, "請求書の雛形を作って");
    await chiefOfStaff(w).catchUp();
    await receive(w);

    await stop(w, '起票します。\nROUTE: {"kind":"new_task","title":"請求書の雛形を作る","project":"legal-app"}');

    const task = (await w.store.listTasks(w.org.id)).find((t) => t.title === "請求書の雛形を作る")!;
    expect(task).toMatchObject({ project: "legal-app", description: "請求書の雛形を作って", state: { name: "Triage" } });
    const reply = (await w.store.listOrgMessages(w.org.id)).at(-1)!;
    expect(reply).toMatchObject({ body: "起票します。", refs: [task.identifier] });
    expect(loadDecisions(stateDir(w), "EX").at(-1)).toMatchObject({ trigger: { kind: "message", seq: m.seq }, route: { kind: "new_task" }, routedTo: task.identifier });
  });

  it("passes your words to the task the chat routes to", async () => {
    const w = await world();
    const t = await w.todo();
    await openTab(w);
    await youSay(w, "宛先は法務で");
    await chiefOfStaff(w).catchUp();
    await receive(w);

    await stop(w, `${t.identifier} に渡しました。\nROUTE: {"kind":"task","task":"${t.identifier}"}`);

    const comment = (await w.store.listEvents(t.id)).filter((e) => e.type === "comment").at(-1)!;
    expect(comment).toMatchObject({ body: "宛先は法務で", actor: { kind: "human", name: "you" } });
    expect((await w.store.listOrgMessages(w.org.id)).at(-1)!.body).toBe(`${t.identifier} に渡しました。`);
  });

  it("notes a claim that nothing written backs, and counts the sb chief-of-staff acts of that turn", async () => {
    const w = await world();
    const t = await w.todo({ priority: 4 });
    await openTab(w);
    await youSay(w, `${t.identifier} 今すぐ進めて`);
    await chiefOfStaff(w).catchUp();
    await receive(w);
    const call = w.fakes.calls("claude").find((c) => c.args.includes("Chief of Staff EX"))!.env.SWARM_BOARD_CHIEF_OF_STAFF_CALL!;
    execFileSync(`${stateDir(w)}/bin/sb`, ["chief-of-staff", "now", t.identifier, "--said", "今すぐ進めて"], {
      env: { ...process.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_ORG: "EX", SWARM_BOARD_CHIEF_OF_STAFF_CALL: call },
      stdio: "pipe",
    });
    await stop(w, "先頭に出しました。");
    expect(loadDecisions(stateDir(w), "EX").at(-1)!.acts).toEqual([expect.objectContaining({ command: "now" })]);

    await youSay(w, "ついでに優先度も上げて");
    await chiefOfStaff(w).catchUp();
    await receive(w);
    await stop(w, "上げました。");

    expect((await w.store.listOrgMessages(w.org.id)).at(-1)!.body).toContain("確認できていません");
  });

  it("refuses, during an Inbox turn, everything claude -p would refuse, instead of asking in the unwatched pane", async () => {
    const w = await world();
    await openTab(w);
    await youSay(w, "見て");
    await chiefOfStaff(w).catchUp();
    const tool = (command: string) => onWindowTool(stateDir(w), "EX", { tool_name: "Bash", tool_input: { command } });
    // Your own turn in the tab (auto mode): one plain sb command at a time, and nothing else in the shell.
    expect(tool("sb tasks create --title x")).toBeNull();
    expect(tool(`sb tasks go EX-1 --comment "ok; 進めて"`)).toBeNull();
    for (const command of ["sb tasks list; rm -rf /tmp/x", 'sb tasks get "$(id)"', "sb tasks list > f", "cat /etc/hosts", "git push", "sbx tasks list", "sb allow EX-1", "sb judgment apply x", "sb tasks delete EX-1"]) {
      expect(tool(command), command).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    }
    expect(onWindowPermission(stateDir(w), "EX")).toBeNull();
    // The refusal names the character the shell would act on, even inside double quotes.
    const why = (command: string) => tool(command)!.hookSpecificOutput.permissionDecisionReason;
    expect(why('sb tasks get EX-1 "see `id` here"')).toContain("原因の文字: `(二重引用符の中");
    expect(why("sb tasks list | head")).toContain("原因の文字: |");

    await receive(w);

    expect(tool("sb tasks get EX-1 --json")).toBeNull();
    expect(tool(`sb chief-of-staff comment EX-1 --body "a; b | c" --said '見て'`)).toBeNull();
    for (const command of ["sb tasks create --title x", "sb tasks go EX-1", "sb tasks list; rm -rf /tmp/x", 'sb tasks get "$(id)"', "sb tasks list > f", "cat f"]) {
      expect(tool(command), command).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    }
    expect(onWindowPermission(stateDir(w), "EX")).toMatchObject({ hookSpecificOutput: { decision: { behavior: "deny" } } });

    await stop(w, "見ました。");
    expect(tool("sb tasks create --title x")).toBeNull();
  });
});

describe("an Inbox turn stays restricted until the chat itself ends it", () => {
  it("also after the runner gave up on it (herdr unreachable while the chat still works)", async () => {
    const w = await world();
    await openTab(w);
    const s = chiefOfStaff(w);
    await youSay(w, "調べて");
    await s.catchUp();
    await receive(w);

    w.fakes.reply("herdr", "pane get", { exitCode: 1 });
    await s.catchUp();
    w.clock.advance(2 * MIN);
    await s.catchUp();
    expect((await said(w)).at(-1)).toContain("もう一度");

    expect(onWindowPermission(stateDir(w), "EX")).not.toBeNull();
    expect(onWindowTool(stateDir(w), "EX", { tool_name: "Bash", tool_input: { command: "sb tasks go EX-1" } })).not.toBeNull();
    await stop(w, "遅れて答えました。");
    expect(onWindowPermission(stateDir(w), "EX")).toBeNull();
  });

  it("until your own next line, or the session ends", async () => {
    const w = await world();
    await openTab(w);
    await youSay(w, "調べて");
    await chiefOfStaff(w).catchUp();
    await receive(w);
    await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: "自分で打った" });
    expect(onWindowPermission(stateDir(w), "EX")).toBeNull();

    await stop(w, "はい");
    await youSay(w, "もう一度");
    await chiefOfStaff(w).catchUp();
    await receive(w);
    onWindowSession(stateDir(w), "EX", "end", { session_id: "chat-1", reason: "clear" });
    expect(onWindowPermission(stateDir(w), "EX")).toBeNull();
  });
});

describe("the tab is busy: the message waits", () => {
  for (const [status, word] of [["working", "作業中"], ["blocked", "許可待ち"]] as const) {
    it(`types nothing into a ${status} pane, says so once, and sends it when the pane is free`, async () => {
      const w = await world();
      const pane = await openTab(w, status);
      await youSay(w, "急ぎの件");

      await chiefOfStaff(w).catchUp();
      await chiefOfStaff(w).catchUp();

      expect(typed(w)).toEqual([]);
      expect(headless(w)).toEqual([]);
      const notices = (await w.store.listOrgMessages(w.org.id)).filter((m) => m.author === "chief-of-staff");
      expect(notices).toHaveLength(1);
      expect(notices[0]!.body).toContain(word);

      w.fakes.setAgent(pane, "claude", "idle");
      await chiefOfStaff(w).catchUp();
      expect(typed(w).map((c) => c.args[3])).toEqual(["[Inbox/Slack] 急ぎの件"]);
    });
  }

  it("sends queued messages one at a time, oldest first", async () => {
    const w = await world();
    await openTab(w);
    await youSay(w, "一つ目");
    await youSay(w, "二つ目");

    await chiefOfStaff(w).catchUp();
    await chiefOfStaff(w).catchUp();
    expect(typed(w).map((c) => c.args[3])).toEqual(["[Inbox/Slack] 一つ目"]);

    await receive(w);
    await stop(w, "一つ目の答え");
    await chiefOfStaff(w).catchUp();
    expect(typed(w).map((c) => c.args[3])).toEqual(["[Inbox/Slack] 一つ目", "[Inbox/Slack] 二つ目"]);
  });

  it("does not paste a queued message another runner has already answered", async () => {
    const w = await world();
    const pane = await openTab(w);
    let selected!: () => void;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { selected = resolve; });
    const resume = new Promise<void>((resolve) => { release = resolve; });
    const inbox = w.store.inboxQueue;
    vi.spyOn(w.store, "inboxQueue").mockImplementationOnce(async (orgId) => {
      selected();
      await resume;
      return inbox(orgId);
    });
    await youSay(w, "届けて");
    const sending = chiefOfStaff(w).catchUp();
    await Promise.race([ready, sending.then(() => { throw new Error("The pane was not selected"); })]);
    try {
      w.fakes.setAgent(pane, null);
      await chiefOfStaff(w).catchUp();
      w.fakes.setAgent(pane, "claude", "idle");
    } finally {
      release();
      await sending;
    }
    expect(headless(w)).toHaveLength(1);
    expect(typed(w)).toEqual([]);
  });

  it("saves a collided draft and answers through the Inbox until you submit your own line", async () => {
    const w = await world();
    await openTab(w);
    const s = chiefOfStaff(w);
    await youSay(w, "届けて");
    await s.catchUp();

    const draft = "書きかけの入力".repeat(500);
    const mixed = `${draft}\n\n<pasted_content id="1234">\n[Inbox/Slack] 届けて\n</pasted_content id="1234">\n入力の続き`;
    const out = await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: mixed });

    expect(out).toMatchObject({
      decision: "block",
      hookSpecificOutput: { suppressOriginalPrompt: true },
    });
    expect(JSON.stringify(out)).not.toContain(draft);
    const dir = `${stateDir(w)}/chief-of-staff/pane/EX`;
    const saved = readdirSync(dir).filter((name) => name.endsWith(".txt"));
    expect(saved).toHaveLength(1);
    expect(readFileSync(`${dir}/${saved[0]}`, "utf8")).toBe(draft + "入力の続き");
    expect(await said(w)).toEqual(["you: 届けて"]);

    await youSay(w, "次の依頼");
    await s.catchUp();
    await s.catchUp();
    expect(typed(w)).toHaveLength(1);
    expect(headless(w)).toHaveLength(2);

    await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: "復元した入力を送ります" });
    await stop(w, "確認しました。");
    await youSay(w, "もう一つ依頼");
    await s.catchUp();
    expect(typed(w).map((c) => c.args[3])).toEqual(["[Inbox/Slack] 届けて", "[Inbox/Slack] もう一つ依頼"]);
  });

  it("blocks a mixed prompt even when it cannot save the collision state", async () => {
    const w = await world();
    await openTab(w);
    await youSay(w, "届けて");
    await chiefOfStaff(w).catchUp();
    mkdirSync(`${stateDir(w)}/chief-of-staff/pane/EX/draft-pending`);

    const out = await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: "書きかけ[Inbox/Slack] 届けて" });
    expect(out).toMatchObject({ decision: "block" });
    expect(out).not.toHaveProperty("hookSpecificOutput.suppressOriginalPrompt");
    expect(await said(w)).toEqual(["you: 届けて"]);
  });

  it("says it is not answering when you type in the tab before the Inbox turn ends", async () => {
    const w = await world();
    await openTab(w);
    await youSay(w, "長い調べもの");
    await chiefOfStaff(w).catchUp();
    await receive(w);

    // Esc, then a line of your own: no Stop came for the Inbox turn.
    await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: "やっぱりこっち" });
    await stop(w, "こっちの答え");

    const lines = await said(w);
    expect(lines.filter((l) => l.includes("中断"))).toHaveLength(1);
    expect(lines.slice(-2)).toEqual(["you: やっぱりこっち", "chief-of-staff: こっちの答え"]);
  });
});

describe("no usable tab: claude -p answers as before", () => {
  const answeredHeadless = async (w: World) => {
    await youSay(w, "いる?");
    await chiefOfStaff(w).catchUp();
    expect(headless(w)).toHaveLength(1);
    expect(typed(w)).toEqual([]);
  };

  it("with no tab at all", async () => {
    await answeredHeadless(await world());
  });

  it("when the tab was closed", async () => {
    const w = await world();
    w.fakes.closePane(await openTab(w));
    await answeredHeadless(w);
  });

  it("when the chat exited (the pane is a shell: typing there would run the words)", async () => {
    const w = await world();
    w.fakes.setAgent(await openTab(w), null);
    await answeredHeadless(w);
  });

  it("when another claude took the pane over after the chat ended", async () => {
    const w = await world();
    await openTab(w);
    onWindowSession(stateDir(w), "EX", "end", { session_id: "chat-1", reason: "prompt_input_exit" });
    await answeredHeadless(w);
  });

  it("when the chat died without saying so and another claude runs in the pane", async () => {
    const w = await world();
    w.fakes.setProcess(await openTab(w), ["claude", "--model", "opus"]);
    await answeredHeadless(w);
  });

  it("keeps using the tab after /clear", async () => {
    const w = await world();
    await openTab(w);
    onWindowSession(stateDir(w), "EX", "end", { session_id: "chat-1", reason: "clear" });
    onWindowSession(stateDir(w), "EX", "start", { session_id: "chat-2" });
    await youSay(w, "いる?");
    await chiefOfStaff(w).catchUp();
    expect(typed(w)).toHaveLength(1);
  });

  it("when the tab was opened before this version (its chat never reported in)", async () => {
    const w = await world();
    await openTab(w, "idle", false);
    await answeredHeadless(w);
  });

  it("when herdr is not there", async () => {
    const w = await world();
    await openTab(w);
    w.fakes.reply("herdr", "pane get", { exitCode: 1 });
    await answeredHeadless(w);
  });

  it("does not give up on an Inbox turn over one failed look at herdr", async () => {
    const w = await world();
    await openTab(w);
    const s = chiefOfStaff(w);
    await youSay(w, "調べて");
    await s.catchUp();
    await receive(w);

    w.fakes.reply("herdr", "pane get", { exitCode: 1 });
    await s.catchUp();
    await stop(w, "調べました。");

    expect(await said(w)).toEqual(["you: 調べて", "chief-of-staff: 調べました。"]);
  });

  it("when the typed line never reaches the chat; a late arrival is then blocked", async () => {
    const w = await world();
    await openTab(w);
    const s = chiefOfStaff(w);
    await youSay(w, "届かない");
    await s.catchUp();

    w.clock.advance(2 * MIN);
    await s.catchUp();

    expect(headless(w)).toHaveLength(1);
    expect(await receive(w)).toMatchObject({ decision: "block" });
  });

  it("answers what was waiting when the tab goes away", async () => {
    const w = await world();
    const pane = await openTab(w, "working");
    const s = chiefOfStaff(w);
    await youSay(w, "待っていた件");
    await s.catchUp();

    w.fakes.closePane(pane);
    await s.catchUp();

    expect(headless(w)).toHaveLength(1);
    expect(headless(w)[0]!.args.at(-1)).toContain("待っていた件");
  });

  it("asks you to send it again when the tab closes in the middle of the answer", async () => {
    const w = await world();
    const pane = await openTab(w);
    const s = chiefOfStaff(w);
    await youSay(w, "途中で閉じる");
    await s.catchUp();
    await receive(w);

    w.fakes.closePane(pane);
    await s.catchUp();
    w.clock.advance(2 * MIN);
    await s.catchUp();

    expect((await said(w)).at(-1)).toContain("もう一度");
    expect(headless(w)).toEqual([]);
  });
});

describe("the tab's hooks", () => {
  it("the hook command denies a permission during an Inbox turn", async () => {
    const w = await world();
    await openTab(w);
    await youSay(w, "見て");
    await chiefOfStaff(w).catchUp();
    await receive(w);
    const [node, bin] = chiefOfStaffHookCommand("permission");
    const out = execFileSync(node!, [bin!, "permission"], { env: { ...process.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_ORG: "EX", SWARM_BOARD_STATE_DIR: stateDir(w) }, input: "{}" }).toString();
    expect(JSON.parse(out).hookSpecificOutput.decision.behavior).toBe("deny");
  });
});
