import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runCli } from "@swarm-board/cli";
import { world } from "./support.ts";
import { createFeedbackMonitor, outcomes } from "../src/learning-feedback.ts";
import { jobsFor } from "../src/org-config.ts";

describe("activity-based feedback", () => {
  it("requires explicit opt-in and does not treat unresolved submissions as success", async () => {
    expect(jobsFor({ shapingReview: { enabled: true } }).shapingReview?.evolution).toBeFalsy();
    expect(jobsFor({ shapingReview: { enabled: true, evolution: true } }).shapingReview?.evolution).toBe(true);
    const w = await world();
    const t = await w.todo({ labels: ["kind=reply"] });
    await w.store.claimTask(t.id, { agent: "local-text" });
    await w.store.submitForReview(t.id, "local-text", { output: { body: "private" } });
    const snapshot = async () => outcomes(t, await w.store.listEvents(t.id));
    expect(await snapshot()).toMatchObject({ outcome: "pending", agent: "local-text", kind: "reply" });
    const events = await w.store.listEvents(t.id);
    expect(outcomes({ ...t, labels: [], description: "Browser-Read: https://example.com/" }, events)?.kind).toBe("browser-read");
    expect(outcomes({ ...t, labels: [], description: "sample" }, events)?.kind).toBe("text");
    await w.store.act(t.id, "reject", { comment: "please fix" });
    expect((await snapshot())?.outcome).toBe("corrected");
    await w.store.undo(w.org.id);
    expect((await snapshot())?.outcome).toBe("pending");
    await w.store.act(t.id, "go");
    expect((await snapshot())?.outcome).toBe("approved");
  });
  it("groups repeated interventions, deduplicates across restarts, stores no raw messages", async () => {
    const w = await world();
    const stateDir = join(w.fakes.root, "state");
    const monitor = () => createFeedbackMonitor({ store: w.store, org: "EX", stateDir, now: () => w.clock.now });
    for (let i = 0; i < 3; i++) {
      const t = await w.todo({ labels: ["kind=reply"] });
      await w.store.claimTask(t.id, { agent: "local-text" });
      await w.store.submitForReview(t.id, "local-text", { output: { body: "sensitive draft" } });
      await w.store.act(t.id, "reject", { comment: "sensitive correction" });
      if (i < 2) expect(await monitor().tick()).toEqual([]);
    }
    expect(await monitor().tick()).toHaveLength(1);
    expect(await monitor().tick()).toEqual([]);
    const tasks = (await w.store.listTasks(w.org.id)).filter((t) => t.labels.includes("learning-review"));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.state.name).toBe("Triage");
    const saved = readFileSync(join(stateDir, "learning", "EX", "activity.json"), "utf8");
    expect(saved).not.toContain("sensitive");
    expect(JSON.parse(saved).groups[0].corrected).toBe(3);
    let stdout = "";
    expect(
      await runCli(["judgment", "learning", "--json"], {
        store: w.store,
        env: { SWARM_BOARD_STATE_DIR: stateDir },
        stdout: (s) => {
          stdout += s;
        },
        stderr: () => {},
        readStdin: async () => "",
        pollMs: 10,
      }),
    ).toBe(0);
    expect(JSON.parse(stdout).activity.groups[0].corrected).toBe(3);
  });
  it("files at most one review a week, and the group that waited goes first", async () => {
    const w = await world();
    const monitor = createFeedbackMonitor({ store: w.store, org: "EX", stateDir: join(w.fakes.root, "state"), now: () => w.clock.now });
    const correct = async (kind: string, count: number) => {
      for (let i = 0; i < count; i++) {
        const t = await w.todo({ labels: ["kind=" + kind] });
        await w.store.claimTask(t.id, { agent: "local-text" });
        await w.store.submitForReview(t.id, "local-text", { output: { body: "draft" } });
        await w.store.act(t.id, "reject", { comment: "fix" });
      }
    };
    const cards = async () =>
      (await w.store.listTasks(w.org.id, { includeCanceled: true })).filter((t) => t.labels.includes("learning-review"));
    const tick = async () => {
      w.clock.advance(600_000);
      return monitor.tick();
    };

    await correct("reply", 4);
    await correct("explore", 3);
    expect(await tick()).toHaveLength(1);
    const first = (await cards())[0]!;
    expect(first.labels).toContain("learning:reply:local-text");

    await w.store.act(first.id, "archive");
    await correct("reply", 5);
    w.clock.advance(5 * 86_400_000);
    expect(await tick()).toEqual([]);

    w.clock.advance(2 * 86_400_000);
    expect(await tick()).toHaveLength(1);
    expect((await cards()).filter((t) => t.id !== first.id).map((t) => t.labels[1])).toEqual(["learning:explore:local-text"]);
  });
});
