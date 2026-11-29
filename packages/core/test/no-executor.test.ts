// There is no executor yet for effects: nothing may wait for one.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../src/index.ts";
import type { Store, StoreOptions } from "../src/types.ts";
import { ATT } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "doc" };
const SLACK = { kind: "slack.post", target: "C1", payload: { text: "hi" } };
const AGENT = "codex";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** A ledger file, so it can be opened again with or without an executor. */
function ledger() {
  const dir = mkdtempSync(join(tmpdir(), "sb-effects-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return async (opts: StoreOptions = {}) => {
    const s = await openSqliteStore(join(dir, "board.db"), { landingDelayMs: 0, ...opts });
    cleanups.push(() => s.close());
    return s;
  };
}

async function inReview(s: Store) {
  const org = await s.createOrg({ key: "EX", name: "Example" });
  const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: "room/KR1-1", attachments: ATT, state: "Todo" });
  await s.claimTask(t.id, { agent: AGENT });
  await s.submitForReview(t.id, AGENT, { output: { body: "draft" }, effects: [SLACK] });
  return { org, t };
}

describe("effects without an executor", () => {
  it("approving finishes the task: nothing is queued to be sent, and the history says so", async () => {
    const s = await ledger()();
    const { org, t } = await inReview(s);
    const done = await s.act(t.id, "go");
    expect(done.state.name).toBe("Done");
    expect(done.landing).toBe(false);
    expect(done.effects.map((e) => e.status)).toEqual(["canceled"]);
    expect(await s.dueEffects(org.id)).toEqual([]);
    const events = await s.listEvents(t.id);
    expect(events.find((e) => e.actor.kind === "system" && e.type === "comment")!.body).toContain("送信していません");
    // not the person's words, so it does not become part of their decision
    expect(events.find((e) => e.type === "approved_output")!.body).toBe("");

    await s.undo(org.id);
    expect((await s.getTask(t.id))!.effects.map((e) => e.status)).toEqual(["proposed"]);
  });

  it.each(["approved", "executing"])("a task left with an %s effect is back in the Inbox and can be finished", async (left) => {
    const open = ledger();
    const before = await open({ effectExecutor: true });
    const { org, t } = await inReview(before);
    await before.act(t.id, "go");
    if (left === "executing") await before.beginEffect((await before.dueEffects(org.id))[0]!.id);

    const s = await open();
    expect((await s.getTask(t.id))!.landing).toBe(false);
    expect((await s.nextInboxItem(org.id))?.kind).toBe("review");
    const done = await s.act(t.id, "go");
    expect(done.state.name).toBe("Done");
    expect(done.effects.map((e) => e.status)).toEqual(["canceled"]);
  });

  it("an effect that failed before does not keep the redone work from Done", async () => {
    const s = await ledger()({ effectExecutor: true });
    const { org, t } = await inReview(s);
    await s.act(t.id, "go");
    const [first] = await s.dueEffects(org.id);
    await s.beginEffect(first!.id);
    await s.failEffect(first!.id, "no such channel");
    await s.act(t.id, "go", { comment: "try again" });
    await s.claimTask(t.id, { agent: AGENT });
    await s.submitForReview(t.id, AGENT, { output: { body: "again" }, effects: [SLACK] });
    await s.act(t.id, "go");
    const [second] = await s.dueEffects(org.id);
    await s.beginEffect(second!.id);
    await s.completeEffect(second!.id);
    expect((await s.getTask(t.id))!.state.name).toBe("Done");
  });
});
