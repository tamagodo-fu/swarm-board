import { describe, expect, it } from "vitest";
import { createChiefOfStaff } from "../src/index.ts";
import { DEF, world, type World } from "./support.ts";

const chiefOfStaff = (w: World, extra: Partial<Parameters<typeof createChiefOfStaff>[0]> = {}) =>
  createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now, ...extra });

const answer = (order: string[]) => JSON.stringify({ type: "result", session_id: "s-1", result: JSON.stringify({ order, say: "" }) });

describe("Chief of Staff: Fable 5.2 first, the latest Opus when Fable cannot answer", () => {
  it("runs on Fable 5.2 and lets claude fall back to Opus when Fable is busy", async () => {
    const w = await world();
    await chiefOfStaff(w).run({ kind: "event" });

    const [call] = w.fakes.calls("claude");
    expect(call!.args).toEqual(expect.arrayContaining(["--model", "claude-fable-5-2", "--fallback-model", "opus"]));
  });

  it("asks Opus once when Fable hit its usage limit (claude's own fallback does not cover limits)", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "Define the deck", definition: DEF });
    w.fakes.reply("claude", "-p", { contains: "--model claude-fable-5-2", exitCode: 1, stdout: JSON.stringify({ type: "result", is_error: true, result: "You've hit your Fable limit · resets 3:45pm" }) });
    w.fakes.reply("claude", "-p", { contains: "--model opus", stdout: answer([t.identifier]) });

    const out = await chiefOfStaff(w).run({ kind: "event" });

    expect(out.order).toEqual([t.identifier]);
    expect(w.fakes.calls("claude").map((c) => c.args[c.args.indexOf("--model") + 1])).toEqual(["claude-fable-5-2", "opus"]);
  });

  it("keeps the model the org set", async () => {
    const w = await world();
    await chiefOfStaff(w, { model: "sonnet", fallback: null }).run({ kind: "event" });

    const [call] = w.fakes.calls("claude");
    expect(call!.args).toEqual(expect.arrayContaining(["--model", "sonnet"]));
    expect(call!.args).not.toContain("--fallback-model");
  });
});
