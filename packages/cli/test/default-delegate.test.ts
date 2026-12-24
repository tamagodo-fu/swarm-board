import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultDelegate } from "../src/index.ts";
import { board } from "./support.ts";

/** An orgs folder whose org EX has this tools.json. */
function orgs(tools?: string) {
  const dir = mkdtempSync(join(tmpdir(), "sb-default-delegate-"));
  if (tools !== undefined) {
    mkdirSync(join(dir, "ex"));
    writeFileSync(join(dir, "ex", "tools.json"), tools);
  }
  return { SWARM_BOARD_ORGS_DIR: dir };
}
const agents = (...names: string[]) => orgs(JSON.stringify({ runner: { agents: names } }));

describe("the agent a task swarm-board files itself is delegated to", () => {
  it("is the org's first agent when the org does not run Claude Code", () => {
    expect(defaultDelegate(agents("codex"), "EX")).toBe("codex");
  });

  it("stays Claude Code when the org runs it, names no agents, or has no readable settings", () => {
    expect(defaultDelegate(agents("codex", "claude-code"), "EX")).toBe("claude-code");
    for (const env of [orgs(), orgs("{}"), orgs("not json"), agents()]) expect(defaultDelegate(env, "EX")).toBe("claude-code");
  });

  it("goes to the Chief of Staff's errands too", async () => {
    const call = mkdtempSync(join(tmpdir(), "sb-default-delegate-call-"));
    writeFileSync(join(call, "said.txt"), "資料を開いて");
    const { sb } = await board({ ...agents("codex"), SWARM_BOARD_CHIEF_OF_STAFF_CALL: call });

    const r = await sb(["chief-of-staff", "delegate", "--title", "資料を開く", "--said", "資料を開いて", "--json"]);

    expect(r.code, r.stderr).toBe(0);
    expect(r.json().delegate).toBe("codex");
  });
});
