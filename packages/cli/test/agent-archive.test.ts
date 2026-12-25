// tools.json `agentArchive`: whether an agent needs the person's words to archive an unassigned task.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { unassignedArchiveNeedsWordsFor } from "../src/agent-archive.ts";
import { openStoreFromEnv } from "../src/open.ts";

const root = mkdtempSync(join(tmpdir(), "sb-agent-archive-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
/** The environment of a board whose org EX has `tools` as its tools.json (null: no file). */
function envWith(tools: unknown) {
  const dir = join(root, String(n++));
  mkdirSync(join(dir, "orgs", "ex"), { recursive: true });
  if (tools !== null) writeFileSync(join(dir, "orgs", "ex", "tools.json"), typeof tools === "string" ? tools : JSON.stringify(tools));
  return { SWARM_BOARD_ORGS_DIR: join(dir, "orgs"), SWARM_BOARD_STATE_DIR: join(dir, "state"), SWARM_BOARD_DB: join(dir, "board.db") };
}
const needs = (tools: unknown) => unassignedArchiveNeedsWordsFor(envWith(tools))("EX");
const ON = { agentArchive: { unassignedNeedsWords: true } };

describe("agentArchive settings", () => {
  it("asks for no words unless the org says so", () => {
    expect(needs(null)).toBe(false);
    expect(needs({})).toBe(false);
    expect(needs({ agentArchive: { unassignedNeedsWords: false } })).toBe(false);
    expect(needs(ON)).toBe(true);
  });

  it("keeps the tasks when the setting cannot be read as written", () => {
    for (const tools of ["{ not json", { agentArchive: true }, { agentArchive: { unassignedNeedsWord: true } }, { agentArchive: { unassignedNeedsWords: "yes" } }]) {
      expect(needs(tools)).toBe(true);
    }
  });

  it("reaches the ledger opened from the environment", async () => {
    const store = await openStoreFromEnv(envWith(ON));
    try {
      const org = await store.createOrg({ key: "EX", name: "Example" });
      const t = await store.createTask(org.id, { title: "mine", state: "Backlog" });
      await expect(store.agentMove(t.id, "Canceled", { agent: "codex", reason: "tidying up" })).rejects.toMatchObject({ code: "validation" });
    } finally {
      await store.close();
    }
  });
});
