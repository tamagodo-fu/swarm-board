import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createInitiativeImport } from "../src/index.ts";
import { world, type World } from "./support.ts";

const HOUR = 3600_000;

function importer(w: World, command = "cat initiatives.json", cwd = w.fakes.root) {
  const alerts: string[] = [];
  const job = createInitiativeImport({ store: w.store, org: "EX", env: w.fakes.env, command, cwd, now: () => w.clock.now, onAlert: (m) => alerts.push(m) });
  return { job, alerts };
}
const writes = (w: World, value: unknown) => writeFileSync(join(w.fakes.root, "initiatives.json"), JSON.stringify(value));
const keys = async (w: World) => (await w.store.listInitiatives(w.org.id)).map((i) => [i.key, i.name, i.parentKey, i.missingSince !== null]);

describe("initiative import: a command that prints JSON", () => {
  it("imports at start, then once an hour; a key that is gone is marked, not deleted", async () => {
    const w = await world();
    writes(w, [{ key: "t/O1", name: "O1" }, { key: "t/KR1", name: "KR1", parentKey: "t/O1" }]);
    const { job } = importer(w);
    await job.tick();
    expect(await keys(w)).toEqual([["t/KR1", "KR1", "t/O1", false], ["t/O1", "O1", null, false]]);

    writes(w, [{ key: "t/O1", name: "O1 v2" }]);
    w.clock.advance(HOUR - 1000);
    await job.tick();
    expect((await keys(w))[1]![1]).toBe("O1");
    w.clock.advance(1000);
    await job.tick();
    expect(await keys(w)).toEqual([["t/KR1", "KR1", "t/O1", true], ["t/O1", "O1 v2", null, false]]);
  });

  it("changes nothing and says why when the command fails or prints something else", async () => {
    const w = await world();
    writes(w, [{ key: "t/O1", name: "O1" }]);
    await importer(w).job.tick();
    for (const command of ["exit 1", "echo not-json", "echo '{}'", `echo '[{"key":"x"}]'`, `echo '[{"key":"x","name":1}]'`]) {
      const { job, alerts } = importer(w, command);
      await job.tick();
      expect(alerts, command).toHaveLength(1);
    }
    expect(await keys(w)).toEqual([["t/O1", "O1", null, false]]);
  });

  it("runs the example org's command as shipped", async () => {
    const w = await world();
    const { job, alerts } = importer(w, "cat initiatives.json", join(import.meta.dirname, "../../../orgs/example"));
    await job.tick();
    expect(alerts).toEqual([]);
    expect((await keys(w)).map((k) => [k[0], k[2]])).toEqual([
      ["example-company/KR1-1", "example-company/O1"],
      ["example-company/O1", null],
      ["example-support/KR1-1", "example-company/KR1-1"],
    ]);
  });
});
