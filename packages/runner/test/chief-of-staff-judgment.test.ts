import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluate, type Ask } from "../src/judgment-eval.ts";
import { improveJudgment } from "../src/judgment-loop.ts";
import { DEFAULT_JUDGMENT_DIR, loadJudgment, skillBody } from "../src/judgment-skill.ts";
import type { InboxView, ChiefOfStaffCase } from "../src/chief-of-staff-cases.ts";
import { claudeResult, DEF, PROPOSING, world } from "./support.ts";

const view = (identifier: string): InboxView => ({ identifier, kind: "definition", title: identifier, project: null, initiative: null, priority: 3, dueDate: null, waitingSince: "2026-11-20T00:00:00Z", snoozed: false });
const routeCase = (text: string, route: ChiefOfStaffCase["gold"]["route"]): ChiefOfStaffCase => ({ kind: "route", id: text, at: "2026-11-24T00:00:00Z", input: { orgName: "Example", views: [view("EX-1")], text, recent: [] }, said: {}, gold: { route }, notes: [] });
const orderCase = (ids: string[], gold: string[]): ChiefOfStaffCase => ({ kind: "order", id: ids.join(), at: "2026-11-24T00:00:00Z", input: { orgName: "Example", views: ids.map(view), text: null, recent: [] }, said: {}, gold: { order: { value: gold, source: "s" } }, notes: [] });
const reply = (x: Record<string, unknown>) => JSON.stringify({ order: [], say: "", route: { kind: "none" }, ...x });

/** Answers by the message found in the prompt (or the first waiting item for an order). */
const answering = (by: Record<string, string>): Ask => async (prompt) => by[Object.keys(by).find((k) => prompt.includes(k))!]!;

const run = (chiefOfStaff: ChiefOfStaffCase[], ask: Ask) =>
  evaluate({ cases: [], chiefOfStaff, initiatives: [], skill: loadJudgment(), ask, label: "current", skillHash: "h", model: "haiku", since: "2026-10-30", until: "2026-11-27", now: new Date("2026-11-27T00:00:00Z") });

describe("scoring the Chief of Staff against its answer key", () => {
  it("the route matches the kind (and the task when the answer names one), or only has to avoid a wrong kind", async () => {
    const cases = [
      routeCase("経費を出して", { value: "new_task", source: "s" }),
      routeCase("EX-1 はこう直して", { value: "task", task: "EX-1", source: "s" }),
      routeCase("予定は?", { not: "new_task", source: "s" }),
      routeCase("壊れた返事", { value: "none", source: "s" }),
    ];
    const r = await run(cases, answering({
      経費を出して: reply({ route: { kind: "new_task", title: "経費" } }),
      "EX-1 はこう直して": reply({ route: { kind: "task", task: "EX-2" } }),
      "予定は?": reply({ route: { kind: "none" } }),
      壊れた返事: "I cannot",
    }));

    expect(r.cases.map((c) => c.points["chief-of-staff-route"])).toEqual([1, 0, 1, 0]);
    expect(r.scores["chief-of-staff-route"]).toEqual({ score: 0.5, n: 4 });
    expect(r.scores.priority.n).toBe(0);
  });

  it("the order scores the pairs of handled items put the way the person did; unknown ids are dropped", async () => {
    const r = await run([orderCase(["EX-1", "EX-2", "EX-3"], ["EX-3", "EX-1"])], async () => reply({ order: ["EX-9", "EX-3", "EX-2"] }));
    // shown: EX-3, EX-2, then EX-1 (left out) → EX-3 before EX-1, as the person did
    expect(r.scores["chief-of-staff-order"]).toEqual({ score: 1, n: 1 });
  });
});

const RULE = "- If an item was filed first → show it first.";

describe("the weekly loop takes in the Chief of Staff", () => {
  it("a rewrite of chief-of-staff.md that orders things the way the person handled them is filed", async () => {
    const w = await world();
    const ready = { definition: DEF, attachments: [{ url: "https://example.com/s", title: "s" }] };
    const a = await w.store.createTask(w.org.id, { title: "A", ...ready });
    const b = await w.store.createTask(w.org.id, { title: "B", ...ready });
    await w.store.act(a.id, "go");
    w.clock.advance(60_000);
    await w.store.act(b.id, "go");
    const skillDir = join(mkdtempSync(join(tmpdir(), "judgment-")), "judgment");
    cpSync(DEFAULT_JUDGMENT_DIR, skillDir, { recursive: true });
    const current = skillBody(readFileSync(join(skillDir, "chief-of-staff.md"), "utf8"));
    w.fakes.reply("claude", "-p", claudeResult(reply({ order: [b.identifier, a.identifier] })));
    w.fakes.reply("claude", "-p", { contains: RULE, ...claudeResult(reply({ order: [a.identifier, b.identifier] })) });
    w.fakes.reply("claude", "-p", { contains: PROPOSING, ...claudeResult(JSON.stringify({ summary: "先に来たものを先に", files: { "chief-of-staff.md": `${current}\n${RULE}` } })) });

    const r = await improveJudgment({
      store: w.store,
      org: "EX",
      env: w.fakes.env,
      stateDir: `${w.fakes.root}/state`,
      skillDir,
      orgDir: join(skillDir, "..", "org"),
      now: () => w.clock.now,
    });

    expect(r.current.scores["chief-of-staff-order"]).toEqual({ score: 0, n: 1 });
    expect(r.proposal!.scores["chief-of-staff-order"]).toEqual({ score: 1, n: 1 });
    expect(r.filed).not.toBeNull();
    const asked = w.fakes.calls("claude").map((c) => c.args.at(-1)!).find((p) => p.includes(PROPOSING));
    expect(asked).toContain('"orderTheyHandled"');
  });
});
