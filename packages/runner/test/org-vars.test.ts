// What every pane of an org is given: the settings `sb` reads there have to be the runner's own.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { orgVars } from "../src/runner.ts";

const stateDir = mkdtempSync(join(tmpdir(), "sb-org-vars-"));
afterAll(() => rmSync(stateDir, { recursive: true, force: true }));

describe("orgVars", () => {
  it("passes on where the org settings are, so a pane reads the same tools.json", () => {
    expect(orgVars({ SWARM_BOARD_ORGS_DIR: "/tmp/elsewhere/orgs" }, stateDir, "EX").SWARM_BOARD_ORGS_DIR).toBe("/tmp/elsewhere/orgs");
    expect(orgVars({}, stateDir, "EX").SWARM_BOARD_ORGS_DIR).toBeUndefined();
  });
});
