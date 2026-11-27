// The secretary's replies carry the tasks they talk about, so the screen can put each one's decision card under them.
import { describe, expect, it } from "vitest";
import { createSecretary } from "../src/index.ts";
import { DEF, world, type World } from "./support.ts";

const secretary = (w: World) =>
  createSecretary({ store: w.store, org: "EX", env: { ...w.fakes.env, SWARM_BOARD_DB: w.dbPath }, stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });

function replies(w: World, say: string, run?: string) {
  const result = JSON.stringify({ order: [], say, route: { kind: "none" } });
  w.fakes.reply("claude", "-p", { stdout: JSON.stringify({ type: "result", session_id: "s1", result }), ...(run ? { run } : {}) });
}

const lastReply = async (w: World) => (await w.store.listOrgMessages(w.org.id)).filter((m) => m.author === "secretary").at(-1)!;

describe("secretary: the tasks a reply talks about", () => {
  it("refers to the task it acted on and to the waiting tasks it names", async () => {
    const w = await world();
    const pushed = await w.store.createTask(w.org.id, { title: "配布の段取り", priority: 3, definition: DEF });
    const named = await w.store.createTask(w.org.id, { title: "資料", definition: DEF });
    await w.store.createTask(w.org.id, { title: "ほか", definition: DEF });
    replies(w, `カードを下に出します。${named.identifier} も待っています。`, `sb secretary priority ${pushed.identifier} urgent --said '優先して'`);

    await w.store.addOrgMessage(w.org.id, { author: "you", body: `${pushed.identifier} 優先して` });
    await secretary(w).catchUp();

    expect((await lastReply(w)).refs).toEqual([pushed.identifier, named.identifier]);
  });

  it("does not take a longer number for the task (EX-1 is not named by EX-10)", async () => {
    const w = await world();
    const t = await w.store.createTask(w.org.id, { title: "資料", definition: DEF });
    replies(w, `${t.identifier}0 は見つかりません。`);

    await w.store.addOrgMessage(w.org.id, { author: "you", body: "どう?" });
    await secretary(w).catchUp();

    expect((await lastReply(w)).refs).toEqual([]);
  });

  it("tells the model the screen shows the decision card, instead of listing the points and sending the human to buttons", async () => {
    const w = await world();
    replies(w, "了解");

    await w.store.addOrgMessage(w.org.id, { author: "you", body: "これ優先して" });
    await secretary(w).catchUp();

    const prompt = w.fakes.calls("claude").at(-1)!.args.at(-1)!;
    expect(prompt).toContain("decision card");
    expect(prompt).not.toContain("the Inbox buttons");
  });
});
