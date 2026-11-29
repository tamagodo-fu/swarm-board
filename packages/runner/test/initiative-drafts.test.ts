import { describe, expect, it } from "vitest";
import { createInitiativeDrafts } from "../src/index.ts";
import { claudeResult, DEF, valuesOf, world, type World } from "./support.ts";

const HOUR = 3600_000;
// The world's clock starts on Sunday 2026-11-22, 18:00 Japan time, when the drafts are due.
const WEEK = 7 * 24 * HOUR;

async function initiative(w: World, name: string, status: "Active" | "Planned" = "Active") {
  const i = await w.store.createInitiative(w.org.id, { name, status });
  await w.store.createTask(w.org.id, { title: `${name} の仕事`, initiative: i.key, definition: DEF, state: "Todo" });
  return i;
}
function job(w: World) {
  const alerts: string[] = [];
  const drafts = createInitiativeDrafts({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now, onAlert: (m) => alerts.push(m) });
  return { drafts, alerts };
}
const writes = (w: World, health = "atRisk", body = "1 件が未完了です") => w.fakes.reply("claude", "-p", claudeResult(JSON.stringify({ health, body })));
const pending = async (w: World) => (await w.store.listInitiativeDrafts(w.org.id)).map((d) => [d.initiativeKey, d.health, d.body, d.author.name]);

describe("weekly initiative update drafts", () => {
  it("drafts one per Active or imported initiative with tasks on Sunday evening, once a week, with no tools", async () => {
    const w = await world();
    await initiative(w, "Faster delivery");
    await initiative(w, "Not yet", "Planned");
    await w.store.createInitiative(w.org.id, { name: "No tasks", status: "Active" });
    await w.store.importInitiatives(w.org.id, [{ key: "t/KR1", name: "outside" }, { key: "t/KR2", name: "no tasks" }]);
    await w.store.createTask(w.org.id, { title: "外の目標の仕事", initiative: "t/KR1", definition: DEF, state: "Todo" });
    writes(w);
    const { drafts } = job(w);
    w.clock.advance(-60_000);
    expect(await drafts.tick()).toEqual([]);

    w.clock.advance(60_000);
    expect(await drafts.tick()).toEqual(["IN-1", "t/KR1"]);
    expect((await pending(w)).map((d) => d[0]).sort()).toEqual(["IN-1", "t/KR1"]);
    const call = w.fakes.calls("claude").at(-1)!;
    expect(valuesOf(call.args, "--tools")).toEqual([""]);
    expect(call.args.at(-1)).toContain("外の目標の仕事");
    // the week reported: Monday 00:00 Japan time to the moment of drafting
    expect(call.args.at(-1)).toContain('"from": "2026-11-15T15:00:00.000Z",\n  "to": "2026-11-22T09:00:00.000Z"');
    expect(await w.store.listInitiativeUpdates(w.org.id, "IN-1")).toEqual([]);

    w.clock.advance(24 * HOUR);
    expect(await drafts.tick()).toEqual([]);
    // the next Sunday adds new ones beside those nobody decided on
    w.clock.advance(WEEK - 24 * HOUR);
    expect(await drafts.tick()).toEqual(["IN-1", "t/KR1"]);
    expect((await pending(w)).map((d) => d[0]).sort()).toEqual(["IN-1", "IN-1", "t/KR1", "t/KR1"]);
  });

  it("catches up on Monday when it was asleep on Sunday night, and not later", async () => {
    const w = await world();
    await initiative(w, "A");
    writes(w);
    const { drafts } = job(w);
    w.clock.advance(30 * HOUR); // Tuesday 00:00
    expect(await drafts.tick()).toEqual([]);
    w.clock.advance(WEEK - 12 * HOUR); // the next Monday, noon
    expect(await drafts.tick()).toEqual(["IN-1"]);
    expect(w.fakes.calls("claude").at(-1)!.args.at(-1)).toContain('"to": "2026-11-29T15:00:00.000Z"');
  });

  it("drafts at the hour tools.json gives", async () => {
    const w = await world();
    await initiative(w, "A");
    writes(w);
    const drafts = createInitiativeDrafts({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, hour: 21, now: () => w.clock.now });
    expect(await drafts.tick()).toEqual([]);
    w.clock.advance(3 * HOUR);
    expect(await drafts.tick()).toEqual(["IN-1"]);
  });

  it("leaves an initiative the person already updated this week", async () => {
    const w = await world();
    const i = await initiative(w, "A");
    writes(w);
    await w.store.postInitiativeUpdate(w.org.id, i.key, { health: "onTrack", body: "mine" });
    expect(await job(w).drafts.tick()).toEqual([]);
  });

  it("alerts on an unusable reply and tries again half an hour later", async () => {
    const w = await world();
    await initiative(w, "A");
    writes(w, "great");
    const { drafts, alerts } = job(w);
    expect(await drafts.tick()).toEqual([]);
    expect(alerts).toHaveLength(1);
    writes(w);
    expect(await drafts.tick()).toEqual([]);
    w.clock.advance(30 * 60_000);
    expect(await drafts.tick()).toEqual(["IN-1"]);
  });
});
