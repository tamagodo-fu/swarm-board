import { describe, expect, it } from "vitest";
import { pickedModel } from "../src/chief-of-staff-quick.ts";
import { createChiefOfStaff } from "../src/index.ts";
import { DEF, world, type World } from "./support.ts";

const chiefOfStaff = (w: World, extra: Partial<Parameters<typeof createChiefOfStaff>[0]> = {}) =>
  createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now, ...extra });

const answer = (order: string[]) => JSON.stringify({ type: "result", session_id: "s-1", result: JSON.stringify({ order, say: "" }) });

describe("Chief of Staff: Opus 5.6 at low effort, Sonnet when Opus cannot answer", () => {
  it("runs on Opus 5.6 at low effort and lets claude fall back to Sonnet when Opus is busy", async () => {
    const w = await world();
    await chiefOfStaff(w).run({ kind: "event" });

    const [call] = w.fakes.calls("claude");
    expect(call!.args).toEqual(expect.arrayContaining(["--model", "claude-opus-5-6", "--effort", "low", "--fallback-model", "sonnet"]));
  });

  it("asks Sonnet once when Opus hit its usage limit (claude's own fallback does not cover limits)", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "Define the deck", definition: DEF });
    w.fakes.reply("claude", "-p", { contains: "--model claude-opus-5-6", exitCode: 1, stdout: JSON.stringify({ type: "result", is_error: true, result: "You've hit your Opus limit · resets 3:45pm" }) });
    w.fakes.reply("claude", "-p", { contains: "--model sonnet", stdout: answer([t.identifier]) });

    const out = await chiefOfStaff(w).run({ kind: "event" });

    expect(out.order).toEqual([t.identifier]);
    expect(w.fakes.calls("claude").map((c) => c.args[c.args.indexOf("--model") + 1])).toEqual(["claude-opus-5-6", "sonnet"]);
  });

  it("leaves the effort of a model picked in the compose box to claude", async () => {
    const w = await world();
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "status?" });
    await chiefOfStaff(w).catchUp({ model: "Fable 5.2" });

    const [call] = w.fakes.calls("claude");
    expect(call!.args).toEqual(expect.arrayContaining(["--model", "claude-fable-5-2"]));
    expect(call!.args).not.toContain("--effort");
  });

  it("still reads the names a page opened before this change sends", () => {
    expect([pickedModel("Opus 5.5"), pickedModel("Opus 5.6"), pickedModel("Sonnet 5.5"), pickedModel("Sonnet 5.6")]).toEqual(["opus", "opus", "sonnet", "sonnet"]);
  });

  it("keeps the model the org set", async () => {
    const w = await world();
    await chiefOfStaff(w, { model: "sonnet", fallback: null }).run({ kind: "event" });

    const [call] = w.fakes.calls("claude");
    expect(call!.args).toEqual(expect.arrayContaining(["--model", "sonnet"]));
    expect(call!.args).not.toContain("--fallback-model");
  });
});
