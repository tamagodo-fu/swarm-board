// The Chief of Staff's tab in herdr: a Claude Code chat with the same Chief of Staff as the Inbox and Slack. One
// conversation (the org's) runs through all three windows, and nobody answers the same line twice.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createRunner } from "../src/index.ts";
import { createChiefOfStaff } from "../src/chief-of-staff.ts";
import { createHerdr } from "../src/herdr.ts";
import { chatTabPath, paneState } from "../src/chief-of-staff-pane.ts";
import { holdModel } from "../src/model-limits.ts";
import { onWindowPrompt, onWindowStop, chiefOfStaffHookCommand } from "../src/chief-of-staff-window.ts";
import { mkProject, valuesOf, world, type World } from "./support.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync), readSync: vi.fn(fs.readSync) };
});

const stateDir = (w: World) => `${w.fakes.root}/state`;

function runnerFor(w: World, extra: Partial<Parameters<typeof createRunner>[0]> = {}) {
  return createRunner({
    store: w.store,
    org: "EX",
    env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath },
    stateDir: stateDir(w),
    now: () => w.clock.now,
    chiefOfStaffTab: true,
    ...extra,
  });
}

const chiefOfStaffTabs = (w: World) => w.fakes.herdr().tabs.filter((t) => t.label === "Chief of Staff");
/** The interactive claude the Chief of Staff's tab started (not a task's agent, not `claude -p`). */
const chats = (w: World) => w.fakes.calls("claude").filter((c) => c.args.includes("Chief of Staff EX"));
/** The chat's tab as the runner recorded it. */
const chatTab = (w: World) => JSON.parse(readFileSync(chatTabPath(stateDir(w), "EX"), "utf8")) as { tab: string; pane: string; sessionId: string };
/** The latest chat runs in its pane, as herdr would show it (the fake claude exits at once). */
const chatUp = (w: World) => w.fakes.setProcess(chatTab(w).pane, ["claude", ...chats(w).at(-1)!.args]);

