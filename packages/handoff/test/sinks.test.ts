import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Handoff, openSqliteStore, type Org, type Store } from "@swarm-board/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { brainSink, exportHandoffs, handoffContext, markdownSink } from "../src/index.ts";

let store: Store;
let org: Org;
beforeEach(async () => {
  store = await openSqliteStore(":memory:");
  org = await store.createOrg({ key: "EX", name: "Example" });
});
afterEach(async () => store.close());

const add = (text: string) => store.addHandoff(org.id, { project: "web", text });

describe("markdownSink", () => {
  it("writes the project's handoffs in force to <project>/docs/decisions/, the same file on every run", async () => {
    const root = mkdtempSync(join(tmpdir(), "sb-projects-"));
    await add("When adding people, add them to the group");
    const old = await add("When posting, use the old channel");
    const sink = markdownSink({ dir: (project) => join(root, project, "docs/decisions") });

    const first = await exportHandoffs(store, org.id, "web", sink);
    const file = join(root, "web/docs/decisions/swarm-board-handoffs.md");
    expect(first).toEqual({ status: "written", location: file });
    const text = readFileSync(file, "utf8");
    expect(text).toContain("- When adding people, add them to the group\n");
    expect(text).toContain("- When posting, use the old channel\n");

    await exportHandoffs(store, org.id, "web", sink);
    expect(readFileSync(file, "utf8")).toBe(text);

    await store.retireHandoff(old.id);
    await exportHandoffs(store, org.id, "web", sink);
    expect(readFileSync(file, "utf8")).not.toContain("old channel");
  });
});

describe("brainSink", () => {
  it("writes to brain decisions/ only after the person approves the exact page", async () => {
    await add("When adding people, add them to the group");
    const puts: Array<[string, string]> = [];
    const asked: Array<{ slug: string; content: string }> = [];
    const sink = (approved: boolean) =>
      brainSink({
        approve: async (page) => {
          asked.push(page);
          return approved;
        },
        put: async (slug, content) => {
          puts.push([slug, content]);
        },
      });

    expect(await exportHandoffs(store, org.id, "web", sink(false))).toEqual({ status: "denied" });
    expect(puts).toEqual([]);

    expect(await exportHandoffs(store, org.id, "web", sink(true))).toEqual({ status: "written", location: "decisions/web-handoffs" });
    expect(puts).toEqual([["decisions/web-handoffs", asked[1]!.content]]);
    expect(asked[1]!.content).toContain("- When adding people, add them to the group");
  });
});

describe("handoffContext", () => {
  it("renders the handoffs as a block for the agent's prompt, and nothing when there are none", async () => {
    const h: Handoff = await add("When adding people, add them to the group");
    expect(handoffContext([h])).toBe(
      "## 判断ルール(このプロジェクトで本人が下した判断。従うこと)\n- When adding people, add them to the group\n",
    );
    expect(handoffContext([])).toBe("");
  });
});
