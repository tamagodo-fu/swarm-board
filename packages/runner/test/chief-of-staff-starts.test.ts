import { describe, expect, it } from "vitest";
import { writeStartQueue } from "@swarm-board/cli";
import { chatRules } from "../src/chief-of-staff-window.ts";
import { createChiefOfStaff } from "../src/index.ts";
import { world } from "./support.ts";

describe("Chief of Staff: 「EX-8 動いてる?」 is answered from the runner's start line", () => {
  it("gets each task's start line (started / N-th and why) with the human's message, from the line file", async () => {
    const w = await world();
    const stateDir = `${w.fakes.root}/state`;
    const running = await w.todo({ title: "Running one" });
    await w.store.claimTask(running.id, { agent: "claude-code" });
    w.clock.advance(1000);
    const waiting = await w.todo({ title: "請求の基盤" });
    writeStartQueue(stateDir, {
      org: "EX", at: new Date(w.clock.now.getTime() + 1000).toISOString(), maxConcurrent: 1,
      running: [{ taskId: running.id, identifier: running.identifier, agent: "claude-code", tab: "w9:t1", workspace: "w9" }],
      waiting: [{ taskId: waiting.id, identifier: waiting.identifier, position: 1, reason: "capacity" }],
    });
    await w.store.addOrgMessage(w.org.id, { author: "you", body: `${waiting.identifier} 動いてる?` });

    await createChiefOfStaff({ store: w.store, org: "EX", env: w.fakes.env, stateDir, now: () => w.clock.now }).catchUp();

    const prompt = w.fakes.calls("claude").at(-1)!.args.at(-1)!;
    expect(prompt).toContain(`${waiting.identifier} 請求の基盤: 起動待ち: 1 番目`);
    expect(prompt).toMatch(new RegExp(`${running.identifier} Running one: 起動しました.*w9:t1`));
    expect(prompt).toContain("queue/EX.json");
  });

  it("tells the herdr chat where the line file is", async () => {
    const w = await world();
    expect(chatRules(w.org)).toContain("queue/EX.json");
  });
});
