import { describe, expect, it } from "vitest";
import { createBundles, createTriage } from "../src/index.ts";
import { world, type World } from "./support.ts";

const TRIAGE = { kind: "system", name: "triage" } as const;

async function chore(w: World, title: string, kind: string, priority: 3 | 4 = 3) {
  const t = await w.store.createTask(w.org.id, { title, labels: [`chore:${kind}`], priority, state: "Backlog" }, TRIAGE);
  return t;
}

// The world's clock starts at 2026-11-22 18:00 Japan time.
const bundles = (w: World) => createBundles({ store: w.store, org: "EX", stateDir: `${w.fakes.root}/state`, now: () => w.clock.now });
const inbox = async (w: World) => (await w.store.inboxQueue(w.org.id)).map((i) => i.task.title);

describe("chore bundles: chores of a kind are shown once a day, together", () => {
  it("files one Inbox task per kind, with the chores as its sub-tasks", async () => {
    const w = await world();
    const a = await chore(w, "Drive の共有リクエスト(佐藤)", "共有の承認");
    const b = await chore(w, "Drive の共有リクエスト(鈴木)", "共有の承認", 4);
    const c = await chore(w, "情報セキュリティ研修", "研修の受講");

    const made = await bundles(w).tick();

    expect(made.map((m) => [m.kind, m.members])).toEqual([
      ["共有の承認", [a.identifier, b.identifier]],
      ["研修の受講", [c.identifier]],
    ]);
    expect(await inbox(w)).toEqual(["雑務の束: 共有の承認(2 件)", "雑務の束: 研修の受講(1 件)"]);
    const bundle = (await w.store.listTasks(w.org.id, { states: ["Triage"] }))[0]!;
    expect(bundle).toMatchObject({ labels: ["chore-bundle", "bundle:共有の承認"], priority: 3, children: [a.id, b.id] });
    expect(bundle.definition!.acceptance).toEqual([
      `agent が確かめる: ${a.identifier} Drive の共有リクエスト(佐藤) が済んでいる`,
      `agent が確かめる: ${b.identifier} Drive の共有リクエスト(鈴木) が済んでいる`,
    ]);
  });

  it("can be approved and run: carries the chores' project and source links", async () => {
    const w = await world();
    const a = await w.store.createTask(w.org.id, { title: "共有(佐藤)", labels: ["chore:共有の承認"], priority: 3, state: "Backlog", project: "hub", attachments: [{ url: "https://x/1", title: "source" }] }, TRIAGE);
    await w.store.createTask(w.org.id, { title: "共有(鈴木)", labels: ["chore:共有の承認"], priority: 3, state: "Backlog", project: "hub", attachments: [{ url: "https://x/2", title: "source" }, { url: "https://x/1", title: "source" }] }, TRIAGE);

    await bundles(w).tick();

    const bundle = (await w.store.listTasks(w.org.id, { states: ["Triage"] }))[0]!;
    expect(bundle.project).toBe("hub");
    expect(bundle.attachments.map((x) => x.url)).toEqual(["https://x/1", "https://x/2"]);
    expect(a.initiative).toBeNull();
    await w.store.act(bundle.id, "go", { actor: { kind: "human", name: "you" } });
    expect((await w.store.getTask(bundle.id))!.state.name).toBe("Todo");
  });

  it("shows them once a day: later chores of the day wait for the next day's round", async () => {
    const w = await world();
    await chore(w, "共有 1", "共有の承認");
    await bundles(w).tick();
    await chore(w, "共有 2", "共有の承認");

    expect(await bundles(w).tick()).toEqual([]);

    w.clock.advance(24 * 3600_000);
    const next = await bundles(w).tick();
    expect(next.map((m) => m.members.length)).toEqual([1]);
    expect(await inbox(w)).toEqual(["雑務の束: 共有の承認(1 件)", "雑務の束: 共有の承認(1 件)"]);
  });

  it("waits until the round's time (17:30 Japan time, when focus runs low) on a new day", async () => {
    const w = await world();
    w.clock.advance(8 * 3600_000); // 2026-11-23 02:00 JST
    await chore(w, "共有 1", "共有の承認");

    expect(await bundles(w).tick()).toEqual([]);
    w.clock.advance(15 * 3600_000 + 29 * 60_000); // 17:29 JST
    expect(await bundles(w).tick()).toEqual([]);
    w.clock.advance(60_000); // 17:30 JST
    expect(await bundles(w).tick()).toHaveLength(1);
  });

  it("is never judged by triage", async () => {
    const w = await world();
    await chore(w, "共有 1", "共有の承認");
    await bundles(w).tick();

    const triage = createTriage({ store: w.store, org: "EX", env: w.fakes.env, stateDir: `${w.fakes.root}/state` });
    expect(await triage.rescore()).toEqual([]);
    expect(w.fakes.calls("claude")).toHaveLength(0);
  });
});
