// The weekly practice of moving each org: quiet while it goes well, one card in the Inbox when it does not.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Practice } from "@swarm-board/cli";
import { CommandError } from "../src/exec.ts";
import { createOrgPractice } from "../src/org-practice.ts";
import { board } from "./support.ts";

const DAY = 24 * 3600_000;

/** A board of EX, FX and GX in a ledger each, and an `sb org practice` whose answers the test gives. */
async function weekly(problems: Record<string, string[]> = {}) {
  const b = await board("a ledger per org");
  let now = Date.parse("2026-03-02T00:00:00Z");
  const ran: string[] = [];
  const alerts: string[] = [];
  const answer = { ...problems };
  const practice = createOrgPractice({
    store: b.store,
    stateDir: b.stateDir,
    env: b.env,
    keys: ["EX", "FX", "ALL"],
    project: "swarm-board",
    now: () => new Date(now),
    onAlert: (m) => alerts.push(m),
    practise: async (key) => {
      ran.push(key);
      if (answer[key]?.[0] === "no answer") throw new CommandError("node", 1, "Cannot find module");
      const p: Practice = { key, at: new Date(now).toISOString(), problems: answer[key] ?? [], credentials: [], warnings: [] };
      mkdirSync(join(b.stateDir, "org-practice"), { recursive: true });
      writeFileSync(join(b.stateDir, "org-practice", `${key}.jsonl`), `${JSON.stringify(p)}\n`);
      return p;
    },
  });
  const cards = async () => (await Promise.all(Object.values(b.orgs).map((o) => b.store.listTasks(o.id)))).flat().filter((t) => t.labels.includes("kind=org-practice"));
  return { ...b, practice, ran, alerts, answer, cards, pass: (ms: number) => (now += ms) };
}

describe("the weekly practice of moving an org", () => {
  it("runs once a week for each org on this machine and the conversation over them, and files nothing while all is the same", async () => {
    const w = await weekly();
    await w.practice.tick();
    await w.practice.tick();
    expect(w.ran).toEqual(["EX", "FX", "ALL"]);

    w.pass(6 * DAY);
    await w.practice.tick();
    expect(w.ran).toHaveLength(3);
    w.pass(DAY);
    await w.practice.tick();
    expect(w.ran).toHaveLength(6);
    expect(await w.cards()).toEqual([]);
  });

  it("puts what did not come over into that org's Inbox, once while the card is open", async () => {
    const w = await weekly({ FX: ["tasks: 12 / 11 rows", "FX-3: Todo / none"] });
    await w.practice.tick();
    w.pass(7 * DAY);
    await w.practice.tick();

    const cards = await w.cards();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ identifier: expect.stringMatching(/^FX-/), state: { name: "Triage" }, project: "swarm-board" });
    expect(cards[0]!.description).toContain("tasks: 12 / 11 rows");
    expect(cards[0]!.description).toContain("sb org practice FX");
  });

  it("files what is wrong with the conversation over every org in the first org: it has no Inbox of its own", async () => {
    const w = await weekly({ ALL: ["events: 5 / 4 rows"] });
    await w.practice.tick();
    expect((await w.cards()).map((t) => t.identifier.split("-")[0])).toEqual(["EX"]);
  });

  it("tells the log when it could not run at all, goes on with the next, and tries again the next day", async () => {
    const w = await weekly({ EX: ["no answer"] });
    await w.practice.tick();
    await w.practice.tick();
    expect(w.ran).toEqual(["EX", "FX", "ALL"]);
    expect(w.alerts).toEqual([expect.stringContaining("Cannot find module")]);

    delete w.answer.EX;
    w.pass(DAY);
    await w.practice.tick();
    expect(w.ran).toEqual(["EX", "FX", "ALL", "EX"]);
  });
});