describe("the Chief of Staff's tab runs a Claude Code chat", () => {
  it("starts the chat once, with the log in a small pane below it", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    const runner = runnerFor(w);

    await runner.tick();
    await w.todo();
    await runner.tick();

    expect(chiefOfStaffTabs(w)).toHaveLength(1);
    expect(chats(w)).toHaveLength(1);
    const opened = chiefOfStaffTabs(w)[0]!;
    expect(opened.splits).toEqual([expect.objectContaining({ direction: "down" })]);
    const log = w.fakes.calls("herdr").find((c) => c.args[0] === "pane" && c.args[1] === "run" && c.args[2]!.startsWith(`${opened.tab_id.replace(":t", ":p")}.`));
    expect(log!.args.slice(3).join(" ")).toContain("runner.log");
  });

  it("opens no chat for an org whose agents do not include Claude Code", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();

    await runnerFor(w, { agents: ["codex"] }).tick();

    expect(chiefOfStaffTabs(w)).toHaveLength(0);
    expect(chats(w)).toHaveLength(0);
  });

  it("does not start a second chat when the runner restarts and the chat still runs", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    await runnerFor(w).tick();
    chatUp(w);

    await runnerFor(w).tick();
    await w.todo();
    await runnerFor(w).tick();

    expect(chiefOfStaffTabs(w)).toHaveLength(1);
    expect(chats(w)).toHaveLength(1);
  });

  it("reopens a rate-limited Claude chat on Codex with the unanswered turn queued", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    const runner = runnerFor(w, { codexOnClaudeLimit: true });
    await runner.tick();
    const old = chatTab(w);
    chatUp(w);
    w.fakes.setAgent(old.pane, "claude", "idle");
    paneState(stateDir(w), "EX").setSession(old.sessionId);
    const prompt = "EX-1 はどこまで進んだ？";
    await onWindowPrompt(w.store, stateDir(w), "EX", { prompt });
    const transcript = mkProject(w.home, ".claude/projects", "example");
    writeFileSync(join(transcript, `${old.sessionId}.jsonl`), JSON.stringify({
      type: "assistant", timestamp: w.clock.now.toISOString(), error: "rate_limit", isApiErrorMessage: true,
      message: { content: [{ type: "text", text: "You've hit your Fable limit · resets 4pm (Asia/Tokyo)" }] },
    }));
    const herdr = createHerdr(w.fakes.env);
    await herdr.renameTab(old.tab, "My chat");
    await runner.tick();
    expect(chatTab(w).tab).toBe(old.tab);
    await herdr.renameTab(old.tab, "Chief of Staff");
    // A launch failure after Claude closes must keep the pending handover for the next tick.
    w.fakes.reply("herdr", "pane run", { contains: "EX-codex.sh", exitCode: 1 });
    await runner.tick();
    const failed = chatTab(w);
    expect(failed.tab).not.toBe(old.tab);
    w.fakes.reply("herdr", "pane run", { contains: "EX-codex.sh" });

    await runner.tick();

    expect(chiefOfStaffTabs(w)).toHaveLength(1);
    expect(chatTab(w).tab).not.toBe(failed.tab);
    expect(w.fakes.calls("herdr").some((c) => c.args.at(-1)?.includes("EX-codex.sh"))).toBe(true);
    expect((await w.store.listOrgMessages(w.org.id)).filter((m) => m.body === prompt)).toHaveLength(1);
    expect(paneState(stateDir(w), "EX").session()).toBeNull();
  });

  it("opens the chat on Grok when Codex is limited too, then returns it to Claude", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    holdModel(stateDir(w), "codex", new Date(w.clock.now.getTime() + 48 * 3_600_000));
    const runner = runnerFor(w, { codexOnClaudeLimit: true });
    await runner.tick();
    const old = chatTab(w);
    chatUp(w);
    w.fakes.setAgent(old.pane, "claude", "idle");
    paneState(stateDir(w), "EX").setSession(old.sessionId);
    const transcript = mkProject(w.home, ".claude/projects", "example");
    writeFileSync(join(transcript, `${old.sessionId}.jsonl`), JSON.stringify({
      type: "assistant", timestamp: w.clock.now.toISOString(), error: "rate_limit", isApiErrorMessage: true,
      message: { content: [{ type: "text", text: "You've hit your Fable limit · resets 4pm (Asia/Tokyo)" }] },
    }));

    await runner.tick();

    const grokTab = JSON.parse(readFileSync(chatTabPath(stateDir(w), "EX"), "utf8")) as { pane: string; provider?: string; until?: string };
    expect(grokTab.provider).toBe("grok");
    expect(w.fakes.calls("herdr").some((c) => c.args.at(-1)?.includes("EX-grok.sh"))).toBe(true);
    const grokBin = fileURLToPath(new URL("../bin/sb-chief-of-staff-grok.ts", import.meta.url));
    w.fakes.setProcess(grokTab.pane, [process.execPath, grokBin]);

    w.clock.advance(24 * 3_600_000);
    await runner.tick();

    expect(chats(w).length).toBeGreaterThan(1);
    expect(JSON.parse(readFileSync(chatTabPath(stateDir(w), "EX"), "utf8")).provider).toBeUndefined();
  });

  it("checks a large active transcript for rate limits without reading its history", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    const runner = runnerFor(w, { codexOnClaudeLimit: true });
    await runner.tick();
    const old = chatTab(w);
    chatUp(w);
    w.fakes.setAgent(old.pane, "claude", "idle");
    const transcript = join(mkProject(w.home, ".claude/projects", "example"), `${old.sessionId}.jsonl`);
    const answer = JSON.stringify({ type: "assistant", timestamp: w.clock.now.toISOString(), message: { stop_reason: "end_turn" } });
    const limit = JSON.stringify({
      type: "assistant", timestamp: w.clock.now.toISOString(), error: "rate_limit", isApiErrorMessage: true,
      message: { content: [{ type: "text", text: "You've hit your Fable limit · resets 4pm (Asia/Tokyo)" }] },
    });
    const warning = JSON.stringify({ type: "attachment", text: "警告".repeat(32_000) });
    const bytes = Buffer.byteLength(warning + "\n") * 12;
    writeFileSync(transcript, `${`${warning}\n`.repeat(12)}${answer}\n${warning}\n`);

    const wholeReads = vi.mocked(readFileSync).mockClear();
    const rangeReads = vi.mocked(readSync).mockClear();
    const readBytes = () => wholeReads.mock.calls.reduce((total, [path], i) => {
      const result = wholeReads.mock.results[i];
      return total + (path === transcript && result?.type === "return" ? Buffer.byteLength(result.value) : 0);
    }, 0) + rangeReads.mock.results.reduce((total, result) => total + (result.type === "return" ? result.value : 0), 0);
    await runner.tick();
    expect(chatTab(w).tab).toBe(old.tab);
    expect(readBytes()).toBeLessThan(bytes / 2);

    wholeReads.mockClear();
    rangeReads.mockClear();
    await runner.tick();
    expect(chatTab(w).tab).toBe(old.tab);
    expect(readBytes()).toBe(0);

    appendFileSync(transcript, `${limit}\n{"incomplete":`);
    await runner.tick();
    expect(chatTab(w).tab).not.toBe(old.tab);
    expect(readBytes()).toBeLessThan(bytes / 2);
  });

  it("starts the chat again in place of the tab herdr brought back with a bare shell (after the Mac restarted)", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    await runnerFor(w).tick();
    const old = chatTab(w);

    // herdr restored the tab, but only a shell runs where the chat was
    await runnerFor(w).tick();

    expect(chiefOfStaffTabs(w)).toHaveLength(1);
    expect(chiefOfStaffTabs(w)[0]!.tab_id).not.toBe(old.tab);
    expect(chats(w)).toHaveLength(2);
  });

  it("closes only the Chief of Staff's own tab: another tab with the recorded id stays", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    await runnerFor(w).tick();
    const old = chatTab(w);
    w.fakes.closePane(old.pane);
    w.fakes.seedHerdr({ workspaces: [], tabs: [{ tab_id: old.tab, workspace_id: old.tab.split(":")[0]!, label: "mine" }] });

    await runnerFor(w).tick();

    expect(w.fakes.herdr().tabs.find((t) => t.tab_id === old.tab)?.label).toBe("mine");
    expect(chiefOfStaffTabs(w)).toHaveLength(1);
  });

  it("looks after the tab again once herdr is back, without the runner restarting", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    const runner = runnerFor(w);
    await runner.tick();
    chatUp(w);
    await runner.tick();
    expect(chats(w)).toHaveLength(1);

    // herdr stops (the chat with it) and starts again
    w.fakes.herdrDown(true);
    await expect(runner.tick()).rejects.toThrow(/herdr/);
    w.fakes.setProcess(chatTab(w).pane, ["-zsh"]);
    w.fakes.herdrDown(false);
    await runner.tick();

    expect(chiefOfStaffTabs(w)).toHaveLength(1);
    expect(chats(w)).toHaveLength(2);
  });

  it("leaves a running chat alone when herdr only failed for a moment", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    const runner = runnerFor(w);
    await runner.tick();
    chatUp(w);

    w.fakes.herdrDown(true);
    await expect(runner.tick()).rejects.toThrow(/herdr/);
    w.fakes.herdrDown(false);
    await runner.tick();

    expect(chiefOfStaffTabs(w)).toHaveLength(1);
    expect(chats(w)).toHaveLength(1);
  });

  it("adds the tab once to a swarm-board workspace made without it", async () => {
    const w = await world();
    w.fakes.seedHerdr({ workspaces: [{ workspace_id: "w3", label: "swarm-board" }], tabs: [{ tab_id: "w3:t1", workspace_id: "w3", label: "mine" }] });
    const runner = runnerFor(w);

    await runner.tick();
    await runner.tick();

    expect(chiefOfStaffTabs(w).map((t) => t.workspace_id)).toEqual(["w3"]);
    expect(chats(w)).toHaveLength(1);
  });

  it("gives the chat the Chief of Staff's model, prompt and tools; writes go through the human's permission", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();

    await runnerFor(w).tick();

    const { args, env } = chats(w)[0]!;
    expect(valuesOf(args, "--model")).toEqual(["claude-fable-5-2"]);
    expect(valuesOf(args, "--fallback-model")).toEqual(["opus"]);
    expect(valuesOf(args, "--tools")).toEqual(["Bash,Read,Grep,Glob"]);
    const allowed = valuesOf(args, "--allowedTools");
    expect(allowed).toContain("Bash(sb tasks get *)");
    expect(allowed.some((a) => /tasks (create|go|reject|archive)/.test(a))).toBe(false);
    expect(valuesOf(args, "--add-dir")).toEqual([`${w.home}/src`, `${stateDir(w)}-chat-files/${w.org.id}`]);
    expect(args).toContain("--restricted");
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(valuesOf(args, "--permission-mode")).toEqual(["auto"]); // as the human's own panes; Inbox turns stay held by the hooks
    expect(valuesOf(args, "--disallowedTools")).toContain("Bash(git push *)");
    const rules = readFileSync(valuesOf(args, "--append-system-prompt-file")[0]!, "utf8");
    expect(rules).toContain('Chief of Staff of the "Example" org');
    expect(rules).toContain("sb tasks get");
    expect(rules).toContain("sb tasks create");
    const settings = JSON.parse(readFileSync(valuesOf(args, "--settings")[0]!, "utf8"));
    expect(Object.keys(settings.hooks).sort()).toEqual(["PermissionRequest", "PreToolUse", "SessionEnd", "SessionStart", "Stop", "UserPromptSubmit"]);
    expect(env.SWARM_BOARD_ORG).toBe("EX");
    expect(env.SWARM_BOARD_TASK).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("lets the chat do what the human's last line asks (sb chief-of-staff …) without a prompt, checked against that line", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ priority: 4 });

    await runnerFor(w).tick();
    const { args, env } = chats(w)[0]!;
    expect(valuesOf(args, "--allowedTools")).toEqual(expect.arrayContaining(["Bash(sb chief-of-staff now *)", "Bash(sb chief-of-staff move *)"]));
    const call = env.SWARM_BOARD_CHIEF_OF_STAFF_CALL!;
    expect(call).toBeTruthy();

    await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: `${t.identifier} 今すぐ進めて` });
    const sb = (said: string) =>
      execFileSync(`${stateDir(w)}/bin/sb`, ["chief-of-staff", "now", t.identifier, "--said", said], {
        env: { ...process.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_ORG: "EX", SWARM_BOARD_CHIEF_OF_STAFF_CALL: call },
        stdio: "pipe",
      });
    expect(() => sb("急いで")).toThrow();
    sb("今すぐ進めて");
    expect((await w.store.getTask(t.id))!.labels).toContain("今すぐ");
  });
});

