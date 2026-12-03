import { describe, expect, it } from "vitest";
import { createChiefOfStaff } from "../src/index.ts";
import { DEF, world } from "./support.ts";

describe("inbox order: Initiative work first, chore bundles last", () => {
  it("puts tasks that move a Key Result (or are Urgent) before chores, and bundles at the end, keeping the Chief of Staff's order within each", async () => {
    const w = await world();
    const mk = (title: string, extra = {}) => w.store.createTask(w.org.id, { title, definition: DEF, ...extra });
    const bundle = await mk("雑務の束: 共有の承認(2 件)", { labels: ["chore-bundle"] });
    const chore = await mk("経費の申請");
    const urgent = await mk("役員への返信", { priority: 1 });
    const kr1 = await mk("agent 利用の週次集計", { initiative: "room/KR1-1" });
    const kr2 = await mk("社内勉強会の設計", { initiative: "room/KR1-2" });
    const proposed = [bundle, chore, kr2, urgent, kr1].map((t) => t.identifier);
    w.fakes.reply("claude", "-p", { stdout: JSON.stringify({ type: "result", session_id: "s", result: JSON.stringify({ order: proposed, say: "" }) }) });

    const out = await createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now }).run({ kind: "event" });

    expect(out.order).toEqual([kr2, urgent, kr1, chore, bundle].map((t) => t.identifier));
  });
});
