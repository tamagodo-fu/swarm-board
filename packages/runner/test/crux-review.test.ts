import { describe, expect, it } from "vitest";
import { createCruxReview, CRUX_LABEL, jobsFor } from "../src/index.ts";
import { world, type World } from "./support.ts";

const HOUR = 3600_000;
const WEEK = 7 * 24 * HOUR;
// The world's clock starts on Sunday 2026-11-22, 18:00 Japan time; Monday 08:00 is 14 hours later.
const TO_MONDAY_8 = 14 * HOUR;

function job(w: World, opts: { hour?: number; project?: string } = {}) {
  return createCruxReview({ store: w.store, org: "EX", stateDir: `${w.fakes.root}/state`, now: () => w.clock.now, ...opts });
}
const reviews = async (w: World) => (await w.store.listTasks(w.org.id)).filter((t) => t.labels.includes(CRUX_LABEL));

describe("weekly crux review", () => {
  it("files one Todo task with a definition on Monday morning, once a week", async () => {
    const w = await world();
    const crux = job(w, { project: "notes" });
    w.clock.advance(TO_MONDAY_8 - 60_000);
    expect(await crux.tick()).toBeNull();

    w.clock.advance(60_000);
    const filed = await crux.tick();
    expect(filed).not.toBeNull();
    const [task] = await reviews(w);
    expect(task!.identifier).toBe(filed);
    expect(task!.state.name).toBe("Todo");
    expect(task!.project).toBe("notes");
    expect(task!.title).toContain("2026-11-23");
    expect(task!.definition?.acceptance.length).toBeGreaterThan(0);

    w.clock.advance(2 * HOUR);
    expect(await crux.tick()).toBeNull();
    // a new runner (state folder kept) does not file it twice either
    expect(await job(w).tick()).toBeNull();

    // the next Monday files a new one once last week's is closed
    await w.store.move(task!.id, "Canceled");
    w.clock.advance(WEEK - 2 * HOUR);
    const next = await crux.tick();
    expect(next).not.toBeNull();
    expect(next).not.toBe(filed);
  });

  it("catches up on Tuesday when it was asleep on Monday, and not later", async () => {
    const w = await world();
    const crux = job(w);
    w.clock.advance(TO_MONDAY_8 + 24 * HOUR); // Tuesday 08:00
    expect(await crux.tick()).not.toBeNull();

    const late = await world();
    late.clock.advance(TO_MONDAY_8 + 48 * HOUR); // Wednesday 08:00
    expect(await job(late).tick()).toBeNull();
  });

  it("does not file again while last week's review is still open", async () => {
    const w = await world();
    const crux = job(w);
    w.clock.advance(TO_MONDAY_8);
    await crux.tick();
    w.clock.advance(WEEK);
    expect(await crux.tick()).toBeNull();
    expect(await reviews(w)).toHaveLength(1);
  });

  it("follows the hour in the settings", async () => {
    const w = await world();
    const crux = job(w, { hour: 10 });
    w.clock.advance(TO_MONDAY_8);
    expect(await crux.tick()).toBeNull();
    w.clock.advance(2 * HOUR);
    expect(await crux.tick()).not.toBeNull();
  });
});

describe("jobsFor: crux review", () => {
  it("is off unless tools.json turns it on", () => {
    expect(jobsFor({})).toMatchObject({ cruxReview: null });
    expect(jobsFor({ cruxReview: { enabled: true, hour: 9, project: "notes" } })).toMatchObject({ cruxReview: { hour: 9, project: "notes" } });
  });
});

describe("weekly crux review: no task for a goal itself", () => {
  it("forbids filing a goal's attainment as a task and re-filing an archived proposal", async () => {
    const w = await world();
    w.clock.advance(TO_MONDAY_8);
    await job(w).tick();
    const [review] = await reviews(w);
    const text = review!.definition!.acceptance.join("\n");
    expect(text).not.toContain("kr-task");
    expect(text).toContain("達成そのものを題や成果にしたタスクは起票していない");
    expect(text).toContain("アーカイブされた起票案");
  });
});
