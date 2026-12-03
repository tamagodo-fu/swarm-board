import { describe, expect, it } from "vitest";
import { connect } from "./support.ts";

describe("initiative tools", () => {
  it("lets an agent read initiatives, but not write them", async () => {
    const { store, org, client, call } = await connect();
    await store.createInitiative(org.id, { name: "A" });
    expect(await call("initiatives_list")).toMatchObject([{ key: "IN-1", name: "A" }]);
    expect(await call("initiatives_get", { key: "IN-1" })).toMatchObject({ name: "A", updates: [] });
    expect((await client.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith("initiatives_")).sort()).toEqual(["initiatives_get", "initiatives_list"]);
  });

  it("lets a server acting for the person create, edit, post, approve and assign", async () => {
    const { store, org, call } = await connect({ SWARM_BOARD_MCP_HUMAN: "1" });
    await call("initiatives_create", { name: "A", status: "Active", projects: ["example-hub"] });
    expect(await call("initiatives_update", { key: "IN-1", owner: "you" })).toMatchObject({ owner: "you", projects: ["example-hub"] });
    await call("initiatives_post_update", { key: "IN-1", health: "onTrack", body: "going" });
    await store.draftInitiativeUpdate(org.id, "IN-1", { health: "atRisk", body: "draft" }, { kind: "agent", name: "chief-of-staff" });
    expect(await call("initiatives_approve_draft", { key: "IN-1" })).toMatchObject({ health: "atRisk", state: "posted" });
    await call("tasks_create", { title: "x" });
    expect(await call("initiatives_assign", { task: "EX-1", key: "IN-1" })).toMatchObject({ initiative: "IN-1" });
    expect(await call("initiatives_assign", { task: "EX-1", key: null })).toMatchObject({ initiative: null });
  });
});
