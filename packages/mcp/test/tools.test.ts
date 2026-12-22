import { describe, expect, it } from "vitest";
import { connect } from "./support.ts";

describe("swarm-board MCP — reading", () => {
  it("offers the agent tools, and keeps human operations out by default", async () => {
    const { client } = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(
      ["ask", "claim", "comment", "handoffs", "heartbeat", "initiatives_get", "initiatives_list", "inbox_next", "orgs_list", "rules_search", "submit", "tasks_block", "tasks_create", "tasks_get", "tasks_list", "tasks_state"].sort(),
    );
  });

  it("marks the reading tools read-only so clients can call them without a prompt", async () => {
    const { client } = await connect();
    const readOnly = (await client.listTools()).tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).sort();
    expect(readOnly).toEqual(["handoffs", "inbox_next", "initiatives_get", "initiatives_list", "orgs_list", "rules_search", "tasks_get", "tasks_list"]);
  });

  it("rules_search returns the related decision rules first (Japanese)", async () => {
    const { store, org, call } = await connect();
    await store.addHandoff(org.id, { project: "web", text: "Slack に送る前は、宛先を本人に確認する" });
    await store.addHandoff(org.id, { project: "web", text: "議事録は当日中に共有する" });
    const hits = await call("rules_search", { query: "送る前の確認", project: "web" });
    expect(hits).toEqual([expect.objectContaining({ kind: "rule", text: "Slack に送る前は、宛先を本人に確認する", project: "web" })]);
  });

  it("tasks_list returns Linear-shaped issues", async () => {
    const { store, org, call } = await connect();
    await store.createTask(org.id, { title: "reply to legal", project: "ops" });
    const tasks = await call("tasks_list", {});
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ identifier: "EX-1", title: "reply to legal", state: { name: "Triage", type: "triage" }, project: "ops" });
  });

  it("tasks_create files a child under a parent (identifier)", async () => {
    const { store, org, call } = await connect();
    const parent = await store.createTask(org.id, { title: "次の製品の形の設計" });
    const child = await call("tasks_create", { title: "競合の比較表", parent: parent.identifier });
    expect(child).toMatchObject({ parentId: parent.id });
  });
});
