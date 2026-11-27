// The secretary does what the human tells it in the message (move, comment, priority, 今すぐ), and says it did
// only what the ledger shows it did.
import { describe, expect, it } from "vitest";
import { createRunner, createSecretary } from "../src/index.ts";
import { loadDecisions } from "../src/secretary-cases.ts";
import { mkProject, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;

const secretary = (w: World) =>
  createSecretary({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: stateDir(w), now: () => w.clock.now });

/** The model's reply; `run` is what it ran through its tools before replying. */
function replies(w: World, say: string, opts: { run?: string; route?: unknown; result?: string } = {}) {
  const result = opts.result ?? JSON.stringify({ order: [], say, route: opts.route ?? { kind: "none" } });
  w.fakes.reply("claude", "-p", { stdout: JSON.stringify({ type: "result", session_id: "s1", result }), ...(opts.run ? { run: opts.run } : {}) });
}

function allowedOf(args: string[]): string[] {
  const i = args.indexOf("--allowedTools");
  if (i < 0) return [];
  const out: string[] = [];
  for (const a of args.slice(i + 1)) {
    if (a.startsWith("--")) break;
    out.push(a);
  }
  return out;
}

async function says(w: World, text: string) {
  await w.store.addOrgMessage(w.org.id, { author: "you", body: text });
  return (await secretary(w).catchUp()).at(-1)!;
}

describe("secretary: acts on what the human says in the message", () => {
  it("gets sb secretary move / comment / priority / now on a message, and never go, reject, approve, archive, send or delete", async () => {
    const w = await world();
    await says(w, "EX-1 を Todo に戻して");

    const call = w.fakes.calls("claude").at(-1)!;
    const allowed = allowedOf(call.args);
    expect(allowed).toEqual(expect.arrayContaining(["Bash(sb secretary move *)", "Bash(sb secretary comment *)", "Bash(sb secretary priority *)", "Bash(sb secretary now *)"]));
    for (const rule of allowed) expect(rule).not.toMatch(/sb (tasks (go|reject|archive|done|move|snooze|undo|create)|submit|claim)|rm |git push/);
    expect(call.env.SWARM_BOARD_SECRETARY_CALL).toBeTruthy();
  });

  it("does what the human asked: 今すぐ進めて puts the task first for the runner (Urgent), recorded as the human's through the secretary", async () => {
    const w = await world();
    const t = await w.todo({ priority: 4 });
    replies(w, `${t.identifier} を今すぐ進める列の先頭に出しました。`, { run: `sb secretary now ${t.identifier} --said '進めろ'` });

    const r = await says(w, `${t.identifier} 何止めてんだよ進めろ`);

    const after = (await w.store.getTask(t.id))!;
    expect(after).toMatchObject({ priority: 1, labels: ["今すぐ"] });
    const note = (await w.store.listEvents(t.id)).filter((e) => e.type === "comment").at(-1)!;
    expect(note.actor).toMatchObject({ kind: "human", name: "you" });
    expect(note.body).toContain("秘書経由");
    expect(r.acts).toEqual([expect.objectContaining({ command: "now", task: t.identifier })]);
    expect(r.unbacked).toEqual([]);
    expect(r.say).not.toMatch(/確認できていません/);
  });

  it("moves Done back to Todo when the human says so", async () => {
    const w = await world();
    const t = await w.store.importTask(w.org.id, { title: "x", externalId: "x:1", state: "Done", definition: { outcome: "o", acceptance: ["a"], deliverableForm: "f" }, goal: "g", attachments: [{ url: "u", title: "u" }] });
    replies(w, `${t.identifier} を Todo に戻しました。`, { run: `sb secretary move ${t.identifier} Todo --said '${t.identifier} 終わってないから Todo に戻して'` });

    await says(w, `${t.identifier} 終わってないから Todo に戻して`);

    expect((await w.store.getTask(t.id))!.state.name).toBe("Todo");
  });

  it("writes nothing when the human did not ask for it (the words are not in the message)", async () => {
    const w = await world();
    const t = await w.todo({ priority: 4 });
    replies(w, "状況はこうです。", { run: `sb secretary now ${t.identifier} --said '進めて'` });

    const r = await says(w, `${t.identifier} どうなってる?`);

    expect((await w.store.getTask(t.id))!.priority).toBe(4);
    expect(r.acts).toEqual([]);
  });

  it("on a ledger event: lookups only (no writes, no message to act on), so a resumed session still has its tools", async () => {
    const w = await world();
    await secretary(w).run({ kind: "event" });

    const call = w.fakes.calls("claude").at(-1)!;
    const allowed = allowedOf(call.args);
    expect(allowed).toContain("Bash(sb tasks get *)");
    expect(allowed.join(" ")).not.toContain("sb secretary");
    expect(call.env.SWARM_BOARD_SECRETARY_CALL).toBeUndefined();
  });
});

describe("secretary: never says it did what it did not do", () => {
  it("flags a reply that says it moved a task when nothing was written, and notes it in the reply and the decision log", async () => {
    const w = await world();
    const t = await w.todo();
    replies(w, `${t.identifier} を動かしました。すぐ再開します。`);

    const r = await says(w, `${t.identifier} 進めろ`);

    expect(r.unbacked.length).toBeGreaterThan(0);
    expect(r.say).toMatch(/台帳への書き込みが確認できていません/);
    const said = (await w.store.listOrgMessages(w.org.id)).filter((m) => m.author === "secretary").at(-1)!;
    expect(said.body).toBe(r.say);
    expect(loadDecisions(stateDir(w), "EX").at(-1)).toMatchObject({ unbacked: r.unbacked });
  });

  it("a passed message (渡しました) is backed by its route, but 'started it' is not", async () => {
    const w = await world();
    const t = await w.todo();
    replies(w, `${t.identifier} のタスクに渡しました。`, { route: { kind: "task", task: t.identifier } });
    expect((await says(w, `${t.identifier} 進めて`)).unbacked).toEqual([]);

    replies(w, `${t.identifier} に渡して、再開させました。`, { route: { kind: "task", task: t.identifier } });
    expect((await says(w, `${t.identifier} 早く`)).unbacked).not.toEqual([]);
  });

  it("a reply that is a tool call written as text (the 01:02 EX-133 reply) is not shown; the error names it", async () => {
    const w = await world();
    replies(w, "", { result: '<invoke name="Bash">\n<parameter name="command">sb tasks get EX-1 --history --json</parameter>\n</invoke>\nError: No such tool available: Bash.' });

    await expect(secretary(w).run({ kind: "event" })).rejects.toThrow(/tool call written as text/);
    expect((await w.store.listOrgMessages(w.org.id)).filter((m) => m.author === "secretary")).toEqual([]);
  });
});

describe("runner: 今すぐ進めて starts on the next tick", () => {
  it("starts the 今すぐ task first, ahead of sent-back and Urgent work, and waits at the head when full", async () => {
    const w = await world();
    mkProject(w.home, "src", "legal-app");
    const urgent = await w.todo({ priority: 1 });
    const now = await w.todo({ priority: 4 });
    replies(w, "先頭に出しました。", { run: `sb secretary now ${now.identifier} --said '進めて'` });
    await says(w, `${now.identifier} 今すぐ進めて`);
    const runner = (max: number) =>
      createRunner({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: stateDir(w), now: () => w.clock.now, maxConcurrent: max });

    const full = await runner(0).tick();
    expect(full.skipped[0]).toEqual({ task: now.identifier, reason: "capacity" });

    const report = await runner(1).tick();
    expect(report.started.map((s) => s.task)).toEqual([now.identifier]);
    expect(report.skipped).toEqual([{ task: urgent.identifier, reason: "capacity" }]);
    // Started: the mark is used up, so a later send-back does not jump the line again.
    expect((await w.store.getTask(now.id))!.labels).not.toContain("今すぐ");
  });
});
