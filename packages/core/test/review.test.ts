import { describe, expect, it } from "vitest";
import { shownHash } from "../src/hash.ts";
import type { Store } from "../src/types.ts";
import { ATT, backends, fakeClock } from "./support/backends.ts";

const DEF = { outcome: "done", acceptance: ["ok"], deliverableForm: "thread reply" };
const SLACK = { kind: "slack.post", target: "C001/p3", payload: { text: "updated list: https://docs/yyyy" } };

async function inReview(s: Store, input: Parameters<Store["submitForReview"]>[2] = { output: { body: "v1" } }) {
  const org = await s.createOrg({ key: "EX", name: "Example" });
  const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: "room/KR1-1", attachments: ATT, state: "Todo" });
  await s.claimTask(t.id, { agent: "claude-code" });
  await s.submitForReview(t.id, "claude-code", input);
  return { org, t };
}

describe.each(backends)("review, grants and effects ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("go without a comment approves the output → Done, with a grant bound to the content hash", async () => {
    const s = await b.open();
    const { t } = await inReview(s, { output: { to: "#ops", body: "v1" } });
    const done = await s.act(t.id, "go");
    expect(done.state.name).toBe("Done");
    expect(done.completedAt).not.toBeNull();

    expect(await s.checkGrant(t.id, "output", { to: "#ops", body: "v1" })).toMatchObject({ ok: true });
    expect(await s.checkGrant(t.id, "output", { to: "#ops", body: "v1 (edited)" })).toEqual({ ok: false, reason: "content_changed" });
    expect(await s.checkGrant(t.id, "permission", "rm -rf build")).toEqual({ ok: false, reason: "no_grant" });
  });

  it_("changing the output after approval needs approval again", async () => {
    const s = await b.open();
    const { t } = await inReview(s, { output: { body: "v1" } });
    await s.act(t.id, "go", { comment: "fix the legal owner" });
    const back = (await s.getTask(t.id))!;
    expect(back.state.name).toBe("In Progress");
    expect(await s.checkGrant(t.id, "output", { body: "v1" })).toEqual({ ok: false, reason: "no_grant" });

    await s.claimTask(t.id, { agent: "claude-code" });
    await s.submitForReview(t.id, "claude-code", { output: { body: "v2" } });
    await s.act(t.id, "go");
    expect(await s.checkGrant(t.id, "output", { body: "v2" })).toMatchObject({ ok: true });
    expect(await s.checkGrant(t.id, "output", { body: "v1" })).toEqual({ ok: false, reason: "content_changed" });
  });

  it_("grants expire", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now, grantTtlMs: 60_000 });
    const { t } = await inReview(s, { output: { body: "v1" } });
    await s.act(t.id, "go");
    clock.advance(61_000);
    expect(await s.checkGrant(t.id, "output", { body: "v1" })).toEqual({ ok: false, reason: "expired" });
  });

  it_("go with a comment sends it back to In Progress for the agent to fix (claimable again)", async () => {
    const s = await b.open();
    const { org, t } = await inReview(s);
    const r = await s.act(t.id, "go", { comment: "legal owner changed" });
    expect(r.state.name).toBe("In Progress");
    const fb = (await s.listEvents(t.id)).find((e) => e.type === "feedback");
    expect(fb?.body).toBe("legal owner changed");
    expect((await s.listClaimable(org.id)).map((x) => x.id)).toEqual([t.id]);
  });

  it_("a system sending In Review → In Progress needs a comment; dragging it there by hand does not", async () => {
    const s = await b.open();
    const { t } = await inReview(s);
    await expect(s.move(t.id, "In Progress", { actor: { kind: "system", name: "slack-replies" } })).rejects.toMatchObject({ code: "validation" });
    expect((await s.move(t.id, "In Progress", { comment: "redo" })).state.name).toBe("In Progress");
    expect((await s.listEvents(t.id)).at(-1)).toMatchObject({ type: "feedback", body: "redo" });
  });

  it_("an outside effect lands only after approval and the undo window, then the task is Done", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now, effectExecutor: true });
    const { org, t } = await inReview(s, { output: { body: "v1" }, effects: [SLACK] });
    expect((await s.getTask(t.id))!.effects.map((e) => e.status)).toEqual(["proposed"]);
    expect(await s.dueEffects(org.id)).toEqual([]);

    const landing = await s.act(t.id, "go");
    expect(landing.state.name).toBe("In Review");
    expect(landing.landing).toBe(true);
    expect(await s.dueEffects(org.id)).toEqual([]);

    clock.advance(8000);
    const [due] = await s.dueEffects(org.id);
    expect(due).toMatchObject({ kind: "slack.post", target: "C001/p3", payload: SLACK.payload });
    expect(await s.beginEffect(due!.id)).toBe(true);
    expect(await s.beginEffect(due!.id)).toBe(false);
    await s.completeEffect(due!.id, { ts: "123.456" });

    const done = (await s.getTask(t.id))!;
    expect(done.state.name).toBe("Done");
    expect(done.landing).toBe(false);
    expect(done.effects[0]).toMatchObject({ status: "executed", result: { ts: "123.456" } });
  });

  it_("a failed effect leaves the task in review", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now, landingDelayMs: 0, effectExecutor: true });
    const { org, t } = await inReview(s, { output: { body: "v1" }, effects: [SLACK] });
    await s.act(t.id, "go");
    const [due] = await s.dueEffects(org.id);
    await s.beginEffect(due!.id);
    const failed = await s.failEffect(due!.id, "channel_not_found");
    expect(failed).toMatchObject({ status: "failed", error: "channel_not_found" });
    const after = (await s.getTask(t.id))!;
    expect(after.state.name).toBe("In Review");
    expect(after.landing).toBe(false);
  });

  it_("resubmitting replaces the proposed effects", async () => {
    // effects list by creation time: keep the two submissions apart
    const clock = fakeClock();
    const s = await b.open({ now: clock.now });
    const { t } = await inReview(s, { output: { body: "v1" }, effects: [SLACK] });
    await s.act(t.id, "go", { comment: "shorter" });
    await s.claimTask(t.id, { agent: "claude-code" });
    clock.advance(1000);
    await s.submitForReview(t.id, "claude-code", { output: { body: "v2" }, effects: [{ ...SLACK, payload: { text: "short" } }] });
    const effects = (await s.getTask(t.id))!.effects;
    expect(effects.map((e) => e.status)).toEqual(["canceled", "proposed"]);
  });

  it_("submitting cancels the asks left open, so a review go approves the output (not an old ask)", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: "room/KR1-1", attachments: ATT, state: "Todo" });
    await s.claimTask(t.id, { agent: "codex" });
    const ask = await s.openAsk(t.id, { agent: "codex", kind: "permission", payload: { command: "git push" } });
    await s.submitForReview(t.id, "codex", { output: { body: "v1" } });
    expect((await s.getAsk(ask.id))!.status).toBe("canceled");
    expect((await s.act(t.id, "go")).state.name).toBe("Done");
    expect(await s.checkGrant(t.id, "permission", { command: "git push" })).toEqual({ ok: false, reason: "no_grant" });
  });

  it_("sending back during landing stops the send and revokes the output grant (and undo brings it back)", async () => {
    const clock = fakeClock();
    const s = await b.open({ now: clock.now, effectExecutor: true });
    const { org, t } = await inReview(s, { output: { body: "v1" }, effects: [SLACK] });
    await s.act(t.id, "go");
    await expect(s.act(t.id, "go")).rejects.toMatchObject({ code: "invalid_transition" });

    const back = await s.act(t.id, "go", { comment: "wait, wrong thread" });
    expect(back.state.name).toBe("In Progress");
    expect(back.landing).toBe(false);
    clock.advance(10_000);
    expect(await s.dueEffects(org.id)).toEqual([]);
    expect(await s.checkGrant(t.id, "output", { body: "v1" })).toEqual({ ok: false, reason: "revoked" });

    await s.undo(org.id);
    expect((await s.getTask(t.id))!.landing).toBe(true);
    expect(await s.checkGrant(t.id, "output", { body: "v1" })).toMatchObject({ ok: true });
  });

  it_("archiving revokes the task's grants", async () => {
    const s = await b.open();
    const { t } = await inReview(s, { output: { body: "v1" } });
    await s.act(t.id, "go");
    await s.act(t.id, "archive");
    expect(await s.checkGrant(t.id, "output", { body: "v1" })).toEqual({ ok: false, reason: "revoked" });
  });

  it_("allowing a permission ask grants exactly that request", async () => {
    const s = await b.open();
    const org = await s.createOrg({ key: "EX", name: "Example" });
    const t = await s.createTask(org.id, { title: "x", definition: DEF, initiative: "room/KR1-1", attachments: ATT, state: "Todo" });
    await s.claimTask(t.id, { agent: "claude-code" });
    const payload = { tool_name: "Bash", tool_input: { command: "gh pr create" } };
    const ask = await s.openAsk(t.id, { agent: "claude-code", kind: "permission", payload });
    await s.act(t.id, "go");
    expect((await s.getAsk(ask.id))!.status).toBe("allowed");
    expect(await s.checkGrant(t.id, "permission", payload)).toMatchObject({ ok: true });
    expect(await s.checkGrant(t.id, "permission", { ...payload, tool_input: { command: "gh pr merge" } })).toEqual({
      ok: false,
      reason: "content_changed",
    });
    expect((await s.listGrants(t.id)).map((g) => g.sourceAskId)).toEqual([ask.id]);
  });
});

describe.each(backends)("act with the hash of what was shown ($name)", (b) => {
  const it_ = b.skip ? it.skip : it;

  it_("acts while the task still shows the same, and refuses once it changed", async () => {
    const s = await b.open();
    const { t } = await inReview(s, { output: { body: "v1" } });
    const before = (await s.getTask(t.id))!;
    const seen = shownHash(before, null);
    await s.updateTask(t.id, { title: "renamed" });

    await expect(s.act(t.id, "go", { expectedHash: seen })).rejects.toMatchObject({ code: "conflict" });
    expect((await s.getTask(t.id))!.state.name).toBe("In Review");

    const now = (await s.getTask(t.id))!;
    expect((await s.act(t.id, "go", { expectedHash: shownHash(now, null) })).state.name).toBe("Done");
  });
});
