import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { board } from "./support.ts";

function saved(state: string, at: string, label: string, priority: number | null) {
  const dir = join(state, "judgment", "evals", "EX");
  mkdirSync(dir, { recursive: true });
  const scores = { routing: { score: 1, n: 2 }, priority: { score: priority, n: priority === null ? 0 : 5 } };
  writeFileSync(join(dir, `${at.slice(0, 10)}-${label}.json`), JSON.stringify({ at, label, since: "2026-10-28", until: at.slice(0, 10), scores, usage: { calls: 7, costUsd: 0.12 } }));
}

describe("sb judgment scores", () => {
  it("shows the skill in use: the latest score per judgement and its trend, leaving out proposals", async () => {
    const state = mkdtempSync(join(tmpdir(), "sb-state-"));
    saved(state, "2026-11-18T01:00:00.000Z", "current", 0.5);
    saved(state, "2026-11-25T01:00:00.000Z", "current", 0.75);
    saved(state, "2026-11-25T01:05:00.000Z", "proposal", 0.9);
    const { sb } = await board({ SWARM_BOARD_STATE_DIR: state });

    const r = await sb(["judgment", "scores"]);

    expect(r.code).toBe(0);
    expect(r.stdout).toContain("2026-10-28 .. 2026-11-25 (7 cases, $0.12)");
    expect(r.stdout).toContain("priority\t0.75\t5\t2026-11-18 0.50 → 2026-11-25 0.75");
    expect(r.stdout).not.toContain("0.90");
    expect((await sb(["judgment", "scores", "--json"])).json().rows).toHaveLength(2);
  });

  it("says so when nothing was evaluated yet", async () => {
    const { sb } = await board({ SWARM_BOARD_STATE_DIR: mkdtempSync(join(tmpdir(), "sb-state-")) });
    expect((await sb(["judgment", "scores"])).stdout).toBe("no evaluation yet\n");
  });
});
