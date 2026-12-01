import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { board } from "./support.ts";

describe("sb skills extra — the org's own additions to a shipped skill", () => {
  it("prints the org's additions to the skill, without their front matter, and says where they are", async () => {
    const orgs = mkdtempSync(join(tmpdir(), "orgs-"));
    mkdirSync(join(orgs, "ex", "skills", "swarm-board-define"), { recursive: true });
    const file = join(orgs, "ex", "skills", "swarm-board-define", "SKILL.md");
    writeFileSync(file, "---\nname: swarm-board-define\n---\n\nOWN STEP\n");
    const { sb } = await board({ SWARM_BOARD_ORGS_DIR: orgs });

    const r = await sb(["skills", "extra", "swarm-board-define", "--json"]);

    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ name: "swarm-board-define", file, body: "OWN STEP" });
    expect((await sb(["skills", "extra", "swarm-board-define"])).stdout).toContain("OWN STEP");
  });

  it("prints nothing to follow when the org has no additions to the skill", async () => {
    const orgs = mkdtempSync(join(tmpdir(), "orgs-"));
    const { sb } = await board({ SWARM_BOARD_ORGS_DIR: orgs });

    const r = await sb(["skills", "extra", "swarm-board-define", "--json"]);

    expect(r.code).toBe(0);
    expect(r.json()).toMatchObject({ name: "swarm-board-define", file: null, body: null });
  });

  it("warns when the orgs folder is unknown, because the org's additions cannot be seen", async () => {
    const { sb } = await board();
    expect((await sb(["skills", "extra", "swarm-board-define"])).stdout).toContain("SWARM_BOARD_ORGS_DIR");
  });

  it("refuses a name that is not a shipped skill", async () => {
    const { sb } = await board({ SWARM_BOARD_ORGS_DIR: mkdtempSync(join(tmpdir(), "orgs-")) });
    for (const name of ["nothing", "../judgment/priority", "swarm-board-define/../x"]) expect((await sb(["skills", "extra", name])).code, name).toBe(1);
  });
});