describe("one Chief of Staff, one conversation through the Inbox, Slack and the herdr tab", () => {
  const said = async (w: World) => (await w.store.listOrgMessages(w.org.id)).map((m) => `${m.author}: ${m.body}`);
  const chiefOfStaff = (w: World) => createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w), now: () => w.clock.now });
  const headlessCalls = (w: World) => w.fakes.calls("claude").filter((c) => c.args.includes("-p"));

  it("puts what was said in the herdr tab into the org conversation, and the Inbox Chief of Staff does not answer it again", async () => {
    const w = await world();

    await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: "EX-1 はどうなってる?" });
    await onWindowStop(w.store, stateDir(w), "EX", { last_assistant_message: "EX-1 は In Review です。" });
    await chiefOfStaff(w).onLedgerChange();
    await chiefOfStaff(w).catchUp();

    expect(await said(w)).toEqual(["you: EX-1 はどうなってる?", "chief-of-staff: EX-1 は In Review です。"]);
    // It may reorder the inbox, but nothing is answered as a message from the human.
    expect(headlessCalls(w).filter((c) => c.args.at(-1)!.includes("The human says"))).toEqual([]);
  });

  it("tells the herdr chat what was said in the other windows since its last turn", async () => {
    const w = await world();
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "Inbox からの質問" });
    await w.store.addOrgMessage(w.org.id, { author: "chief-of-staff", body: "Inbox での答え" });

    const first = await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: "herdr から 1" });
    await onWindowStop(w.store, stateDir(w), "EX", { last_assistant_message: "herdr の答え 1" });
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "Slack から" });
    const second = await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: "herdr から 2" });

    const ctx = (o: typeof first) => (o as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    expect(ctx(first)).toContain("Inbox からの質問");
    expect(ctx(first)).toContain("Inbox での答え");
    expect(ctx(second)).toContain("Slack から");
    expect(ctx(second)).not.toContain("herdr の答え 1");
    expect(ctx(second)).not.toContain("Inbox での答え");
  });

  it("the Inbox Chief of Staff knows what was said in the herdr tab when it answers next", async () => {
    const w = await world();
    const s = chiefOfStaff(w);
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "おはよう" });
    await s.catchUp();
    await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: "EX-3 を急ぎにしたい" });
    await onWindowStop(w.store, stateDir(w), "EX", { last_assistant_message: "EX-3 を High にしました。" });
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "さっきのどうなった?" });

    await s.catchUp();

    const prompt = headlessCalls(w).at(-1)!.args.at(-1)!;
    expect(prompt).toContain("EX-3 を High にしました。");
    expect(prompt).toContain("さっきのどうなった?");
    expect(prompt).not.toContain("おはよう");
  });

  it("does not put slash commands or an empty reply into the conversation", async () => {
    const w = await world();

    await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: "/clear" });
    await onWindowStop(w.store, stateDir(w), "EX", { last_assistant_message: "  " });

    expect(await said(w)).toEqual([]);
  });

  it("the hook command reads Claude Code's hook input and the org from the pane's environment", async () => {
    const w = await world();
    const [node, bin] = chiefOfStaffHookCommand("user-prompt");
    const env = { ...process.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_ORG: "EX", SWARM_BOARD_STATE_DIR: stateDir(w) };

    const out = execFileSync(node!, [bin!, "user-prompt"], { env, input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "herdr から" }) }).toString();
    execFileSync(node!, [bin!, "stop"], { env, input: JSON.stringify({ hook_event_name: "Stop", last_assistant_message: "はい" }) });

    expect(JSON.parse(out).hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(await said(w)).toEqual(["you: herdr から", "chief-of-staff: はい"]);
  });
});
