import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { board, DEF } from "./support.ts";

const AGENT = "claude-code";

describe("sb kinds", () => {
  it("counts per kind what was filed, asked, rejected or archived by the person, and Done", async () => {
    const { store, org, sb } = await board();
    const make = (title: string, labels: string[]) =>
      store.createTask(org.id, { title, labels, definition: DEF, goal: "room/KR1-1", state: "Todo", attachments: [{ url: `https://example.com/${title}`, title }] });
    const asked = await make("asked", ["kind=schedule"]);
    await store.claimTask(asked.id, { agent: AGENT });
    await store.openAsk(asked.id, { agent: AGENT, kind: "permission", payload: { tool_name: "x" } });
    await store.act(asked.id, "reject");
    const archived = await make("archived", ["kind=schedule"]);
    await store.act(archived.id, "archive");
    const done = await make("done", ["kind=reply"]);
    await store.act(done.id, "done");
    const system = await make("auto", ["kind=reply"]);
    await store.act(system.id, "archive", { actor: { kind: "system", name: "x" } });
    const undone = await make("undone", []);
    await store.act(undone.id, "archive");
    await store.undo(org.id);

    const r = await sb(["kinds", "--json"]);

    expect(r.json().kinds).toEqual([
      { kind: "oneonone", filed: 0, asks: 0, rejected: 0, archived: 0, done: 0 },
      { kind: "reply", filed: 2, asks: 0, rejected: 0, archived: 0, done: 1 },
      { kind: "schedule", filed: 2, asks: 1, rejected: 1, archived: 1, done: 0 },
      { kind: "none", filed: 1, asks: 0, rejected: 0, archived: 0, done: 0 },
    ]);
  });

  it("counts the same per source (the 検知元 line the intakes and the old job write)", async () => {
    const { store, org, sb } = await board();
    const make = (title: string, source: string | null) =>
      store.createTask(org.id, { title, description: source ? `🔍 検知元: ${source} / 2026-11-25T10:15:16Z\n🔗 source: x` : "", definition: DEF, goal: "room/KR1-1", state: "Todo", attachments: [{ url: `https://example.com/${title}`, title }] });
    const wrong = await make("wrong", "Gmail");
    await store.act(wrong.id, "archive");
    await make("mail", "Gmail");
    await make("old notes", "AppleNotes");
    await make("new notes", "Apple Notes");
    await make("slack", "Slack");
    await make("by hand", null);

    const r = await sb(["kinds", "--json"]);

    const z = { asks: 0, rejected: 0, done: 0 };
    expect(r.json().sources).toEqual([
      { source: "applenotes", filed: 2, archived: 0, ...z },
      { source: "gmail", filed: 2, archived: 1, ...z },
      { source: "slack", filed: 1, archived: 0, ...z },
      { source: "none", filed: 1, archived: 0, ...z },
    ]);
    const text = (await sb(["kinds"])).stdout;
    expect(text).toContain("source\tfiled\tasks\trejected\tarchived\tdone");
    expect(text).toContain("gmail\t2\t0\t0\t1\t0");
  });

  it("counts only the period asked for (Japan time days)", async () => {
    const { store, org, sb } = await board();
    await store.createTask(org.id, { title: "today", labels: ["kind=reply"] });

    const r = await sb(["kinds", "--since", "2000-01-01", "--until", "2000-01-02", "--json"]);

    expect(r.json().kinds.map((k: { filed: number }) => k.filed)).toEqual([0, 0, 0, 0]);
    expect((await sb(["kinds", "--since", "yesterday"])).code).toBe(1);
  });
});

describe("sb intake usage", () => {
  it("prints nothing recorded when there is no record file", async () => {
    const { sb } = await board({ SWARM_BOARD_STATE_DIR: "/nonexistent-sb-state" });
    const r = await sb(["intake", "usage", "--json"]);
    expect(r.json()).toEqual([]);
  });

  it("adds up the Slack intake's and the other sources' runs by day and source", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sb-state-"));
    const rec = (o: object) => `${JSON.stringify({ ms: 1, ok: true, filed: 0, resolved: 0, tokens: { input: 1, output: 1, cacheWrite: 0, cacheRead: 0 }, costUsd: 0.5, ...o })}\n`;
    mkdirSync(join(dir, "slack-intake"));
    mkdirSync(join(dir, "intake"));
    writeFileSync(join(dir, "slack-intake", "EX.runs.jsonl"), rec({ at: "2026-11-25T01:00:00Z", messages: 2, filed: 1 }));
    writeFileSync(
      join(dir, "intake", "EX.runs.jsonl"),
      rec({ at: "2026-11-25T02:00:00Z", source: "gmail", items: 3, filed: 2 }) + rec({ at: "2026-11-25T03:00:00Z", source: "gmail", ok: false, items: 0 }) + rec({ at: "2026-11-25T04:00:00Z", source: "calendar", items: 0 }),
    );
    const { sb } = await board({ SWARM_BOARD_STATE_DIR: dir });

    const r = await sb(["intake", "usage", "--json"]);

    const tokens = (n: number) => ({ input: n, output: n, cacheWrite: 0, cacheRead: 0, total: 2 * n });
    expect(r.json()).toEqual([
      { day: "2026-11-25", source: "calendar", runs: 1, failed: 0, empty: 1, messages: 0, filed: 0, resolved: 0, tokens: tokens(1), costUsd: 0.5 },
      { day: "2026-11-25", source: "gmail", runs: 2, failed: 1, empty: 0, messages: 3, filed: 2, resolved: 0, tokens: tokens(2), costUsd: 1 },
      { day: "2026-11-25", source: "slack", runs: 1, failed: 0, empty: 0, messages: 2, filed: 1, resolved: 0, tokens: tokens(1), costUsd: 0.5 },
    ]);
  });
});
