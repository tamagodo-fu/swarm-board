import { describe, expect, it } from "vitest";
import { openSqliteStore } from "@swarm-board/core";
import { agentPrompt, sendWithdrawn } from "../src/prompt.ts";
import { resumePrompt } from "../src/resume-prompt.ts";

describe("the first prompt after an approved send", () => {
  it("names what was approved and how to finish; without one there is nothing of it", async () => {
    const store = await openSqliteStore(":memory:");
    const org = await store.createOrg({ key: "EX", name: "Example" });
    const t = await store.createTask(org.id, { title: "x", state: "Todo" });
    const claim = await store.claimTask(t.id, { agent: "claude-code" });

    const prompt = agentPrompt({ org, claim, approvedSend: "submit the pending review as a comment" });
    expect(prompt).toContain("submit the pending review as a comment");
    expect(prompt).toContain(`sb submit ${t.identifier} --sent`);
    expect(agentPrompt({ org, claim })).not.toContain("--sent");
    await store.close();
  });
});

describe("the prompt of a resumed session after an approved send", () => {
  it("carries the send and how to finish, not the usual submit line", async () => {
    const store = await openSqliteStore(":memory:");
    const org = await store.createOrg({ key: "EX", name: "Example" });
    const task = await store.createTask(org.id, { title: "x", state: "Todo" });
    const input = { task, events: [], since: "2026-01-01T00:00:00.000Z", files: [] };

    const prompt = resumePrompt({ ...input, approvedSend: "submit the pending review as a comment" });
    expect(prompt).toContain("submit the pending review as a comment");
    expect(prompt).toContain(`sb submit ${task.identifier} --sent`);
    expect(prompt).not.toContain("submit it as before");
    expect(resumePrompt(input)).not.toContain("--sent");
    await store.close();
  });
});

describe("an approval that does not send", () => {
  it("starts no agent: nothing is left to claim", async () => {
    const store = await openSqliteStore(":memory:", { sendsOnApproval: () => false });
    const org = await store.createOrg({ key: "EX", name: "Example" });
    const t = await store.createTask(org.id, { title: "x", state: "Todo" });
    await store.claimTask(t.id, { agent: "claude-code" });
    await store.submitForReview(t.id, "claude-code", { output: { body: "draft", send: "post it" } });
    await store.act(t.id, "go");
    expect(await store.listClaimable(org.id)).toEqual([]);
    await store.close();
  });
});

describe("after the permission is taken back", () => {
  it("the next run is told not to send", async () => {
    const store = await openSqliteStore(":memory:");
    const org = await store.createOrg({ key: "EX", name: "Example" });
    const t = await store.createTask(org.id, { title: "x", state: "Todo" });
    await store.claimTask(t.id, { agent: "claude-code" });
    await store.submitForReview(t.id, "claude-code", { output: { body: "draft", send: "post it" } });
    await store.act(t.id, "go");
    const state = async () => sendWithdrawn((await store.getTask(t.id))!, await store.listEvents(t.id));
    expect(await state()).toBe(false);
    await store.comment(t.id, "やめて", { kind: "human", name: "you" });
    expect(await state()).toBe(true);

    const claim = await store.claimTask(t.id, { agent: "claude-code" });
    const prompt = agentPrompt({ org, claim, withdrawnSend: true });
    expect(prompt).toContain("Do not send");
    expect(prompt).not.toContain("--sent");
    await store.close();
  });
});
