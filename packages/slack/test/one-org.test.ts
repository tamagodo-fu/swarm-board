// The bot is one org's, on a board of several: its DM never names another org's task, by number or by title, whether the
// orgs share a ledger or have one each.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openStoreFromEnv, writeChiefOfStaffOrder } from "@swarm-board/cli";
import { ALL_ORGS, openSqliteStore, type Org } from "@swarm-board/core";
import { boardOf } from "../src/config.ts";
import { createSlackInbox } from "../src/index.ts";
import { actionIds, button, DEF, fakeSlack, ME, SRC } from "./support.ts";

const KEYS = ["EX", "FX", "GX"] as const;
const undo: Array<() => unknown> = [];
afterEach(async () => {
  while (undo.length) await undo.pop()!();
});

describe.each([
  ["every org in one file", () => "board.db", "board.db"],
  ["a file per org", (key: string) => `${key.toLowerCase()}.db`, "all.db"],
])("the bot of one org, %s", (_, fileOf, entry) => {
  async function board() {
    const dir = mkdtempSync(join(tmpdir(), "sb-slack-orgs-"));
    undo.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const key of KEYS) {
      const s = await openSqliteStore(join(dir, fileOf(key)));
      await s.createOrg({ key, name: `Org ${key}` });
      await s.close();
    }
    await (await openSqliteStore(join(dir, entry))).close();
    writeFileSync(join(dir, "ledgers.json"), JSON.stringify({ orgs: Object.fromEntries(KEYS.map((k) => [k, fileOf(k)])), entry }));
    const env = { SWARM_BOARD_DB: join(dir, "board.db") };
    const all = await openStoreFromEnv(env);
    const store = await openStoreFromEnv(boardOf(env, "EX"));
    undo.push(async () => (await all.close(), await store.close()));
    const orgs = Object.fromEntries((await all.listOrgs()).map((o) => [o.key, o])) as Record<string, Org>;
    for (const key of KEYS) await all.createTask(orgs[key]!.id, { title: `${key} secret plan`, definition: DEF, attachments: SRC });
    const slack = fakeSlack();
    let now = Date.now();
    const inbox = createSlackInbox({ store, org: "EX", client: slack.client, user: ME, stateDir: dir, webUrl: "http://127.0.0.1:4517", now: () => new Date(now) });
    /** Everything the DM ever showed. */
    const shown = () => JSON.stringify([slack.posted, slack.updated]);
    return { dir, all, store, orgs, slack, inbox, shown, later: () => (now += 61_000) };
  }

  it("shows its own org's cards and conversation, and nothing of the others", async () => {
    const b = await board();
    const shared = (await b.all.getOrg(ALL_ORGS))!;
    writeChiefOfStaffOrder(b.dir, ALL_ORGS, { order: ["FX-1", "GX-1", "EX-1"], arranged: true });
    await b.inbox.tick();
    expect(b.shown()).toContain("EX secret plan");

    // The owner writes in the DM; the conversation over every org goes on beside it.
    await b.inbox.handleMessage({ user: ME, text: "状況は?", ts: "1" });
    await b.all.addOrgMessage(shared.id, { author: "you", body: "FX-1 は?" });
    await b.all.addOrgMessage(shared.id, { author: "chief-of-staff", body: "FX-1 は FX secret plan です", refs: ["FX-1"] });
    await b.all.addOrgMessage(b.orgs.GX!.id, { author: "chief-of-staff", body: "GX-1 の worker を起こしました", refs: ["GX-1"] });
    await b.all.addOrgMessage(b.orgs.EX!.id, { author: "chief-of-staff", body: "EX-1 が待っています", refs: ["EX-1"] });
    b.later();
    await b.inbox.tick();
    expect(b.shown()).toContain("Chief of Staff: EX-1 が待っています");

    // Its one card is handled: the next head is no other org's.
    const card = b.slack.posted.findLast((p) => actionIds(p.blocks).includes("sb_go"))!;
    await b.inbox.handleAction({ user: ME, ...button(card.blocks, "sb_go") });
    b.later();
    await b.inbox.tick();
    expect((await b.all.getTask("EX-1"))!.state.name).toBe("Todo");
    for (const other of ["FX", "GX"]) expect((await b.all.getTask(`${other}-1`))!.state.name).toBe("Triage");

    expect(b.shown()).not.toMatch(/FX|GX/);
  });

  it("writes what the owner says in the DM into its own org's ledger", async () => {
    const b = await board();
    await b.inbox.handleMessage({ user: ME, text: "これを進めて", ts: "1" });
    const bodies = async (id: string) => (await b.all.listOrgMessages(id)).map((m) => m.body);
    expect(await bodies(b.orgs.EX!.id)).toEqual(["これを進めて"]);
    expect(await bodies((await b.all.getOrg(ALL_ORGS))!.id)).toEqual([]);
  });

  it("does not open the others at all", async () => {
    const b = await board();
    expect((await b.store.listOrgs()).map((o) => o.key)).toEqual(["EX"]);
    expect(await b.store.getOrg(ALL_ORGS)).toBeNull();
    expect(await b.store.getTask("FX-1")).toBeNull();
  });
});
