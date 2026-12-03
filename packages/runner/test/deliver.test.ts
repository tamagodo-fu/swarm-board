import { describe, expect, it } from "vitest";
import { ASK_NOTICE, createDelivery, createMessageSink, createRunner } from "../src/index.ts";
import { DEF, mkProject, world, type World } from "./support.ts";

function deliveryFor(w: World) {
  return createDelivery({
    store: w.store,
    org: "EX",
    env: w.fakes.env,
    stateDir: `${w.fakes.root}/state`,
  });
}

async function running(w: World) {
  mkProject(w.home, "src", "legal-app");
  const t = await w.todo({ delegate: "claude-code" });
  await createRunner({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state` }).tick();
  return t;
}

describe("messages from the input box (POST /api/messages)", () => {
  it("sends a message for a task to its agent's herdr pane and keeps it in the task's history", async () => {
    const w = await world();
    const t = await running(w);

    const out = await deliveryFor(w).send({ to: { kind: "task", task: t.identifier }, text: "use the 11/12 thread" });

    expect(out).toMatchObject({ delivered: "pane", task: t.identifier, pane: "w9:p1" });
    const prompt = w.fakes.calls("herdr").find((c) => c.args[0] === "agent" && c.args[1] === "prompt");
    expect(prompt!.args).toEqual(["agent", "prompt", "w9:p1", "use the 11/12 thread"]);
    expect((await w.store.listEvents(t.id)).at(-1)).toMatchObject({ type: "comment", body: "use the 11/12 thread" });
  });

  it("does not type into a pane that shows a dialog: the Enter would answer it", async () => {
    const w = await world();
    const t = await running(w);
    w.fakes.setAgent("w9:p1", "claude", "blocked");

    await expect(deliveryFor(w).send({ to: { kind: "task", task: t.identifier }, text: "use the 11/12 thread" })).rejects.toThrow(/ダイアログ/);

    expect(w.fakes.calls("herdr").filter((c) => c.args[1] === "prompt")).toEqual([]);
  });

  it("keeps the message in the history when no agent is running the task", async () => {
    const w = await world();
    const t = await w.todo();

    const out = await deliveryFor(w).send({ to: { kind: "task", task: t.identifier }, text: "low priority" });

    expect(out).toMatchObject({ delivered: "ledger", task: t.identifier });
    expect(w.fakes.calls("herdr")).toEqual([]);
  });

  it("hands a message for the Chief of Staff to the Chief of Staff, which can pass it on to an agent", async () => {
    const w = await world();
    const t = await running(w);
    w.fakes.reply("claude", "-p", {
      stdout: JSON.stringify({
        type: "result",
        session_id: "chief-of-staff-1",
        result: JSON.stringify({ order: [], say: `${t.identifier} に渡しました`, route: { kind: "task", task: t.identifier } }),
      }),
    });

    const out = await deliveryFor(w).send({ to: { kind: "chief-of-staff" }, text: "legal is Sato now" });

    expect(out).toMatchObject({ delivered: "chief-of-staff", task: t.identifier, say: `${t.identifier} に渡しました` });
    expect((await w.store.listOrgMessages(w.org.id)).map((m) => [m.author, m.body])).toEqual([
      ["you", "legal is Sato now"],
      ["chief-of-staff", `${t.identifier} に渡しました`],
    ]);
    const prompt = w.fakes.calls("herdr").find((c) => c.args[1] === "prompt");
    expect(prompt!.args).toEqual(["agent", "prompt", "w9:p1", "legal is Sato now"]);
  });

  it("plugs into the server as its MessageSink", async () => {
    const w = await world();
    const t = await running(w);
    w.fakes.reply("claude", "-p", {
      stdout: JSON.stringify({ type: "result", session_id: "chief-of-staff-1", result: JSON.stringify({ order: [], say: "了解" }) }),
    });
    const sink = createMessageSink({ store: w.store, env: w.fakes.env, stateDir: `${w.fakes.root}/state` });
    const base = { id: "m1", orgId: w.org.id, createdAt: w.clock.now.toISOString() };
    const toTask = { kind: "task" as const, taskId: t.id, identifier: t.identifier, agent: "claude-code" };
    const commentsBefore = (await w.store.listEvents(t.id)).filter((e) => e.type === "comment").length;

    await sink.send({ ...base, kind: "say", to: toTask, body: "use the 11/12 thread", model: null });
    // The server writes the human's line to the conversation before handing it to the sink.
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "status?" });
    await sink.send({ ...base, kind: "say", to: { kind: "chief-of-staff" }, body: "status?", model: "opus" });
    await sink.send({ ...base, kind: "stop", to: toTask, body: "", model: null });

    const herdr = w.fakes.calls("herdr").map((c) => c.args);
    expect(herdr).toContainEqual(["agent", "prompt", "w9:p1", "use the 11/12 thread"]);
    expect(herdr).toContainEqual(["agent", "send-keys", "w9:p1", "esc"]);
    // The server already wrote the human's message to the task history.
    expect((await w.store.listEvents(t.id)).filter((e) => e.type === "comment")).toHaveLength(commentsBefore);
    const chiefOfStaff = () => w.fakes.calls("claude").filter((c) => c.args[0] === "-p");
    const [asked] = chiefOfStaff();
    expect(asked!.args).toEqual(expect.arrayContaining(["--model", "opus"]));
    expect(asked!.args.at(-1)).toContain("The human says:\nstatus?");
    expect(chiefOfStaff()).toHaveLength(1);
  });

  // EX-122: the agent sat on a permission prompt (guard's PreToolUse); text typed into its pane was never read.
  describe("while the agent waits on an ask", () => {
    async function asking(w: World, kind: "permission" | "question", withPane = true) {
      const t = await running(w);
      const task = (await w.store.getTask(t.id))!;
      if (!withPane) await w.store.updateRun(task.lease!.runId, { herdrPane: null });
      const payload = kind === "permission" ? { tool: "Bash", command: "git push" } : { question: "Which thread?" };
      const ask = await w.store.openAsk(t.id, { agent: "claude-code", kind, payload, runId: task.lease!.runId });
      return { t, ask };
    }
    const prompts = (w: World) => w.fakes.calls("herdr").filter((c) => c.args[1] === "prompt");

    it("denies a permission ask with the message as the reason (guard hands it to the agent), and types nothing", async () => {
      const w = await world();
      const { t, ask } = await asking(w, "permission");

      const out = await deliveryFor(w).send({ to: { kind: "task", task: t.identifier }, text: "push is not needed; open a PR instead" });

      expect(out).toMatchObject({ delivered: "ask", task: t.identifier, notice: ASK_NOTICE });
      expect(await w.store.getAsk(ask.id)).toMatchObject({ status: "denied", answer: { allow: false, comment: "push is not needed; open a PR instead" } });
      expect(prompts(w)).toEqual([]);
    });

    it("answers a question ask with the message, even when the run has no pane", async () => {
      const w = await world();
      const { t, ask } = await asking(w, "question", false);

      const out = await deliveryFor(w).send({ to: { kind: "task", task: t.identifier }, text: "use the 11/12 thread" });

      expect(out).toMatchObject({ delivered: "ask", task: t.identifier });
      expect(await w.store.getAsk(ask.id)).toMatchObject({ status: "answered", answer: { text: "use the 11/12 thread" } });
      expect(prompts(w)).toEqual([]);
    });

    it("does the same through the server's MessageSink", async () => {
      const w = await world();
      const { t, ask } = await asking(w, "permission");
      const sink = createMessageSink({ store: w.store, env: w.fakes.env, stateDir: `${w.fakes.root}/state` });
      const toTask = { kind: "task" as const, taskId: t.id, identifier: t.identifier, agent: "claude-code" };

      const out = await sink.send({ id: "m1", orgId: w.org.id, kind: "say", to: toTask, body: "not now", model: null, createdAt: w.clock.now.toISOString() });

      expect(out).toMatchObject({ delivered: "ask", notice: ASK_NOTICE });
      expect(await w.store.getAsk(ask.id)).toMatchObject({ status: "denied", answer: { comment: "not now" } });
      expect(prompts(w)).toEqual([]);
    });
  });

  it("refuses a task of another org", async () => {
    const w = await world();
    const other = await w.store.createOrg({ key: "FLW", name: "Other Co" });
    const t = await w.store.createTask(other.id, { title: "x", definition: DEF });
    await expect(deliveryFor(w).send({ to: { kind: "task", task: t.identifier }, text: "hi" })).rejects.toThrow(/not found/);
  });
});
