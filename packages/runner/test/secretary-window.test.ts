// The secretary's tab in herdr: a Claude Code chat with the same secretary as the Inbox and Slack. One
// conversation (the org's) runs through all three windows, and nobody answers the same line twice.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createRunner } from "../src/index.ts";
import { createSecretary } from "../src/secretary.ts";
import { onWindowPrompt, onWindowStop, secretaryHookCommand } from "../src/secretary-window.ts";
import { mkProject, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;

function runnerFor(w: World, extra: Partial<Parameters<typeof createRunner>[0]> = {}) {
  return createRunner({
    store: w.store,
    org: "EX",
    env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath },
    stateDir: stateDir(w),
    now: () => w.clock.now,
    secretaryTab: true,
    ...extra,
  });
}

const secretaryTabs = (w: World) => w.fakes.herdr().tabs.filter((t) => t.label === "秘書");
/** The interactive claude the secretary's tab started (not a task's agent, not `claude -p`). */
const chats = (w: World) => w.fakes.calls("claude").filter((c) => c.args.includes("秘書 EX"));
const valuesOf = (args: string[], flag: string) => {
  const i = args.indexOf(flag);
  const out: string[] = [];
  for (let j = i + 1; i >= 0 && j < args.length && !args[j]!.startsWith("--"); j++) out.push(args[j]!);
  return out;
};

describe("the secretary's tab runs a Claude Code chat", () => {
  it("starts the chat once, with the log in a small pane below it", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    const runner = runnerFor(w);

    await runner.tick();
    await w.todo();
    await runner.tick();

    expect(secretaryTabs(w)).toHaveLength(1);
    expect(chats(w)).toHaveLength(1);
    const sec = secretaryTabs(w)[0]!;
    expect(sec.splits).toEqual([expect.objectContaining({ direction: "down" })]);
    const log = w.fakes.calls("herdr").find((c) => c.args[0] === "pane" && c.args[1] === "run" && c.args[2]!.startsWith(`${sec.tab_id.replace(":t", ":p")}.`));
    expect(log!.args.slice(3).join(" ")).toContain("runner.log");
  });

  it("opens no chat for an org whose agents do not include Claude Code", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();

    await runnerFor(w, { agents: ["codex"] }).tick();

    expect(secretaryTabs(w)).toHaveLength(0);
    expect(chats(w)).toHaveLength(0);
  });

  it("does not start a second chat when the runner restarts and the tab is still there", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    await runnerFor(w).tick();

    await runnerFor(w).tick();
    await w.todo();
    await runnerFor(w).tick();

    expect(secretaryTabs(w)).toHaveLength(1);
    expect(chats(w)).toHaveLength(1);
  });

  it("adds the tab once to a swarm-board workspace made without it", async () => {
    const w = await world();
    w.fakes.seedHerdr({ workspaces: [{ workspace_id: "w3", label: "swarm-board" }], tabs: [{ tab_id: "w3:t1", workspace_id: "w3", label: "mine" }] });
    const runner = runnerFor(w);

    await runner.tick();
    await runner.tick();

    expect(secretaryTabs(w).map((t) => t.workspace_id)).toEqual(["w3"]);
    expect(chats(w)).toHaveLength(1);
  });

  it("gives the chat the secretary's model, prompt and tools; writes go through the human's permission", async () => {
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
    expect(valuesOf(args, "--add-dir")).toEqual([`${w.home}/src`]);
    expect(args).toContain("--restricted");
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(valuesOf(args, "--permission-mode")).toEqual(["default"]);
    expect(valuesOf(args, "--disallowedTools")).toContain("Bash(git push *)");
    const rules = readFileSync(valuesOf(args, "--append-system-prompt-file")[0]!, "utf8");
    expect(rules).toContain('secretary of the "Example" org');
    expect(rules).toContain("sb tasks get");
    expect(rules).toContain("sb tasks create");
    const settings = JSON.parse(readFileSync(valuesOf(args, "--settings")[0]!, "utf8"));
    expect(Object.keys(settings.hooks)).toEqual(["SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "Stop", "SessionEnd"]);
    expect(env.SWARM_BOARD_ORG).toBe("EX");
    expect(env.SWARM_BOARD_TASK).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("lets the chat do what the human's last line asks (sb secretary …) without a prompt, checked against that line", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const t = await w.todo({ priority: 4 });

    await runnerFor(w).tick();
    const { args, env } = chats(w)[0]!;
    expect(valuesOf(args, "--allowedTools")).toEqual(expect.arrayContaining(["Bash(sb secretary now *)", "Bash(sb secretary move *)"]));
    const call = env.SWARM_BOARD_SECRETARY_CALL!;
    expect(call).toBeTruthy();

    await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: `${t.identifier} 今すぐ進めて` });
    const sb = (said: string) =>
      execFileSync(`${stateDir(w)}/bin/sb`, ["secretary", "now", t.identifier, "--said", said], {
        env: { ...process.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_ORG: "EX", SWARM_BOARD_SECRETARY_CALL: call },
        stdio: "pipe",
      });
    expect(() => sb("急いで")).toThrow();
    sb("今すぐ進めて");
    expect((await w.store.getTask(t.id))!.labels).toContain("今すぐ");
  });
});

describe("one secretary, one conversation through the Inbox, Slack and the herdr tab", () => {
  const said = async (w: World) => (await w.store.listOrgMessages(w.org.id)).map((m) => `${m.author}: ${m.body}`);
  const secretary = (w: World) => createSecretary({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w), now: () => w.clock.now });
  const headlessCalls = (w: World) => w.fakes.calls("claude").filter((c) => c.args.includes("-p"));

  it("puts what was said in the herdr tab into the org conversation, and the Inbox secretary does not answer it again", async () => {
    const w = await world();

    await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: "EX-1 はどうなってる?" });
    await onWindowStop(w.store, stateDir(w), "EX", { last_assistant_message: "EX-1 は In Review です。" });
    await secretary(w).onLedgerChange();
    await secretary(w).catchUp();

    expect(await said(w)).toEqual(["you: EX-1 はどうなってる?", "secretary: EX-1 は In Review です。"]);
    // It may reorder the inbox, but nothing is answered as a message from the human.
    expect(headlessCalls(w).filter((c) => c.args.at(-1)!.includes("The human says"))).toEqual([]);
  });

  it("tells the herdr chat what was said in the other windows since its last turn", async () => {
    const w = await world();
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "Inbox からの質問" });
    await w.store.addOrgMessage(w.org.id, { author: "secretary", body: "Inbox での答え" });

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

  it("the Inbox secretary knows what was said in the herdr tab when it answers next", async () => {
    const w = await world();
    const s = secretary(w);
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
    const [node, bin] = secretaryHookCommand("user-prompt");
    const env = { ...process.env, SWARM_BOARD_DB: w.dbPath, SWARM_BOARD_ORG: "EX", SWARM_BOARD_STATE_DIR: stateDir(w) };

    const out = execFileSync(node!, [bin!, "user-prompt"], { env, input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "herdr から" }) }).toString();
    execFileSync(node!, [bin!, "stop"], { env, input: JSON.stringify({ hook_event_name: "Stop", last_assistant_message: "はい" }) });

    expect(JSON.parse(out).hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(await said(w)).toEqual(["you: herdr から", "secretary: はい"]);
  });
});
