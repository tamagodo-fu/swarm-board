import { describe, expect, it } from "vitest";
import { createOneOnOne } from "../src/index.ts";
import { world, type World } from "./support.ts";

const MEETING = { start: "2026-11-27T11:00:00+09:00", title: "佐藤 / Taro 1on1", with: "sato@example.com", url: "https://calendar.google.com/calendar/event?eid=abc" };

function calendarHas(w: World, meetings: unknown[], more: object = {}) {
  w.fakes.reply("claude", "-p", {
    contains: "list_events",
    stdout: JSON.stringify({ type: "result", result: JSON.stringify({ ok: true, meetings, ...more }) }),
  });
}

function briefFor(w: World, initiative?: string) {
  const alerts: string[] = [];
  const job = createOneOnOne({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, project: "hub", initiative, now: () => w.clock.now, onAlert: (m) => alerts.push(m) });
  const tasks = () => w.store.listTasks(w.org.id, { includeCanceled: true });
  return { job, alerts, tasks };
}

const THU_1759 = "2026-11-26T08:59:00.000Z"; // Japan time 17:59
const MIN = 60_000;

describe("1:1 brief task", () => {
  it("files one task for the next business day on the first tick after 18:00 on a weekday", async () => {
    const w = await world();
    calendarHas(w, [MEETING]);
    const { job, tasks } = briefFor(w);
    w.clock.now = new Date(THU_1759);
    await job.tick();
    expect(w.fakes.calls("claude")).toEqual([]);

    w.clock.advance(2 * MIN);
    await job.tick();

    const [t] = await tasks();
    expect(t).toMatchObject({
      title: "1 対 1 の事前まとめ(2026-11-27)", labels: ["kind=oneonone"], state: { name: "Todo" },
      project: "hub", dueDate: "2026-11-27", priority: 3, drafting: false,
    });
    expect(t!.definition!.acceptance.length).toBeGreaterThan(0);
    expect(t!.attachments[0]!.url).toBe(MEETING.url);
    expect(t!.description).toContain("sato@example.com");
  });

  it("does not file a second one the same day", async () => {
    const w = await world();
    calendarHas(w, [MEETING]);
    const { job, tasks } = briefFor(w);
    w.clock.now = new Date("2026-11-26T09:01:00.000Z");
    await job.tick();
    w.clock.advance(60 * MIN);
    await job.tick();

    expect(await tasks()).toHaveLength(1);
    expect(w.fakes.calls("claude")).toHaveLength(1);
  });

  it("on Friday looks at Monday, and does nothing at the weekend", async () => {
    const w = await world();
    calendarHas(w, [MEETING]);
    const { job, tasks } = briefFor(w);
    for (const at of ["2026-11-28T10:00:00.000Z", "2026-11-29T10:00:00.000Z"]) {
      w.clock.now = new Date(at); // Saturday and Sunday 19:00 in Japan
      await job.tick();
    }
    expect(w.fakes.calls("claude")).toEqual([]);

    w.clock.now = new Date("2026-11-27T10:00:00.000Z");
    await job.tick();
    expect((await tasks())[0]!.title).toContain("2026-11-30");
  });

  it("files nothing on a day with no 1:1", async () => {
    const w = await world();
    calendarHas(w, []);
    const { job, tasks } = briefFor(w);
    w.clock.now = new Date("2026-11-26T09:01:00.000Z");

    await job.tick();
    w.clock.advance(60 * MIN);
    await job.tick();

    expect(await tasks()).toEqual([]);
    expect(w.fakes.calls("claude")).toHaveLength(1);
  });

  it("tries again after a failed calendar read", async () => {
    const w = await world();
    calendarHas(w, [], { ok: false, error: "calendar not connected" });
    const { job, alerts, tasks } = briefFor(w);
    w.clock.now = new Date("2026-11-26T09:01:00.000Z");
    await job.tick();
    expect(alerts.join("\n")).toContain("calendar not connected");

    calendarHas(w, [MEETING]);
    w.clock.advance(15 * MIN);
    await job.tick();

    expect(await tasks()).toHaveLength(1);
  });

  it("goes straight to Todo when tools.json names an Initiative for it", async () => {
    const w = await world();
    calendarHas(w, [MEETING]);
    const { job, tasks } = briefFor(w, "room/KR1-1");
    w.clock.now = new Date("2026-11-26T09:01:00.000Z");

    await job.tick();

    expect((await tasks())[0]).toMatchObject({ state: { name: "Todo" }, initiative: "room/KR1-1" });
  });
});
