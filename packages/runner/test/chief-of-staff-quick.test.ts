// A quick question to the Chief of Staff is first given to a light model in a new, read-only session: it answers on the
// spot, or hands the message on to the Chief of Staff as before (docs/quick-answer-routing.md).
import { addChatFile } from "@swarm-board/cli";
import { describe, expect, it } from "vitest";
import { createChiefOfStaff } from "../src/index.ts";
import { claudeResult, valuesOf, world, type World } from "./support.ts";

const stateDir = (w: World) => `${w.fakes.root}/state`;
const env = (w: World) => ({ ...w.fakes.env, SWARM_BOARD_DB: w.dbPath });
const chiefOfStaff = (w: World) => createChiefOfStaff({ store: w.store, org: "EX", env: env(w), stateDir: stateDir(w), now: () => w.clock.now });
const QUICK = "claude-haiku-5-5";
const models = (w: World) => w.fakes.calls("claude").filter((c) => c.args.includes("-p")).map((c) => c.args[c.args.indexOf("--model") + 1]);
const quickSays = (w: World, out: object) => w.fakes.reply("claude", "-p", { contains: `--model ${QUICK}`, ...claudeResult(JSON.stringify(out)) });
const chiefSays = (w: World, say: string) => w.fakes.reply("claude", "-p", { contains: "--model claude-fable-5-2", ...claudeResult(JSON.stringify({ order: [], say, route: { kind: "none" } })) });
const lines = async (w: World) => (await w.store.listOrgMessages(w.org.id)).filter((m) => m.author === "chief-of-staff").map((m) => m.body);

describe("quick answers", () => {
  it("answers a simple question on the spot with the light model, read only, and the Chief of Staff is not asked", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "Reply to legal" });
    quickSays(w, { answer: `${t.identifier} は Triage です。` });
    chiefSays(w, "Chief of Staff の答え");
    await w.store.addOrgMessage(w.org.id, { author: "you", body: `${t.identifier} はいまどうなってる?` });

    await chiefOfStaff(w).catchUp();

    expect(models(w)).toEqual([QUICK]);
    const [call] = w.fakes.calls("claude");
    expect(call!.args).not.toContain("--resume");
    const allowed = valuesOf(call!.args, "--allowedTools");
    expect(allowed.length).toBeGreaterThan(0);
    expect(allowed.every((a) => !a.includes("chief-of-staff"))).toBe(true);
    const said = await lines(w);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(`${t.identifier} は Triage です。`);
    expect(said[0]).toContain("速答");
    expect((await w.store.getTask(t.id))!.version).toBe(t.version);
  });

  it("hands the message to the Chief of Staff when the light model escalates", async () => {
    const w = await world();
    quickSays(w, { escalate: true });
    chiefSays(w, "Chief of Staff が答えます");
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "EX-1 の優先度を上げて" });

    await chiefOfStaff(w).catchUp();

    expect(models(w)).toEqual([QUICK, "claude-fable-5-2"]);
    expect(await lines(w)).toEqual(["Chief of Staff が答えます"]);
  });

  it("hands the message to the Chief of Staff when the light model fails", async () => {
    const w = await world();
    w.fakes.reply("claude", "-p", { contains: `--model ${QUICK}`, exitCode: 1, stdout: JSON.stringify({ type: "result", is_error: true, result: "boom" }) });
    chiefSays(w, "答えです");
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "EX-1 は?" });

    await chiefOfStaff(w).catchUp();

    expect(models(w)).toEqual([QUICK, "claude-fable-5-2"]);
    expect(await lines(w)).toEqual(["答えです"]);
  });

  it("does not use the light model for a message with files", async () => {
    const w = await world();
    quickSays(w, { answer: "速い答え" });
    chiefSays(w, "見ました");
    const id = "0b8f5c1e-6a2d-4f43-9a51-2d1f3c4b5a61";
    addChatFile(stateDir(w), w.org.id, id, "要件.md", new TextEncoder().encode("x"));
    await w.store.addOrgMessage(w.org.id, { id, author: "you", body: "これを見て" });

    await chiefOfStaff(w).catchUp();

    expect(models(w)).toEqual(["claude-fable-5-2"]);
  });

  it("a model picked in the compose box skips the light model and reaches claude by its id", async () => {
    const w = await world();
    quickSays(w, { answer: "速い答え" });
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "EX-1 は?" });
    await chiefOfStaff(w).catchUp({ model: "Fable 5.2" });
    expect(models(w)).toEqual(["claude-fable-5-2"]);

    await w.store.addOrgMessage(w.org.id, { author: "you", body: "EX-2 は?" });
    await chiefOfStaff(w).catchUp({ model: "Sonnet 5.5" });
    expect(models(w).at(-1)).toBe("sonnet");
  });

  it("「自動」 goes through the light model", async () => {
    const w = await world();
    quickSays(w, { answer: "速い答え" });
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "EX-1 は?" });

    await chiefOfStaff(w).catchUp({ model: "自動" });

    expect(models(w)).toEqual([QUICK]);
  });

  it("keeps the answers in order: after a message handed on, the next one is not answered ahead of it", async () => {
    const w = await world();
    quickSays(w, { escalate: true });
    chiefSays(w, "答えです");
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "EX-1 を承認して" });
    await w.store.addOrgMessage(w.org.id, { author: "you", body: "EX-2 は?" });

    await chiefOfStaff(w).catchUp();

    expect(models(w).filter((m) => m === QUICK)).toHaveLength(1);
  });
});
