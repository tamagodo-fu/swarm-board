// The files kept under the Chief of Staff's old name move to the new one once, at start: the state folder,
// the org's own judgement rules, and the judgement ids in the saved evaluations.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { moveChiefOfStaffFiles, readChiefOfStaffOrder } from "../src/index.ts";
import { loadEvalsOf } from "../src/judgment.ts";

let root: string;
let stateDir: string;
let orgsDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sb-chief-of-staff-move-"));
  stateDir = join(root, "state");
  orgsDir = join(root, "orgs");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};
const OLD_RULES = "---\nname: secretary\ndescription: 並べ順と振り分け\n---\n\n- swarm-board への要望 → sb secretary dev。\n- \"進めて\" → sb secretary now。\n";

describe("moving the state folder", () => {
  it("reads the order, the decisions and the chat settings kept under secretary/ after the move, and does nothing the next time", () => {
    put(join(stateDir, "secretary", "EX.json"), JSON.stringify({ order: ["EX-2", "EX-1"], arranged: true }));
    put(join(stateDir, "secretary", "decisions", "EX", "d1.json"), "{}");
    put(join(stateDir, "secretary", "chat", "EX-settings.json"), "{}");

    moveChiefOfStaffFiles(stateDir);
    moveChiefOfStaffFiles(stateDir);

    expect(readChiefOfStaffOrder(stateDir, "EX")).toEqual({ order: ["EX-2", "EX-1"], arranged: true });
    expect(existsSync(join(stateDir, "chief-of-staff", "decisions", "EX", "d1.json"))).toBe(true);
    expect(existsSync(join(stateDir, "chief-of-staff", "chat", "EX-settings.json"))).toBe(true);
    expect(existsSync(join(stateDir, "secretary"))).toBe(false);
  });

  it("leaves both where the new folder is already there", () => {
    put(join(stateDir, "secretary", "EX.json"), JSON.stringify({ order: ["EX-1"] }));
    put(join(stateDir, "chief-of-staff", "EX.json"), JSON.stringify({ order: ["EX-9"] }));

    moveChiefOfStaffFiles(stateDir);

    expect(readChiefOfStaffOrder(stateDir, "EX")).toEqual({ order: ["EX-9"] });
    expect(existsSync(join(stateDir, "secretary", "EX.json"))).toBe(true);
  });

  it("does nothing on a state folder that never had the old name, or none at all", () => {
    expect(() => moveChiefOfStaffFiles(stateDir, orgsDir)).not.toThrow();
    expect(existsSync(stateDir)).toBe(false);
  });
});

describe("moving the org's own judgement rules", () => {
  it("renames secretary.md to chief-of-staff.md, with its name and the commands it names in the new name", () => {
    put(join(orgsDir, "ex", "judgment", "secretary.md"), OLD_RULES);
    put(join(orgsDir, "ex", "judgment", "triage.md"), "---\nname: triage\n---\n\n- 自分の規則\n");

    moveChiefOfStaffFiles(stateDir, orgsDir);
    moveChiefOfStaffFiles(stateDir, orgsDir);

    const dir = join(orgsDir, "ex", "judgment");
    expect(existsSync(join(dir, "secretary.md"))).toBe(false);
    expect(readFileSync(join(dir, "chief-of-staff.md"), "utf8")).toBe(
      "---\nname: chief-of-staff\ndescription: 並べ順と振り分け\n---\n\n- swarm-board への要望 → sb chief-of-staff dev。\n- \"進めて\" → sb chief-of-staff now。\n",
    );
    expect(readFileSync(join(dir, "triage.md"), "utf8")).toBe("---\nname: triage\n---\n\n- 自分の規則\n");
  });

  it("keeps the org's chief-of-staff.md where it already has one", () => {
    put(join(orgsDir, "ex", "judgment", "secretary.md"), OLD_RULES);
    put(join(orgsDir, "ex", "judgment", "chief-of-staff.md"), "new");

    moveChiefOfStaffFiles(stateDir, orgsDir);

    expect(readFileSync(join(orgsDir, "ex", "judgment", "chief-of-staff.md"), "utf8")).toBe("new");
    expect(existsSync(join(orgsDir, "ex", "judgment", "secretary.md"))).toBe(true);
  });
});

describe("renaming the judgements in the saved evaluations", () => {
  it("keeps each score's trend under the new judgement id", () => {
    const saved = (at: string, route: number) => ({
      at, label: "current", since: at, until: at, usage: { calls: 1, costUsd: 0 },
      scores: { "secretary-route": { score: route, n: 4 }, "secretary-order": { score: 1, n: 2 }, intake: { score: 0.5, n: 6 } },
      cases: [{ judgment: "secretary-route", id: "c1" }],
    });
    put(join(stateDir, "judgment", "evals", "EX", "2026-11-23-current.json"), JSON.stringify(saved("2026-11-23T00:00:00Z", 0.5)));
    put(join(stateDir, "judgment", "evals", "EX", "2026-11-30-current.json"), JSON.stringify(saved("2026-11-30T00:00:00Z", 0.75)));

    moveChiefOfStaffFiles(stateDir);
    moveChiefOfStaffFiles(stateDir);

    const evals = loadEvalsOf(stateDir, "EX");
    expect(evals.map((e) => e.scores["chief-of-staff-route"]?.score)).toEqual([0.5, 0.75]);
    expect(evals.map((e) => Object.keys(e.scores).sort())).toEqual([0, 1].map(() => ["chief-of-staff-order", "chief-of-staff-route", "intake"]));
    expect(readFileSync(join(stateDir, "judgment", "evals", "EX", "2026-11-30-current.json"), "utf8")).not.toContain("secretary");
  });
});
