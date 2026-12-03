// What the Chief of Staff's shell is not allowed to do (open a file, show a page on localhost…) goes to a worker in a
// pane of its own, on the human's words: the human is not handed commands to type.
import { describe, expect, it } from "vitest";
import { createRunner, createChiefOfStaff } from "../src/index.ts";
import { onWindowPrompt, onWindowTool, chiefOfStaffChatLaunch } from "../src/chief-of-staff-window.ts";
import { mkProject, valuesOf, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;
const envOf = (w: World) => ({ ...w.fakes.env, SWARM_BOARD_DB: w.dbPath });
const chiefOfStaff = (w: World) => createChiefOfStaff({ store: w.store, org: "EX", env: envOf(w), stateDir: stateDir(w), now: () => w.clock.now });
const runner = (w: World, maxConcurrent = 4) =>
  createRunner({ store: w.store, org: "EX", env: envOf(w), stateDir: stateDir(w), now: () => w.clock.now, maxConcurrent });

function replies(w: World, say: string, opts: { run?: string; route?: unknown } = {}) {
  const result = JSON.stringify({ order: [], say, route: opts.route ?? { kind: "none" } });
  w.fakes.reply("claude", "-p", { stdout: JSON.stringify({ type: "result", session_id: "s1", result }), ...(opts.run ? { run: opts.run } : {}) });
}

async function says(w: World, text: string) {
  await w.store.addOrgMessage(w.org.id, { author: "you", body: text });
  return (await chiefOfStaff(w).catchUp()).at(-1)!;
}

const tasks = (w: World) => w.store.listTasks(w.org.id);
const agentPrompts = (w: World) => w.fakes.calls().filter((c) => c.bin !== "herdr" && c.env.SWARM_BOARD_TASK).map((c) => c.args.join("\n"));

const ASK = "資料を localhost で開いて";
const BODY = "~/docs/prep.html";
const delegate = (said = ASK) => `sb chief-of-staff delegate --title '資料を localhost で開く' --body '${BODY}' --said '${said}'`;

describe("Chief of Staff: delegates to a worker what its shell may not do", () => {
  it("files it on the human's words and the next tick starts a worker in a pane, told to leave servers running", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    replies(w, "worker に任せました。", { run: delegate() });

    const r = await says(w, ASK);

    const [made] = await tasks(w);
    expect(made).toMatchObject({ title: "資料を localhost で開く", project: null, priority: 1, delegate: "claude-code", state: { name: "Todo" } });
    expect(made!.description).toContain(ASK);
    expect(made!.description).toContain(BODY);
    expect(r).toMatchObject({ routedTo: made!.identifier, unbacked: [] });

    const report = await runner(w).tick();
    expect(report.started.map((s) => s.task)).toEqual([made!.identifier]);
    const [prompt] = agentPrompts(w);
    expect(prompt).toContain("nohup");
    expect(prompt).toContain("127.0.0.1");
    const said = (await w.store.listOrgMessages(w.org.id)).map((m) => m.body);
    expect(said).toEqual(expect.arrayContaining([expect.stringContaining(report.started[0]!.tab)]));
  });

  it("starts at once even when every slot is taken: the human is waiting", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    await w.todo();
    await runner(w, 1).tick();
    replies(w, "worker に任せました。", { run: delegate() });
    await says(w, ASK);

    const report = await runner(w, 1).tick();

    expect(report.started).toHaveLength(1);
    expect(report.skipped).toEqual([]);
  });

  it("writes nothing when the quoted words are not the human's", async () => {
    const w = await world();
    replies(w, "状況はこうです。", { run: delegate("開いて") });

    await says(w, "あの資料はどこ?");

    expect(await tasks(w)).toEqual([]);
  });

  it("does not file it twice while the first has not finished, nor through a new_task route", async () => {
    const w = await world();
    replies(w, "任せました。", { run: delegate(), route: { kind: "new_task", title: "開く" } });
    await says(w, ASK);
    await says(w, ASK);

    expect(await tasks(w)).toHaveLength(1);
  });

  it("the chat in the herdr tab may run it, and a refused shell command points to it", async () => {
    const w = await world();
    const { command } = chiefOfStaffChatLaunch({ org: w.org, stateDir: stateDir(w), env: envOf(w) });
    expect(command).toContain("Bash(sb chief-of-staff delegate *)");

    await onWindowPrompt(w.store, stateDir(w), "EX", { prompt: ASK });
    const tool = (c: string) => onWindowTool(stateDir(w), "EX", { tool_name: "Bash", tool_input: { command: c } });
    expect(tool(delegate())).toBeNull();
    expect(tool("python3 -m http.server")!.hookSpecificOutput.permissionDecisionReason).toContain("sb chief-of-staff delegate");
  });

  it("is offered to the Inbox Chief of Staff with a message", async () => {
    const w = await world();
    await says(w, ASK);

    const { args } = w.fakes.calls("claude").at(-1)!;
    expect(valuesOf(args, "--allowedTools")).toContain("Bash(sb chief-of-staff delegate *)");
    expect(args.join("\n")).toContain("sb chief-of-staff delegate --title");
  });
});
