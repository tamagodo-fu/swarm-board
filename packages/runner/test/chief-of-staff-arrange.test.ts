import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { arrangedInbox, writeStartQueue } from "@swarm-board/cli";
import { createChiefOfStaff } from "../src/index.ts";
import { DEF, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;

function chiefOfStaffFor(w: World, extra: Partial<Parameters<typeof createChiefOfStaff>[0]> = {}) {
  return createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir: stateDir(w), now: () => w.clock.now, arrangeInbox: true, ...extra });
}

const replies = (w: World, order: string[]) =>
  w.fakes.reply("claude", "-p", { stdout: JSON.stringify({ type: "result", session_id: "s", result: JSON.stringify({ order, say: "" }) }) });

const shown = async (w: World) =>
  arrangedInbox(await w.store.inboxQueue(w.org.id), stateDir(w), "EX").map((i) => i.task.identifier);

async function three(w: World) {
  const mk = (title: string, extra = {}) => w.store.createTask(w.org.id, { title, definition: DEF, ...extra });
  const a = await mk("経費の申請", { priority: 1 });
  const b = await mk("勉強会の設計", { initiative: "room/KR1-1" });
  const c = await mk("経費の精算");
  return { a: a.identifier, b: b.identifier, c: c.identifier, taskA: a };
}

describe("the Chief of Staff arranges the Inbox (arrangeInbox)", () => {
  it("shows the order it replies with, as it is: no tiers are forced over it", async () => {
    const w = await world();
    const { a, b, c } = await three(w);
    replies(w, [c, a, b]);

    await chiefOfStaffFor(w).run({ kind: "event" });

    expect(await shown(w)).toEqual([c, a, b]);
  });

  it("leaves the shown order alone when it is not turned on", async () => {
    const w = await world();
    const { a, b, c } = await three(w);
    const core = await shown(w);
    replies(w, [c, b, a]);

    await chiefOfStaffFor(w, { arrangeInbox: false }).run({ kind: "event" });

    expect(await shown(w)).toEqual(core);
  });

  it("appends what arrived since it looked, and keeps put-off items last", async () => {
    const w = await world();
    const { a, b, c } = await three(w);
    replies(w, [c, a, b]);
    await chiefOfStaffFor(w).run({ kind: "event" });

    await w.store.snooze((await w.store.getTask(c))!.id);
    const late = await w.store.createTask(w.org.id, { title: "あとから来た", definition: DEF, priority: 1 });

    expect(await shown(w)).toEqual([a, b, late.identifier, c]);
  });

  it("keeps the card on screen first after the one before it was decided", async () => {
    const w = await world();
    const { a, b, c, taskA } = await three(w);
    replies(w, [a, c, b]);
    const chiefOfStaff = chiefOfStaffFor(w);
    await chiefOfStaff.run({ kind: "event" });
    await w.store.act(taskA.id, "go");
    replies(w, [b, c]);

    await chiefOfStaff.run({ kind: "event" });

    expect(await shown(w)).toEqual([c, b]);
  });

  it("keeps its last order when a reply names none", async () => {
    const w = await world();
    const { a, b, c } = await three(w);
    replies(w, [c, b, a]);
    const chiefOfStaff = chiefOfStaffFor(w);
    await chiefOfStaff.run({ kind: "event" });
    replies(w, []);

    await chiefOfStaff.run({ kind: "event" });

    expect(await shown(w)).toEqual([c, b, a]);
  });

  it("falls back to the ledger's order when the model cannot be reached", async () => {
    const w = await world();
    const { a, b, c } = await three(w);
    const core = await shown(w);
    replies(w, [c, b, a]);
    const chiefOfStaff = chiefOfStaffFor(w, { fallback: null });
    await chiefOfStaff.run({ kind: "event" });
    w.fakes.reply("claude", "-p", { exitCode: 1, stdout: "usage limit" });

    await expect(chiefOfStaff.run({ kind: "event" })).rejects.toThrow();

    expect(await shown(w)).toEqual(core);
  });

  it("is told how the pipeline stands", async () => {
    const w = await world();
    await three(w);
    await w.store.createTask(w.org.id, { title: "queued", definition: DEF, state: "Todo" });
    writeStartQueue(stateDir(w), { org: "EX", at: w.clock.now.toISOString(), maxConcurrent: 7, running: [], waiting: [] });
    replies(w, []);

    await chiefOfStaffFor(w).run({ kind: "event" });

    const prompt = w.fakes.calls("claude").at(-1)!.args.at(-1)!;
    const facts = JSON.parse(prompt.match(/^Pipeline now: (.*)$/m)![1]!);
    expect(facts).toMatchObject({ agents: { running: 0, max: 7 }, todo: 1, waitingOnYou: { ask: 0, definition: 3, review: 0 } });
  });

  it("starts a new session and looks again when the ordering rules were edited", async () => {
    const w = await world();
    await three(w);
    replies(w, []);
    const orgs = join(w.fakes.root, "orgs");
    const chiefOfStaff = chiefOfStaffFor(w, { env: { ...w.fakes.env, SWARM_BOARD_ORGS_DIR: orgs } });
    await chiefOfStaff.run({ kind: "event" });
    expect(await chiefOfStaff.onLedgerChange()).toBeNull();

    mkdirSync(join(orgs, "EX", "judgment"), { recursive: true });
    writeFileSync(join(orgs, "EX", "judgment", "chief-of-staff.md"), "---\nname: chief-of-staff\ndescription: \"d\"\nused-by: \"u\"\n---\n\n新しい並べ方の規則\n");
    await chiefOfStaff.onLedgerChange();

    const call = w.fakes.calls("claude").at(-1)!;
    expect(call.args).not.toContain("--resume");
    expect(call.args.at(-1)).toContain("新しい並べ方の規則");
  });
});

describe("a review waiting more than 72 h", () => {
  it("is shown first whatever order the Chief of Staff keeps", async () => {
    const w = await world();
    const old = await w.todo({ title: "古い納品" });
    await w.store.claimTask(old.id, { agent: "claude-code" });
    await w.store.submitForReview(old.id, "claude-code", { output: { body: "done" } });
    const fresh = await w.store.createTask(w.org.id, { title: "新しい定義", definition: DEF, priority: 1 });
    replies(w, [fresh.identifier, old.identifier]);
    await chiefOfStaffFor(w).run({ kind: "event" });
    expect(await shown(w)).toEqual([fresh.identifier, old.identifier]);

    w.clock.advance(73 * 3600_000);

    expect(await shown(w)).toEqual([old.identifier, fresh.identifier]);
  });
});
