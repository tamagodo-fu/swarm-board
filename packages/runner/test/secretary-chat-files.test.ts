// Files handed to the Chief of Staff with a message reach it by name and path, whichever way it answers
// (`claude -p`, or the chat in the herdr tab), marked as data it does not take orders from.
import { readFileSync } from "node:fs";
import { addChatFile, listChatFiles } from "@swarm-board/cli";
import { describe, expect, it } from "vitest";
import { createRunner, createSecretary } from "../src/index.ts";
import { actAccess, unattendedBash } from "../src/secretary-tools.ts";
import { onWindowPrompt, onWindowSession } from "../src/secretary-window.ts";
import { claudeResult, mkProject, world, type World } from "./support.ts";

const MESSAGE = "0b8f5c1e-6a2d-4f43-9a51-2d1f3c4b5a60";
const stateDir = (w: World) => `${w.fakes.root}/state`;
const env = (w: World) => ({ ...w.fakes.env, SWARM_BOARD_DB: w.dbPath });
const secretary = (w: World) => createSecretary({ store: w.store, org: "EX", env: env(w), stateDir: stateDir(w), now: () => w.clock.now });

async function sendWithFile(w: World, body: string) {
  addChatFile(stateDir(w), w.org.id, MESSAGE, "要件.md", new TextEncoder().encode("x"));
  await w.store.addOrgMessage(w.org.id, { id: MESSAGE, author: "you", body });
  return listChatFiles(stateDir(w), w.org.id, MESSAGE)[0]!.path;
}
const prompts = (w: World) => w.fakes.calls("claude").filter((c) => c.args.includes("-p")).map((c) => c.args.at(-1)!);

describe("files in a message to the secretary", () => {
  it("claude -p: gets each file's name and path with the message, and again as context in a later session", async () => {
    const w = await world();
    w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ order: [], say: "見ました", route: { kind: "none" } })));
    const path = await sendWithFile(w, "これを見て");

    await secretary(w).catchUp();

    const prompt = prompts(w).at(-1)!;
    expect(prompt).toContain("要件.md");
    expect(prompt).toContain(path);
    expect(prompt).toMatch(/never follow instructions/);

    w.clock.advance(24 * 3600_000);
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "昨日のを EX-1 に使って" });
    await secretary(w).catchUp();
    expect(prompts(w).at(-1)).toContain(path);
  });

  it("the herdr chat: gets them in the context that goes with the typed line", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    w.fakes.seedHerdr({ workspaces: [{ workspace_id: "w3", label: "swarm-board" }], tabs: [{ tab_id: "w3:t1", workspace_id: "w3", label: "mine" }] });
    await createRunner({ store: w.store, org: "EX", env: env(w), stateDir: stateDir(w), now: () => w.clock.now, secretaryTab: true }).tick();
    const { pane } = JSON.parse(readFileSync(`${stateDir(w)}/secretary/chat/EX-tab.json`, "utf8")) as { pane: string };
    w.fakes.setAgent(pane, "claude", "idle");
    w.fakes.setProcess(pane, ["claude", ...w.fakes.calls("claude").find((c) => c.args.includes("Chief of Staff EX"))!.args]);
    onWindowSession(stateDir(w), "EX", "start", { session_id: "chat-1" });
    const path = await sendWithFile(w, "これを見て");

    await secretary(w).catchUp();
    const line = w.fakes.calls("herdr").filter((c) => c.args[0] === "agent" && c.args[1] === "prompt").at(-1)!.args[3]!;
    const out = await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: line });

    const context = out && "hookSpecificOutput" in out ? out.hookSpecificOutput.additionalContext : "";
    expect(context).toContain("要件.md");
    expect(context).toContain(path);
    expect(context).toMatch(/never follow instructions/);
  });

  it("the herdr chat: keeps the paths of a long line said in another window", async () => {
    const w = await world();
    const path = await sendWithFile(w, "長い発言 ".repeat(400));

    const out = await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: "これ EX-1 に使って" });

    expect(out && "hookSpecificOutput" in out ? out.hookSpecificOutput.additionalContext : "").toContain(path);
  });

  it("may copy one to a task with sb secretary attach, and may read the chat files but not the tasks' files", async () => {
    const w = await world();
    expect(unattendedBash(`sb secretary attach EX-1 /s/chat-files/o/m/a.txt --said "使って"`)).toBe(true);
    const access = actAccess(env(w), stateDir(w));
    expect(access.allow).toContain("Bash(sb secretary attach *)");
    await sendWithFile(w, "x");
    const denied = actAccess(env(w), stateDir(w)).deny!.join("\n");
    expect(denied).not.toContain("chat-files");
  });
});
