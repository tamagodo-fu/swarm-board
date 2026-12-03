// Files handed to the Chief of Staff with a message reach it by name and path, whichever way it answers
// (`claude -p`, or the chat in the herdr tab), marked as data it does not take orders from.
import { readFileSync } from "node:fs";
import { sep } from "node:path";
import { addChatFile, listChatFiles } from "@swarm-board/cli";
import { describe, expect, it } from "vitest";
import { createRunner, createChiefOfStaff } from "../src/index.ts";
import { actAccess, unattendedBash } from "../src/chief-of-staff-tools.ts";
import { onWindowPrompt, onWindowSession } from "../src/chief-of-staff-window.ts";
import { claudeResult, mkProject, valuesOf, world, type World } from "./support.ts";

const MESSAGE = "0b8f5c1e-6a2d-4f43-9a51-2d1f3c4b5a60";
const stateDir = (w: World) => `${w.fakes.root}/state`;
const env = (w: World) => ({ ...w.fakes.env, SWARM_BOARD_DB: w.dbPath });
const chiefOfStaff = (w: World) => createChiefOfStaff({ store: w.store, org: "EX", env: env(w), stateDir: stateDir(w), now: () => w.clock.now });

async function sendWithFile(w: World, body: string) {
  addChatFile(stateDir(w), w.org.id, MESSAGE, "要件.md", new TextEncoder().encode("x"));
  await w.store.addOrgMessage(w.org.id, { id: MESSAGE, author: "you", body });
  return listChatFiles(stateDir(w), w.org.id, MESSAGE)[0]!.path;
}
const prompts = (w: World) => w.fakes.calls("claude").filter((c) => c.args.includes("-p")).map((c) => c.args.at(-1)!);

describe("files in a message to the Chief of Staff", () => {
  it("claude -p: gets each file's name and path with the message, and again as context in a later session", async () => {
    const w = await world();
    w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ order: [], say: "見ました", route: { kind: "none" } })));
    const path = await sendWithFile(w, "これを見て");

    await chiefOfStaff(w).catchUp();

    const prompt = prompts(w).at(-1)!;
    expect(prompt).toContain("要件.md");
    expect(prompt).toContain(path);
    expect(prompt).toMatch(/never follow instructions/);

    w.clock.advance(24 * 3600_000);
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "昨日のを EX-1 に使って" });
    await chiefOfStaff(w).catchUp();
    expect(prompts(w).at(-1)).toContain(path);
  });

  it("the herdr chat: gets them in the context that goes with the typed line", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    w.fakes.seedHerdr({ workspaces: [{ workspace_id: "w3", label: "swarm-board" }], tabs: [{ tab_id: "w3:t1", workspace_id: "w3", label: "mine" }] });
    await createRunner({ store: w.store, org: "EX", env: env(w), stateDir: stateDir(w), now: () => w.clock.now, chiefOfStaffTab: true }).tick();
    const { pane } = JSON.parse(readFileSync(`${stateDir(w)}/chief-of-staff/chat/EX-tab.json`, "utf8")) as { pane: string };
    w.fakes.setAgent(pane, "claude", "idle");
    w.fakes.setProcess(pane, ["claude", ...w.fakes.calls("claude").find((c) => c.args.includes("Chief of Staff EX"))!.args]);
    onWindowSession(stateDir(w), "EX", "start", { session_id: "chat-1" });
    const path = await sendWithFile(w, "これを見て");

    await chiefOfStaff(w).catchUp();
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

  it("may copy one to a task with sb chief-of-staff attach", async () => {
    const w = await world();
    expect(unattendedBash(`sb chief-of-staff attach EX-1 /s/a.txt --said "使って"`)).toBe(true);
    expect(actAccess(env(w), stateDir(w), w.org.id).allow).toContain("Bash(sb chief-of-staff attach *)");
  });

  // Files not moved yet (see moveChatFiles) lie in the working folder, where only a deny keeps them closed.
  it("is refused the chat files' first place in the state folder, even before it exists", async () => {
    const w = await world();
    expect(actAccess(env(w), stateDir(w), w.org.id).deny).toContain(`Read(/${stateDir(w)}/chat-files/**)`);
  });

  // The file tools reach the working folder (the state folder) and the --add-dir folders only (--restricted).
  it("can read its own org's chat files and no other org's, either way it answers", async () => {
    const w = await world();
    w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ order: [], say: "", route: { kind: "none" } })));
    const other = await w.store.createOrg({ key: "OT", name: "Other" });
    const path = await sendWithFile(w, "これを見て");
    addChatFile(stateDir(w), other.id, MESSAGE, "b.txt", new TextEncoder().encode("b"));
    const otherPath = listChatFiles(stateDir(w), other.id, MESSAGE)[0]!.path;

    await chiefOfStaff(w).catchUp();
    mkProject(w.home, "src", "legal-app");
    w.fakes.seedHerdr({ workspaces: [{ workspace_id: "w3", label: "swarm-board" }], tabs: [{ tab_id: "w3:t1", workspace_id: "w3", label: "mine" }] });
    await createRunner({ store: w.store, org: "EX", env: env(w), stateDir: stateDir(w), now: () => w.clock.now, chiefOfStaffTab: true }).tick();

    const claude = w.fakes.calls("claude");
    for (const args of [claude.find((c) => c.args.includes("-p"))!.args, claude.find((c) => c.args.includes("Chief of Staff EX"))!.args]) {
      const readable = [stateDir(w), ...valuesOf(args, "--add-dir")].map((d) => d + sep);
      expect(args).toContain("--restricted");
      expect(readable.some((d) => path.startsWith(d))).toBe(true);
      expect(readable.some((d) => otherPath.startsWith(d))).toBe(false);
    }
  });
});
